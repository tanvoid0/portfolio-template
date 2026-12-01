/**
 * Unique-per-day counting, shared by `/api/dl` and `/api/stats`.
 *
 * "Visitor" is a hash of the day, the address and the browser, kept two days
 * and never readable back. No cookie. The same person tomorrow counts again.
 */
import { SESSION_SECRET } from 'astro:env/server';
import { clientId } from './http';
import { sha256Hex } from './crypto';
import { rateLimit, LIMITS } from './rate-limit';
import { getStore } from './store';
import { isBot } from './downloads';

export const PV_COUNT = 'pv:count:';
export const TOTAL = { views: 'total:views', downloads: 'total:downloads' };

/** Adds one to each key unless this visitor was already counted for `subject` today. Never throws. */
export async function countUnique(request: Request, subject: string, keys: string[]): Promise<void> {
  const agent = request.headers.get('user-agent') ?? '';
  // `astro dev` shares the live database, so local browsing is not counted.
  if (isBot(agent) || import.meta.env?.DEV) return;
  try {
    const who = clientId(request);
    if (!(await rateLimit('count', who, LIMITS.access)).allowed) return;
    const day = new Date().toISOString().slice(0, 10);
    const seen = await sha256Hex([SESSION_SECRET, day, who, agent, subject].join('|'));
    const store = getStore();
    // The second limit is for everyone at once: counters are kept for good, and a script can invent subjects.
    if ((await store.incr(`seen:${seen.slice(0, 32)}`, 2 * 86_400)) === 1 && (await rateLimit('count-all', 'all', LIMITS.countAll)).allowed) {
      await Promise.all(keys.map((key) => store.incr(key, null)));
    }
  } catch (error) {
    // Counting must never cost somebody their page or their download.
    console.error('not counted', error);
  }
}
