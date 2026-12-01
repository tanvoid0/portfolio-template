import type { APIRoute } from 'astro';
import { fail, ok, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { getStore, KEYS } from '../../../lib/store';
import { readApplications, readInbox } from '../../../lib/records';
import { probeFor, verdictFor } from '../../../lib/recheck';
import { safeUrl } from '../../../lib/chat';
import { advertUrl } from '../../../lib/documents';

export const prerender = false;

/**
 * Asks each advert whether it is still open, and writes `closedAt` where it is
 * not. Inbox rows and draft or hold applications; a row checked in the last 24
 * hours is skipped, so the board can fire this on every load.
 *
 * A probe that is not a clear closed signal leaves the row exactly as it was.
 * Returns `{checked, closed, remaining}`: `remaining` is what the budget did
 * not reach, so the caller runs it again.
 */

const SKIP_MS = 24 * 3_600_000;
const BUDGET_MS = 40_000;
const CONCURRENCY = 8;

type Target = { kind: 'job' | 'app'; id: string; url: string };

async function probe(url: string): Promise<boolean | null> {
  try {
    const target = safeUrl(probeFor(url)); // the stored advert URL is not trusted: no private hosts
    /* Redirects are not followed: a hop to a private host would be requested
       before any check could see it. A 3xx is not a verdict, so it changes nothing. */
    const res = await fetch(target, {
      headers: { Accept: 'application/json, text/html' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    return verdictFor(res.status, res.status === 200 ? (await res.text()).slice(0, 200_000) : '', url);
  } catch {
    return null; // network error or refused host: no verdict
  }
}

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('admin', clientId(request), LIMITS.admin);
  if (!limit.allowed) return fail(429, `Too many rechecks. Try again in ${limit.retryAfter} seconds.`);

  const store = getStore();
  const fresh = Date.now() - SKIP_MS;
  const stale = (checked?: string) => !checked || Date.parse(checked) < fresh;

  const [jobs, apps] = await Promise.all([readInbox(), readApplications()]);
  const todo: Target[] = [
    ...jobs.filter((j) => j.url && !j.closedAt && stale(j.openCheckedAt)).map((j) => ({ kind: 'job' as const, id: j.id, url: j.url })),
    ...apps
      .filter((a) => ['draft', 'hold'].includes(a.status ?? 'draft') && advertUrl(a) && !a.closedAt && stale(a.openCheckedAt))
      .map((a) => ({ kind: 'app' as const, id: a.id, url: advertUrl(a) })),
  ];

  const results = new Map<string, boolean>();
  const deadline = Date.now() + BUDGET_MS;
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < todo.length && Date.now() < deadline) {
        const t = todo[next++]!;
        const closed = await probe(t.url);
        if (closed !== null) results.set(`${t.kind}:${t.id}`, closed);
      }
    }),
  );

  /* Re-read just before writing and patch by id: the probes took seconds and
     the lists may have changed under them. */
  const now = new Date().toISOString();
  const patch = <T extends { id: string; closedAt?: string; openCheckedAt?: string }>(list: T[], kind: string) =>
    list.map((row) => {
      const closed = results.get(`${kind}:${row.id}`);
      if (closed === undefined) return row;
      return { ...row, openCheckedAt: now, ...(closed && { closedAt: now }) };
    });

  if (todo.some((t) => t.kind === 'job' && results.has(`job:${t.id}`)))
    await store.set(KEYS.jobInbox, patch(await readInbox(), 'job'));
  if (todo.some((t) => t.kind === 'app' && results.has(`app:${t.id}`)))
    await store.set(KEYS.applications, patch(await readApplications(), 'app'));

  return ok({ checked: results.size, closed: [...results.values()].filter(Boolean).length, remaining: todo.length - results.size });
};
