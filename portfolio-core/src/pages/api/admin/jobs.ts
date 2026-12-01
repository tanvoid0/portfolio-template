import type { APIRoute } from 'astro';
import { fail, ok, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { getSiteContent } from '../../../lib/content';
import { getPrivateData } from '../../../lib/private-data';
import { callModel, LLM_HINT, upstream } from '../../../lib/llm';
import { getStore, KEYS } from '../../../lib/store';
import { readInbox } from '../../../lib/records';
import { sha256Hex } from '../../../lib/crypto';
import {
  BOARDS,
  BOARD_TOKEN,
  blockers,
  coerceFit,
  seniorityCap,
  coerceJob,
  constraintsAnswered,
  fitPrompt,
  isBoardName,
  keywordFit,
  placesFor,
  recordConstraints,
  urlKey,
  withConstraints,
  type BoardName,
  type Fit,
  type JobDetail,
} from '../../../lib/jobs';
import { DISPLAY_ONLY, modelSource } from '../../../lib/documents';
import { maskDeep, maskText, maskedContact, predicatesFor } from '../../../lib/masking';
import { recordDecision } from '../../../lib/decision-events';
import { LLM_API_KEY, LLM_BASE_URL, LLM_PROVIDER, SCREEN_BASE_URL, SCREEN_MODEL } from 'astro:env/server';
import {
  SCREEN_SCHEMA_VERSION,
  agreement,
  screenConfig,
  screenLocal,
  screenPayload,
  screenerPredicates,
  verdictFromConstraints,
} from '../../../lib/screener';

export const prerender = false;

/**
 * Imported adverts, and the fit verdict for one advert.
 *
 * `GET` lists the imported adverts, `?view=rows` lists them as short rows to
 * triage on, or `?id=` gets one in full. `PUT` imports
 * adverts found elsewhere and `DELETE` drops them. `POST` assesses an advert
 * against the record. One route, because it is one panel and one workflow —
 * find it, read it, decide whether to apply.
 *
 * There is no board here. Adverts arrive from the browser extension's capture
 * pipeline, from an agent holding a job-board tool of its own, pasted by hand
 * into the CV panel, or fetched from one named employer's public Greenhouse
 * board — `PUT {greenhouse}`, the one place this route goes and looks rather
 * than being handed the result. None of it needs a key: Greenhouse's board
 * endpoint asks for none, and the rest is storing what already exists.
 *
 * `POST` assesses an advert against the record. Laying a scraped advert out
 * again in markdown is `POST /api/admin/format`, which is about text rather
 * than about adverts and knows nothing of this inbox.
 *
 * A fit assessment costs money, so it shares the
 * `generate` rate-limit bucket with the CV tailoring it usually precedes. It
 * falls back to the deterministic keyword read when there is no
 * `GEMINI_API_KEY` — worse, free, and never wrong about what the record does
 * not contain.
 *
 * And it only pays once. A verdict is stored on the advert it was worked out
 * for, keyed to that advert and that record, so opening a row you have already
 * read is free and a row whose advert or record has changed since is not
 * answered from it. @see `fitKey`.
 */

const MAX_INBOX = 200;

/**
 * A stored row, with the constraints the record settles written over its verdict.
 *
 * Derived on the way out rather than stored, for the reason everything else here
 * is: the record can supply it, so the record supplies it. It also has to be,
 * because `open` is a question about today. A deadline passing edits neither the
 * advert nor the record, so a verdict stored with `open: yes` stays valid by its
 * own key forever and the inbox would go on offering a job that closed in March.
 *
 * A row nobody has assessed keeps no verdict at all: an empty panel is honest,
 * and four constraints with no score beside them read as an assessment.
 */
const decorate = (job: JobDetail, places: string[], needsSponsorship = false, record: Parameters<typeof seniorityCap>[2] = {}): JobDetail =>
  job.fit
    ? {
        ...job,
        fit: seniorityCap(withConstraints(job.fit, recordConstraints(job, places, needsSponsorship)), job.title, record),
      }
    : job;

/**
 * The seven fields an inbox is triaged on, for `?view=rows`.
 *
 * A stored row carries its advert whole and its verdict whole, which is about a
 * megabyte at a hundred rows. Choosing which one to open needs none of that and
 * `?id=` has the rest. Read off the decorated row, so the score is the capped
 * one and `blocked` is the constraints as they stand today.
 */
const jobRow = (job: JobDetail) => ({
  id: job.id,
  title: job.title,
  company: job.company,
  location: job.location,
  score: job.fit?.score ?? null,
  level: job.fit?.level ?? 'unassessed',
  blocked: blockers(job.fit),
});

export const GET: APIRoute = async ({ request, url }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const id = url.searchParams.get('id');
  const [inbox, priv, content] = await Promise.all([readInbox(), getPrivateData().catch(() => null), getSiteContent()]);
  const places = placesFor(priv?.contact ?? {});

  /* Read from the record once for the whole list rather than per row: it is the
     same answer for every advert, and `predicatesFor` is regexes over the
     private record. @see `recordConstraints` for what it decides. */
  const needsSponsorship = predicatesFor(priv, {}).rightToWork === 'needs_sponsorship';

  if (id) {
    const found = inbox.find((job) => job.id === id);
    return found
      ? ok({ job: decorate(found, places, needsSponsorship, content) })
      : fail(404, 'No imported advert with that id.');
  }
  const jobs = inbox.map((job) => decorate(job, places, needsSponsorship, content));
  return ok({ jobs: url.searchParams.get('view') === 'rows' ? jobs.map(jobRow) : jobs, total: inbox.length });
};

/**
 * Adverts into the inbox, newest first, one row per advert.
 *
 * One advert, one row, under either of the two identities an advert arrives
 * with. The **id** catches the same source writing the same row again, which is
 * what re-importing a board does. The **url** catches the same opening reached
 * another way, which nothing used to catch: a Greenhouse import and an
 * extension capture of one job are two ids and one job, and sweeping several
 * boards is exactly when that stops being hypothetical.
 *
 * A url match keeps the id already stored. That id is in an address somebody
 * may have bookmarked and in whatever an assistant was told to look at, and the
 * newly arrived one is worth nothing by comparison.
 *
 * Exported because `api/admin/ingest` promotes a captured advert through here.
 * The cap, the ordering and the upsert are decisions about the inbox, and a
 * second copy of them in the capture path would be the copy that drifts.
 */
export async function upsertJobs(incoming: JobDetail[]): Promise<number> {
  const stored = await readInbox();

  /* Indexed once and added to as the batch goes, rather than scanned per
     incoming advert: many boards at ten adverts each against a full inbox is
     a scan nobody needs, and two of those boards can carry the same opening. */
  const at = new Map<string, number>();
  const remember = (job: JobDetail, index: number): void => {
    at.set(`id:${job.id}`, index);
    const key = urlKey(job.url);
    /* First writer wins, so an inbox that already holds two rows for one advert
       collapses onto the older of them rather than onto whichever was last. */
    if (key && !at.has(`url:${key}`)) at.set(`url:${key}`, index);
  };

  /* New adverts are collected at the back and moved to the front at the end.
     Unshifting each one as it arrives would renumber every index in the map
     above, which is the whole reason this is not the obvious loop. */
  const merged = [...stored];
  merged.forEach(remember);
  const firstNew = merged.length;

  for (const job of incoming) {
    const key = urlKey(job.url);
    const index = at.get(`id:${job.id}`) ?? (key ? at.get(`url:${key}`) : undefined);

    if (index === undefined) {
      remember(job, merged.length);
      merged.push(job);
      continue;
    }

    /* Keep a verdict already paid for. Re-importing an advert is now a button
       in a side panel rather than a deliberate API call, and throwing away the
       assessment every time somebody re-relays the page they are reading would
       bill for the same answer twice. Nothing goes stale by this: `fitKey` is a
       digest of the advert AND the record, so a verdict that no longer
       describes what is stored is refused on read. @see `fitKey`. */
    const existing = merged[index] as JobDetail;
    const { sponsor, closedAt, openCheckedAt } = existing;
    merged[index] = {
      ...job,
      id: existing.id,
      ...(existing.fit && { fit: existing.fit, fitKey: existing.fitKey }),
      ...(sponsor && { sponsor }),
      ...(closedAt && { closedAt }),
      ...(openCheckedAt && { openCheckedAt }),
    };
  }

  const list = [...merged.slice(firstNew).reverse(), ...merged.slice(0, firstNew)];
  if (list.length > MAX_INBOX) list.length = MAX_INBOX;

  await getStore().set(KEYS.jobInbox, list);
  return list.length;
}

/**
 * Adverts found somewhere else, put where the dashboard can see them.
 *
 * This is the route for whatever turns a find into a job entry — an agent
 * holding a job-board tool of its own, a script, a person with curl — and the
 * panel treats the result exactly the same way regardless of which. A capture
 * from the browser extension no longer needs promoting through here: `ingest`
 * calls `upsertJobs` itself the moment an advert lands.
 *
 * `{greenhouse}` is the one case where this route goes and fetches rather than
 * being handed the adverts: a named employer's public board, optionally
 * filtered by `match` and capped by `limit`. Same verb, because it means the
 * same thing — put these adverts in the inbox — and only says where to get
 * them. @see `jobsFromGreenhouse` for what the board's payload actually looks
 * like, which is not what its shape suggests.
 */
export const PUT: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{
    jobs?: unknown[];
    /** The board token, with `provider` saying whose board it is. */
    board?: string;
    provider?: string;
    /** The original spelling, kept working: `{greenhouse}` still means a Greenhouse token. */
    greenhouse?: string;
    match?: string;
    limit?: number;
    /** Skip the location filter — a move, or a role worth relocating for. */
    anywhere?: boolean;
  }>(request, 1024 * 1024);

  /* `{greenhouse: "globex"}` predates there being anything else to be, and it is
     what the agents and the scripts already send. It keeps meaning exactly what
     it meant rather than being deprecated into a breakage. */
  /* Never null past here. `readJsonBody` returns null for a body that was not
     JSON, and every read below is optional anyway. */
  const input = body ?? {};

  const token = (typeof input.greenhouse === 'string' ? input.greenhouse : (input.board ?? '')).trim();
  const provider: BoardName | null =
    typeof input.greenhouse === 'string'
      ? 'greenhouse'
      : isBoardName(input.provider)
        ? input.provider
        : token
          ? 'greenhouse'
          : null;

  if (token && !provider) {
    return fail(400, `Unknown board host. It is one of: ${Object.keys(BOARDS).join(', ')}.`);
  }

  if (provider) {
    const host = BOARDS[provider];

    if (!BOARD_TOKEN.test(token)) {
      return fail(400, `A ${host.label} board token is letters, digits and hyphens — it is the name in the board URL.`);
    }

    /* The only branch on this route that reaches off the box. None of these
       hosts asks for a key, so there is no budget of ours to protect; what this
       stops is a signed-in session being used to hit somebody else's service
       from this server's address at whatever rate it likes. */
    const limit = await rateLimit('admin', clientId(request), LIMITS.admin);
    if (!limit.allowed) return fail(429, `Too many imports. Try again in ${limit.retryAfter} seconds.`);

    let payload: unknown;
    try {
      /* ponytail: the response is parsed whole, and the board measured was
         3.4MB across 219 adverts. Fine for these three known hosts; if a source
         is ever added that answers with tens of megabytes, cap it by reading
         the body as a stream rather than growing this into a download manager. */
      const response = await fetch(host.url(token), {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
      if (response.status === 404) return fail(404, `No public ${host.label} board called "${token}".`);
      if (!response.ok) return fail(502, `${host.label} answered ${response.status}.`);
      payload = await response.json();
    } catch {
      return fail(504, `Could not reach ${host.label}.`);
    }

    const match = (input.match ?? '').trim();

    /* Where the applicant can actually work, from the record rather than from
       the request. A global employer's board is mostly roles somebody in
       one city cannot take, and
       the inbox holds 200, so an unfiltered import is an inbox of adverts for
       another continent. `{anywhere:true}` turns it off for the case the record
       cannot know about: a move, or a role worth relocating for. */
    const contact = input.anywhere ? {} : ((await getPrivateData())?.contact ?? {});
    const places = placesFor(contact);

    const { rows, elsewhere } = host.parse(payload, token, { match, places, limit: input.limit ?? 25 });

    if (!rows.length) {
      const why = match ? ` matching "${match}"` : '';
      return fail(
        404,
        elsewhere
          ? `Nothing on ${token}'s board${why} is open to ${places[0] || 'your location'} — ${elsewhere} ${elsewhere === 1 ? 'advert is' : 'adverts are'} elsewhere. Retry with {"anywhere":true} to see them.`
          : `Nothing on ${token}'s ${host.label} board${why}.`,
      );
    }

    /* `elsewhere` goes back on the success too. Importing 12 of 219 without
       saying what happened to the rest reads as an employer barely hiring. */
    return ok({
      imported: rows.length,
      total: await upsertJobs(rows),
      board: token,
      provider,
      match,
      elsewhere,
      places,
    });
  }

  if (!Array.isArray(body?.jobs)) return fail(400, 'A jobs array, or a board token, is required.');

  const incoming = body.jobs.slice(0, MAX_INBOX).map(coerceJob).filter((job): job is JobDetail => job !== null);
  if (!incoming.length) return fail(400, 'None of those had a title or a description.');

  return ok({ imported: incoming.length, total: await upsertJobs(incoming) });
};

/** `{id}` drops one, `{all:true}` empties the inbox. */
export const DELETE: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ id?: string; all?: boolean }>(request);

  if (body?.all) {
    await getStore().set(KEYS.jobInbox, []);
    return ok({ total: 0 });
  }
  if (!body?.id) return fail(400, 'An id, or {"all":true}, is required.');

  const list = (await readInbox()).filter((job) => job.id !== body.id);
  await getStore().set(KEYS.jobInbox, list);
  return ok({ total: list.length });
};

interface FitBody {
  jobAd?: string;
  company?: string;
  role?: string;
  /**
   * The inbox row this advert came from. Supplying it is what makes the verdict
   * worth keeping: it is stored on that row and handed back next time instead
   * of being worked out again.
   */
  id?: string;
  /** Assess again even when a stored verdict still matches. */
  refresh?: boolean;
}

/**
 * The shape of the verdict, and the prompt behind it, in one string.
 *
 * Stored on every captured decision. `Fit`, the constraint set and `fitPrompt`
 * will all change, and an example is only trainable alongside others made under
 * the same rules — a corpus that silently mixes two schemas trains a model to
 * average them. Bump this whenever any of the three changes shape.
 */
export const FIT_SCHEMA_VERSION = 'fit.v2';

/**
 * What a stored verdict was worked out from, in twelve bytes.
 *
 * Both halves matter. Re-reading the same advert must not cost a second call,
 * but a verdict is about an advert AND a record, and the record is edited from
 * the dashboard all day: a cache keyed on the advert alone would keep showing
 * yesterday's answer about a CV that has since gained the qualification the
 * advert asked for. Keying on both means a stale verdict cannot be returned:
 * change either side and the key no longer matches.
 *
 * "Either side" means what the record says, not how it is shown. A caption, a
 * screenshot's path and alt text and an icon are never evidence, and they are edited far more often than anything that is, so
 * counting them voided every verdict already paid for on each tidy of a gallery.
 * @see `DISPLAY_ONLY`
 */
export async function fitKey(jobAd: string, source: unknown): Promise<string> {
  /* NUL separates the two halves, so an advert ending in what the serialised
     source begins with cannot hash the same as the pair that genuinely holds
     those values. Written as an escape rather than the byte itself: a literal
     NUL makes the whole file read as binary, and grep, diff and review tools
     then skip all 450 lines of it without saying so. */
  const record = JSON.stringify(source, (key, value) => (DISPLAY_ONLY.has(key) ? undefined : value));
  return (await sha256Hex(`${jobAd}\u0000${record}`)).slice(0, 24);
}

/**
 * The local screener, asked the same advert, for the record only.
 *
 * Until a task model clears the gate, the sequence is to run
 * local and frontier on the same advert, use the frontier's answer, record both,
 * and watch the disagreement rate. This is that, and the disagreement rate is
 * the only thing it produces. The verdict returned to the caller is untouched.
 *
 * Three properties keep it from becoming a liability rather than a measurement:
 *
 *  - **It cannot fail the request.** Every path is caught. The assessment above
 *    it is already decided and already paid for, and a local model that is down,
 *    slow, or answering nonsense must cost one missing row and nothing else.
 *  - **It cannot fire in production.** `screenConfig` is null without
 *    `LLM_BASE_URL`, which production leaves unset, and null without
 *    `SCREEN_MODEL`, which is opt-in everywhere.
 *  - **It cannot leak.** The advert, the reply and the comparison all go through
 *    the masker, and `predicates` is the app's closed enumeration rather than the
 *    salary floor the live prompt is given.
 *
 * The advert is stored whole rather than as the filtered paragraphs the model
 * actually read. `focusAdvert` is pure and versioned with the rest of the shape,
 * so the filtered form re-derives from the stored one, and a filter that changes
 * later can still be run over every event already collected.
 */
async function shadowScreen(args: {
  jobAd: string;
  priv: Awaited<ReturnType<typeof getPrivateData>> | null;
  job: Partial<JobDetail>;
  company: string;
  role: string;
  fit: Fit;
  jobId?: string;
}): Promise<void> {
  const config = screenConfig({
    SCREEN_BASE_URL,
    LLM_BASE_URL,
    SCREEN_MODEL,
    LLM_API_KEY,
    LLM_PROVIDER,
  });
  if (!config) return;

  try {
    const reading = await screenLocal(
      config,
      screenPayload(
        args.jobAd,
        { company: args.company, role: args.role, location: args.job.location ?? '' },
        screenerPredicates(args.priv, args.job),
      ),
    );
    const frontier = verdictFromConstraints(args.fit.constraints);

    await recordDecision({
      task: 'screening',
      version: SCREEN_SCHEMA_VERSION,
      input: {
        advert: maskText(args.jobAd, args.priv),
        company: args.company || undefined,
        role: args.role || undefined,
        contact: maskedContact(args.priv),
        predicates: predicatesFor(args.priv, args.job),
      },
      output: maskDeep(
        {
          local: reading.verdict,
          /* Kept only when nothing parsed. A reply outside the closed set is the
             failure the unparsed count exists to show, and a count with no
             example of what it counted is a number nobody can act on. */
          unparsed: reading.verdict === null ? reading.text : undefined,
          frontier,
          /* Which model the local one is being compared against, because that
             is what decides whether the disagreement rate is the promotion number
             or two prompts through one model. @see `shadowSummary`. */
          frontierModel: (() => {
            const up = upstream();
            return up ? `${up.kind}:${up.model}` : 'none';
          })(),
          agreement: agreement(reading.verdict, frontier),
          ms: reading.ms,
          outTokens: reading.outTokens,
        },
        args.priv,
      ),
      /* `local`, never `model`. The export treats a frontier verdict as a label
         and this one as a row to be confirmed by something else, which is what
         stops the student being trained on its own answers. */
      actor: { kind: 'local', id: config.model },
      jobId: args.jobId,
    });
  } catch {
    /* see above: one missing row, never a failed assessment */
  }
}

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<FitBody>(request, 256 * 1024);
  const jobAd = (body?.jobAd ?? '').trim();
  if (!jobAd) return fail(400, 'The advert text is required.');

  const [content, priv] = await Promise.all([getSiteContent(), getPrivateData().catch(() => null)]);

  /* The same source the CV is built from, plus the salary expectation the CV is
     deliberately not given. The `salary` constraint asks whether this advert pays
     what the applicant asks for, and without the field it could only ever answer
     "unknown". @see `modelSource`. */
  const source = modelSource(content, priv, { pay: true });

  const id = (body?.id ?? '').trim();
  const key = await fitKey(jobAd, source);
  const stored = id ? (await readInbox()).find((job) => job.id === id) : undefined;

  /* What the record settles on its own, worked out here rather than asked of the
     model, and written over whatever comes back. @see `recordConstraints`. */
  const hard = recordConstraints(
    stored ?? { description: jobAd },
    placesFor(priv?.contact ?? {}),
    predicatesFor(priv, {}).rightToWork === 'needs_sponsorship',
  );

  /* A title above the record's level caps the score. @see `seniorityCap`. */
  const capped = (f: Fit) => seniorityCap(f, stored?.title || body?.role, content);

  /* Before the rate limit, deliberately. That bucket exists to cap a bill, and
     an answer that is already written costs nothing — spending a slot on it
     would mean a run of re-reads locking you out of the assessment you have
     not made yet.
     A verdict stored before this route read constraints at all is not one:
     it carries a score with no answer to whether the job can be taken, which is
     the half that decides. Those are re-assessed once, and then cached like any
     other. */
  if (id && !body?.refresh && stored?.fit && stored.fitKey === key && constraintsAnswered(stored.fit)) {
    return ok({ fit: capped(withConstraints(stored.fit, hard)), cached: true });
  }

  const limit = await rateLimit('generate', clientId(request), LIMITS.generate);
  if (!limit.allowed) {
    return fail(429, `Too many assessments. Try again in ${limit.retryAfter} seconds.`);
  }

  const fallback = (reason: string) =>
    capped(withConstraints({ ...keywordFit(jobAd, JSON.stringify(source), (body?.company ?? '').trim()), reason }, hard));

  if (!upstream()) {
    return ok({
      fit: fallback(
        `No model service configured, so this is the keyword read of the advert, not a reasoned one. ${LLM_HINT}`,
      ),
    });
  }

  try {
    const raw = await callModel(
      fitPrompt(jobAd, source, { company: (body?.company ?? '').trim(), role: (body?.role ?? '').trim() }),
      /* The default. It was 4,096 on the reasoning that `coerceFit` caps every
         field, so anything past that is output nobody reads. True of the parsed
         verdict and wrong about the JSON: fourteen requirements each carrying its
         own evidence, plus four constraints with a sentence apiece, do not fit.
         On a long advert, the reply stopped mid-object, the
         parse failed, and the route answered with the free word count instead,
         which scored that advert as a good match. A truncation that degrades to a
         confident-looking number is worse than one that errors, and output is
         billed by what is produced rather than by the ceiling, so the higher
         ceiling costs nothing on the replies that never reach it. */
      8_192,
      /* Nothing here is worked out step by step: the advert states the
         requirements and the record either evidences them or does not. On a
         model that thinks before answering, that reasoning is billed as output
         and none of it reaches the screen. */
      false,
    );
    const fit = capped(withConstraints(coerceFit(raw), hard));

    /* The verdict, written down in a form a smaller model can be
       trained on. Masked here rather than on the way out — an event that never
       held a phone number cannot leak one later, whatever the export path does.
       `maskDeep` covers the verdict as well as the advert because the model
       quotes its input back: a requirement's `evidence` is a sentence about the
       record, and it is as capable of carrying an address as the record is.

       Awaited, but `recordDecision` cannot throw: the verdict is already
       decided and a full disk must not turn it into a 500. */
    await recordDecision({
      task: 'scoring',
      version: FIT_SCHEMA_VERSION,
      input: {
        advert: maskText(jobAd, priv),
        company: (body?.company ?? '').trim() || undefined,
        role: (body?.role ?? '').trim() || undefined,
        contact: maskedContact(priv),
        predicates: predicatesFor(priv, stored ?? {}),
      },
      output: maskDeep(fit, priv),
      actor: { kind: 'model', id: 'upstream' },
      jobId: id || undefined,
    });

    /* The same advert through the local screener, for the disagreement rate and
       for nothing else. Awaited rather than left floating: this route is
       serverless in production and a promise nobody waits on is a promise the
       platform kills. @see `shadowScreen`, which cannot throw and is off unless
       SCREEN_MODEL is set. */
    await shadowScreen({
      jobAd,
      priv,
      job: stored ?? {},
      company: (body?.company ?? '').trim(),
      role: (body?.role ?? '').trim(),
      fit,
      jobId: id || undefined,
    });

    /* Kept only when it came from the model. The keyword read is free, so
       storing it would be caching the cheap answer and re-buying the dear
       one. */
    if (id) {
      const list = await readInbox();
      const index = list.findIndex((job) => job.id === id);
      if (index >= 0) {
        list[index] = { ...list[index]!, fit, fitKey: key };
        await getStore().set(KEYS.jobInbox, list);
      }
    }

    return ok({ fit, cached: false });
  } catch (error) {
    // A failed assessment is not a failed request: the keyword read still
    // answers the only question that matters before applying.
    return ok({ fit: fallback(`The model call failed, showing the keyword read. ${(error as Error).message}`) });
  }
};
