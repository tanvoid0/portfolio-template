import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { fail, ok, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { timingSafeEqual } from '../../../lib/crypto';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { saveCapture, listCaptures, readCapture, deleteCapture } from '../../../models/imports';
import { jobFromCapture } from '../../../lib/jobs';
import { upsertJobs } from './jobs';
import { getStore, KEYS } from '../../../lib/store';
import { readApplications } from '../../../lib/records';
import { transitionDates } from '../../../lib/documents';

export const prerender = false;

/**
 * Where captures from the browser extension land.
 *
 * A capture the extension recognised as a job advert is also written to the
 * Jobs inbox on the way in, so relaying an advert is the whole of importing
 * one. @see `jobFromCapture`.
 *
 * ## Two callers, two authentication schemes
 *
 * POST is called by the extension's background service worker, which is NOT on
 * this origin. Every other admin route in this package is guarded by
 * `sameOriginOk` + a session cookie + a double-submit CSRF token, and none of
 * those can work here: `__Host-` cookies are `SameSite=Strict` and are not sent
 * cross-site at all, so the extension has no session to present and no CSRF
 * token to echo.
 *
 * So POST uses a bearer key instead, exactly as `api/cron/backup.ts` does for
 * Vercel Cron. Dropping `sameOriginOk` on this one verb is safe *because* the
 * credential changed: `sameOriginOk` and CSRF tokens exist to stop a third-party
 * page riding an AMBIENT credential the browser attaches by itself. A bearer
 * key is not ambient — a malicious page cannot set an `Authorization` header on
 * a cross-origin request without a preflight this route never grants, and would
 * need the key regardless.
 *
 * GET and DELETE go through `requireAdmin`, so they answer to a dashboard login
 * or to an agent token holding the `captures` scope — neither of which is the
 * ingest key. That separation is the point: the key lives in an extension's
 * storage on whatever laptop it was installed on, and it should buy the ability
 * to add a capture, never to read the pile back or delete from it.
 *
 * Since agent tokens landed, presenting the ingest key on those verbs is
 * refused by the agent-token layer rather than for want of a cookie — the same
 * 401, reached a different way, and the message deliberately does not reveal
 * that the secret is a valid credential somewhere else.
 *
 * ## No CORS headers, on purpose
 *
 * A Chrome MV3 background service worker with `host_permissions` for this
 * origin is exempt from CORS — the request never becomes a preflight and never
 * needs `Access-Control-Allow-Origin`. Adding those headers would extend this
 * route to ordinary web pages on other origins, which is precisely who should
 * not reach it. The extension works without them; anything that *needs* them is
 * something we are not trying to serve.
 */

interface IngestBody {
  source?: string;
  url?: string;
  data?: unknown;
}

/** A capture, once it has been checked. */
export interface ValidCapture {
  source: string;
  url: string;
  data: Record<string, unknown>;
}

/**
 * Payload cap. Generous for a scraped profile (a long LinkedIn page is tens of
 * kilobytes of text) and far below what would strain a function's memory.
 */
const MAX_BODY = 256 * 1024;

/**
 * Shortest key this route will accept.
 *
 * Unlike the admin password there is no rate limiter standing between this key
 * and an attacker, because there is no reason for a legitimate caller to ever
 * get it wrong — so the key itself has to be the whole defence. 32 characters
 * is what `node scripts/gen-secret.mjs` produces; the check exists to refuse a
 * hand-typed `letmein` rather than to grade real entropy.
 */
const MIN_KEY_LENGTH = 32;

/**
 * Read through `getSecret` rather than the generated binding, for the same
 * reason `auth.ts` and `mail.ts` do: the value is fetched per call rather than
 * snapshotted when the module graph loaded, so the self-check can set and clear
 * it mid-run.
 */
function ingestKey(): string {
  return getSecret('INGEST_API_KEY') || '';
}

/**
 * Checks an incoming capture.
 *
 * Exported for `scripts/test-ingest.mjs`, which runs it without a database.
 * Returns the cleaned capture, or the reason it was refused.
 */
export function validateCapture(body: IngestBody | null): { capture: ValidCapture } | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'Expected a JSON object.' };

  const source = typeof body.source === 'string' ? body.source.trim().toLowerCase() : '';
  // A slug, because it goes into a database query and shows in the dashboard.
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(source)) {
    return { error: 'source must be a slug like "linkedin" (a-z, 0-9, hyphens, 32 chars max).' };
  }

  const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
  let url = '';
  if (rawUrl) {
    if (rawUrl.length > 2048) return { error: 'url is too long.' };
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { error: 'url is not a valid URL.' };
    }
    // Anything else — javascript:, data:, file: — has no business being stored
    // and rendered as a link in the dashboard later.
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { error: 'url must be http or https.' };
    }
    url = parsed.href;
  }

  const data = body.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { error: 'data must be a JSON object.' };
  }
  if (Object.keys(data as Record<string, unknown>).length === 0) {
    return { error: 'data is empty, nothing to store.' };
  }

  return { capture: { source, url, data: data as Record<string, unknown> } };
}

/** Receives one capture from the extension. */
export const POST: APIRoute = async ({ request }) => {
  const expected = ingestKey();
  if (!expected) return fail(503, 'INGEST_API_KEY is not configured.');
  if (expected.length < MIN_KEY_LENGTH) {
    return fail(503, `INGEST_API_KEY is too short; use at least ${MIN_KEY_LENGTH} characters.`);
  }

  const supplied = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!supplied || !timingSafeEqual(supplied, expected)) return fail(401, 'Not authorised.');

  // Caps how fast a captured-page firehose can fill the collection. The caller
  // is authenticated, so this protects storage, not the key.
  const limit = await rateLimit('ingest', clientId(request), LIMITS.ingest);
  if (!limit.allowed) {
    return fail(429, `Too many captures. Try again in ${limit.retryAfter} seconds.`);
  }

  const body = await readJsonBody<IngestBody>(request, MAX_BODY);
  // `readJsonBody` returns null for both "too big" and "not JSON", and the
  // caller cannot tell them apart from the outside, so say both.
  if (!body) return fail(400, `Body must be JSON and under ${Math.floor(MAX_BODY / 1024)}KB.`);

  const checked = validateCapture(body);
  if ('error' in checked) return fail(400, checked.error);

  let id: string;
  try {
    id = await saveCapture(checked.capture);
  } catch (error) {
    return fail(502, `Could not store the capture. ${(error as Error).message}`);
  }

  /* An advert becomes a row in the Jobs inbox as well as a capture.
   *
   * The extension had already parsed the advert's pane before this request was
   * made — every field the inbox shows was sitting in `data`. Without this the
   * capture landed where nothing downstream reads, the Jobs panel stayed empty,
   * and the owner was told to add the advert by hand in a dashboard that has no
   * form for adding one.
   *
   * The ingest key gains no reach from it. It could already append; it still
   * cannot read the pile back or delete from it, and `upsertJobs` caps the
   * inbox at the same 200 rows `PUT /api/admin/jobs` is capped at.
   *
   * Never fatal. The capture is what was asked for and it is already stored —
   * failing the request over the extra row would have the extension retry a
   * capture that had landed, and store it twice. */
  let job = '';
  try {
    const advert = jobFromCapture(checked.capture.source, checked.capture.url, checked.capture.data);
    if (advert) {
      await upsertJobs([advert]);
      job = advert.id;
    }
  } catch (error) {
    /* The capture stands, and the advert is still in it. Said out loud, though:
       the response just omits `job`, so a run where every advert failed to land
       looks exactly like a run of captures that carried no advert. Vercel
       collects a function's stderr, which is all this needs to be findable. */
    console.warn('[ingest] capture stored, advert row not written:', checked.capture.url, error);
  }

  /* An advert that says the application went in closes the application here.
   *
   * The owner presses Submit, which is the one step in this pipeline that is
   * deliberately theirs. Everything after it is bookkeeping, and bookkeeping
   * they were being asked to do by hand: run a command to tell the database
   * something the advert already said in words. Relaying the advert now says it
   * for them, so the next read of a submitted job completes its own row.
   *
   * Only ever `draft` to `applied`. An application that has reached
   * `interview`, `offer` or `rejected` has moved past what a job board knows
   * about, and walking it backwards on a stale read would lose the only part of
   * the record a person actually maintains.
   *
   * Never fatal, for the same reason the advert row above is not: the capture
   * is what was asked for and it is already stored. */
  let closed = '';
  try {
    if (checked.capture.data.applied === true) closed = await markApplied(checked.capture.url);
  } catch (error) {
    /* The capture stands, and the advert in it still says what it says. But a
       job the owner has actually applied to staying at `draft` is a row they
       will be asked to fix by hand later, with nothing saying why. */
    console.warn('[ingest] capture stored, application not marked applied:', checked.capture.url, error);
  }

  return ok({
    id,
    source: checked.capture.source,
    ...(job ? { job } : {}),
    ...(closed ? { applied: closed } : {}),
  });
};

/**
 * Moves the application for this advert to `applied`, and says which.
 *
 * Matched on the advert's numeric id inside the URL rather than on a job id,
 * because the two are minted differently — an imported job is
 * `imported-globex-support-engineer` while its application is
 * `globex-support-engineer` — and the number is what both of them
 * genuinely share. It is stored on the application as `reference`, in the form
 * `LinkedIn 1000000004`.
 *
 * Returns '' when nothing matched, which is the ordinary case: most captures
 * are adverts nobody has applied to.
 */
async function markApplied(url: string): Promise<string> {
  /* Both sides matched as a whole number, and that is the security of it rather
     than tidiness. `includes` was a substring test, so `/jobs/view/1` matched
     the reference `LinkedIn 1000000004` and every other reference with a 1 in
     it. Since the URL and the `applied` flag both arrive in the request body,
     and `INGEST_API_KEY` is the low-privilege credential a paired device
     exchanges for, that let anything holding the capture key walk the whole
     list flipping drafts to `applied` one digit at a time. An application
     marked sent is one the board stops working, so the cost of a wrong match is
     a job the owner believes they applied for and never did.

     The length floor is the same argument: LinkedIn ids run to ten digits, and
     a short one has no business matching anything. */
  const digits = url.match(/\/jobs\/view\/(\d{5,})(?:\D|$)/)?.[1];
  if (!digits) return '';

  const list = await readApplications();

  const at = list.findIndex(
    (application) =>
      (application.status ?? 'draft') === 'draft' &&
      String(application.reference ?? '').match(/\d{5,}/)?.[0] === digits,
  );
  if (at < 0) return '';

  const row = list[at]!;
  list[at] = {
    ...row,
    status: 'applied',
    ...transitionDates(row, { status: 'applied', appliedAt: row.appliedAt, followUpAt: row.followUpAt }),
    updatedAt: new Date().toISOString(),
  };
  await getStore().set(KEYS.applications, list);
  return list[at]!.id;
}

/**
 * Lists captures, or returns one in full with `?id=`.
 *
 * A dashboard login, or an agent token scoped to `captures`. The ingest key
 * does not open this door.
 */
export const GET: APIRoute = async ({ request, url }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const id = url.searchParams.get('id');
  try {
    if (id) {
      const capture = await readCapture(id);
      return capture ? ok({ capture }) : fail(404, 'No such capture.');
    }
    const source = url.searchParams.get('source') || undefined;
    const limit = Number.parseInt(url.searchParams.get('limit') || '50', 10);
    const captures = await listCaptures(Number.isFinite(limit) ? limit : 50, source);
    return ok({ captures });
  } catch (error) {
    return fail(502, `Could not read the captures. ${(error as Error).message}`);
  }
};

/** Drops one capture. A dashboard login, or a `captures`-scoped agent token. */
export const DELETE: APIRoute = async ({ request, url }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const id = url.searchParams.get('id');
  if (!id) return fail(400, 'Which capture? Pass ?id=.');

  try {
    return (await deleteCapture(id)) ? ok({ deleted: id }) : fail(404, 'No such capture.');
  } catch (error) {
    return fail(502, `Could not delete the capture. ${(error as Error).message}`);
  }
};
