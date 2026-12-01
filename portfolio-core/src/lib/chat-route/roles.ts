import type { APIRoute } from 'astro';
import { readApplications, readInbox } from '../records';
import { reviewNotes } from '../critique';
import { fit } from '../chat';
/* The pipeline's roles, as the routes that already implement them. @see `roleTool`. */
import { POST as assessRoute } from '../../pages/api/admin/jobs';
import { POST as generateRoute } from '../../pages/api/admin/generate';
import { POST as critiqueRoute } from '../../pages/api/admin/critique';
import { PUT as saveApplicationRoute } from '../../pages/api/admin/applications';

/* -------------------------------------------------------------------------- */
/* the pipeline's roles                                                        */
/* -------------------------------------------------------------------------- */

/**
 * What one role needs: its own model call, plus a round left over to report in.
 *
 * Measured rather than guessed. An assessment on a full advert came back in
 * about twenty seconds and the answering round wants ten, so a role started
 * with less than this remaining is a role whose result nobody will be told
 * about. @see the refusal in `roleTool`, which is where that matters.
 */
const ROLE_ROOM = 32_000;

/** The sibling routes `run_role` composes, by the path each answers on. */
const ROLE_ROUTES: Record<string, APIRoute> = {
  '/api/admin/jobs': assessRoute,
  '/api/admin/generate': generateRoute,
  '/api/admin/critique': critiqueRoute,
  '/api/admin/applications': saveApplicationRoute,
};

/** An employer's site, as the source line on an application. */
const hostOf = (url: unknown): string => {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/**
 * One sibling route, called in process with this request's own credentials.
 *
 * The cookie and the CSRF header are forwarded rather than re-minted, and that
 * is the load-bearing part. A sub-request able to authenticate itself would be
 * a way for this route to reach further than the person who asked it to, which
 * is the one thing the admin guard exists to stop. Origin and host travel
 * together so the same-origin check sees the pair it already accepted once.
 */
async function sub(request: Request, path: string, method: 'POST' | 'PUT', body: unknown): Promise<any> {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const name of ['cookie', 'x-csrf-token', 'origin', 'host', 'x-forwarded-host']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const response = await ROLE_ROUTES[path]!({
    request: new Request(new URL(path, request.url), { method, headers, body: JSON.stringify(body) }),
  } as any);

  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok === false) {
    throw new Error(String(payload?.error ?? `${path} answered ${response.status}.`));
  }
  return payload;
}

/**
 * Assess an advert, draft a document against it, or read a draft adversarially.
 *
 * Three roles rather than three tools, and each one is a call to the route that
 * already holds it. Nothing about the judgement lives here: the prompts, the
 * coercers, the fit cache and the rate limits are all in those routes, and the
 * only thing this function contributes is the plumbing between them, plus the
 * two decisions that plumbing forces — what an application row is called, and
 * what happens to a critique when the document under it is rewritten.
 */
async function roleTool(request: Request, args: Record<string, any>, deadline: number): Promise<unknown> {
  const role = String(args?.role ?? '').trim();
  const kind: 'cv' | 'letter' = args?.kind === 'letter' ? 'letter' : 'cv';

  /* Refused rather than started, when starting it would use the rest of the
     turn. A role finishes and stores its answer either way; what it loses is
     the round that tells the owner it did. That is the turn which reported
     failure while two completed assessments sat in the database, and a refusal
     the model can read out is a better version of the same limit. */
  if (Date.now() > deadline - ROLE_ROOM) {
    throw new Error(
      `Not enough of this turn is left to run the ${role || 'role'} and still report on it. Say so, and it will run first in the next message.`,
    );
  }

  if (role === 'critique') {
    const id = String(args?.applicationId ?? '').trim();
    if (!id) throw new Error('critique needs applicationId. Read the applications resource to find it.');

    const reply = await sub(request, '/api/admin/critique', 'POST', { id, kind });
    return fit({
      role,
      applicationId: id,
      kind,
      filed: `application ${id}, critique.${kind}`,
      critique: reply?.critique ?? reply,
    });
  }

  const jobId = String(args?.jobId ?? '').trim();
  if (!jobId) {
    throw new Error(
      `${role || 'run_role'} needs jobId, the id of a row in the Jobs inbox. Read the jobs resource for it.`,
    );
  }

  const job: any = (await readInbox()).find((row) => row?.id === jobId);
  if (!job) throw new Error(`No advert with the id "${jobId}" is in the inbox.`);

  if (role === 'assess') {
    const reply = await sub(request, '/api/admin/jobs', 'POST', {
      id: jobId,
      jobAd: job.description,
      refresh: args?.refresh === true,
    });

    /* Trimmed on the way out rather than sent whole. A tool result is re-sent
       with every later round of the same turn, and a verdict carries prose per
       requirement; the rest of it is one `read_data` away on the row itself. */
    const verdict = reply?.fit ?? {};
    return fit({
      role,
      jobId,
      title: job.title,
      company: job.company,
      cached: reply?.cached === true,
      score: verdict.score,
      level: verdict.level,
      verdict: verdict.verdict,
      constraints: verdict.constraints,
      requirements: verdict.requirements,
      reasonsToPause: verdict.reasonsToPause,
    });
  }

  if (role !== 'draft') throw new Error(`"${role}" is not a role. Use assess, draft or critique.`);

  const id = jobId.replace(/^imported-/, '');
  const list = await readApplications();
  const existing: any = list.find((row) => row?.id === id) ?? {};

  /* A second draft answers the first critique rather than rolling the dice
     again. @see `reviewNotes`, which is shared with the document screen so that
     the loop is the same loop from either surface. */
  const notes = reviewNotes(existing.critique?.[kind]?.findings, kind);

  const written = await sub(request, '/api/admin/generate', 'POST', {
    kind,
    jobAd: job.description,
    company: job.company,
    role: job.title,
    ...(notes ? { notes } : {}),
  });

  const document = written?.document;
  if (!document) throw new Error('The generator returned no document.');

  /* Named by EMPLOYER, the way a person would name it. The model picks the
     filename otherwise and picks inconsistently, and two adverts both called
     "Software Engineer" write over each other's file. @see `apply-pack.mjs`,
     which names them the same way for the same reason. */
  const who = String(document.header?.name ?? document.sender?.name ?? '');
  if (who && job.company) {
    document.filename = `${who} ${kind === 'cv' ? 'CV' : 'Cover Letter'} - ${job.company}`
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* A critique of the document this call just replaced is worse than no
     critique: it is a clean verdict about text that no longer exists, which is
     the one state in which somebody sends a draft believing it was checked.
     The dashboard drops it on an edit for the same reason. Read into `notes`
     above first, so this draft answers it on the way out. */
  const critique = { ...(existing.critique ?? {}) };
  delete critique[kind];

  const assessed = job.fit ?? {};
  const application = {
    ...existing,
    id,
    company: job.company ?? '',
    role: job.title ?? '',
    reference: existing.reference || job.url || '',
    jobAd: job.description ?? '',
    [kind]: document,
    critique: Object.keys(critique).length ? critique : undefined,
    status: existing.status ?? 'draft',
    source: existing.source || hostOf(job.url),
    notes: [
      assessed.score ? `Fit ${assessed.score}/${assessed.level ?? '?'}.` : 'Not assessed.',
      `Unsupported claims in the ${kind}: ${(written.unsupported ?? []).join(', ') || 'none'}.`,
    ].join(' '),
  };

  await sub(request, '/api/admin/applications', 'PUT', { application });

  return fit({
    role,
    jobId,
    applicationId: id,
    kind,
    saved: true,
    filename: document.filename ?? '',
    unsupported: written.unsupported ?? [],
    note: 'Saved as a draft. Nothing has been sent, and nothing reaches an employer until the owner sends it.',
  });
}

export { roleTool };
