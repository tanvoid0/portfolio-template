import { REGION } from '../../../lib/region';
import type { APIRoute } from 'astro';
import { fail, ok, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { getStore, KEYS } from '../../../lib/store';
import { readInbox } from '../../../lib/records';
import { matchSponsor, skilledWorkerNames, sponsorIndex } from '../../../lib/sponsors';

export const prerender = false;

const PUBLICATION =
  'https://www.gov.uk/api/content/government/publications/register-of-licensed-sponsors-workers';

/**
 * Check every inbox employer against the Home Office register of licensed
 * sponsors and write the verdict on its rows as `sponsor`, which
 * `recordConstraints` reads for the authorisation constraint.
 *
 * The register is an ~11MB CSV, downloaded here and dropped when the request
 * ends: never stored, never bundled, because it changes weekly. A miss is
 * `unknown`, not `no`. @see `matchSponsor`.
 */
export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('admin', clientId(request), LIMITS.admin);
  if (!limit.allowed) return fail(429, `Too many requests. Try again in ${limit.retryAfter} seconds.`);

  if (REGION !== 'uk') return fail(400, 'The sponsor register check covers the UK only. Set "region" to "uk" in instance/settings.json to use it.');

  let csv: string;
  try {
    const page = await (await fetch(PUBLICATION)).json();
    const url = (page?.details?.attachments ?? []).find((a: { url?: string }) => /\.csv$/i.test(a.url ?? ''))?.url;
    if (!url) return fail(502, 'The register publication lists no CSV.');
    const res = await fetch(url);
    if (!res.ok) return fail(502, `The register download answered ${res.status}.`);
    csv = await res.text();
  } catch {
    return fail(502, 'Could not reach the sponsor register.');
  }

  const index = sponsorIndex(skilledWorkerNames(csv));
  if (!index.size) return fail(502, 'The register held no Skilled Worker rows.');

  /* Verdicts first, then re-read and patch only `sponsor` by id, so the window
     between read and write is short and an edit made meanwhile survives. */
  const verdicts = new Map<string, ReturnType<typeof matchSponsor>>();
  for (const job of await readInbox())
    if (job.company && !verdicts.has(job.company)) verdicts.set(job.company, matchSponsor(job.company, index));

  const inbox = await readInbox();
  const checkedAt = new Date().toISOString();
  const patched = inbox.map((job) => {
    const verdict = job.company && verdicts.get(job.company);
    return verdict ? { ...job, sponsor: { ...verdict, checkedAt } } : job;
  });
  await getStore().set(KEYS.jobInbox, patched);

  const yes = [...verdicts.values()].filter((v) => v.verdict === 'yes').length;
  return ok({ employers: verdicts.size, yes, unknown: verdicts.size - yes });
};
