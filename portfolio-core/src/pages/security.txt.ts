import type { APIRoute } from 'astro';
import { getSiteContent } from '../lib/content';

/**
 * RFC 9116. Where to send a security report, in the one place a researcher
 * looks before falling back to guessing at an address.
 *
 * Generated rather than static for `Expires`, which the RFC requires and says
 * should be under a year out. A stale one is worse than none — it reads as an
 * address nobody watches any more — so it is recomputed at every build, and
 * this site rebuilds whenever content is published.
 *
 * Served from `/security.txt` because Astro's page glob skips dot-prefixed
 * directories, so `src/pages/.well-known/` builds to nothing at all. The
 * canonical `/.well-known/security.txt` is a rewrite in vercel.json. Both
 * paths are valid under the RFC; only the well-known one is required.
 */
const EXPIRY_MONTHS = 6;

export const GET: APIRoute = async ({ site }) => {
  const expires = new Date();
  expires.setMonth(expires.getMonth() + EXPIRY_MONTHS);

  const canonical = site ? new URL('.well-known/security.txt', site).href : null;
  // The same address the public page advertises, so an edit in the dashboard
  // moves both together.
  const { profile } = await getSiteContent();

  return new Response(
    [
      `Contact: mailto:${profile.email}`,
      `Expires: ${expires.toISOString().replace(/\.\d{3}Z$/, 'Z')}`,
      'Preferred-Languages: en',
      ...(canonical ? [`Canonical: ${canonical}`] : []),
      '',
      '# This is a personal portfolio with a token-gated private record.',
      '# Reports about the access-link mechanism, the dashboard or the response',
      '# headers are welcome. There is no bounty and no formal SLA, expect a',
      '# reply within a few days.',
      '',
    ].join('\n'),
    { headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
  );
};
