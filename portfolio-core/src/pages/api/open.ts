import type { APIRoute } from 'astro';
import { fail, clientId, sameOriginOk } from '../../lib/http';
import { rateLimit, LIMITS } from '../../lib/rate-limit';
import { consumeToken, appendAccessLog, coarseAgent } from '../../lib/tokens';
import { createGrantCookie } from '../../lib/grant';
import { sha256Hex } from '../../lib/crypto';
import { sendMail, ownerAddress } from '../../lib/mail';
import { expandScopes } from '../../lib/private-data';
import { openedEmail } from '@profile/mail-template';

export const prerender = false;

/**
 * Redemption, as a POST.
 *
 * Deliberately not a GET. Corporate mail security — Defender Safe Links and
 * similar — fetches every URL in a message before the recipient ever sees it.
 * A link that redeemed on GET would be spent by the scanner, and a one-view
 * link would arrive already exhausted. Scanners do not submit forms, so the
 * view is spent by a person clicking "Open the record" and by nobody else.
 *
 * It is a plain form submission, so it works with JavaScript disabled.
 */
export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const limit = await rateLimit('access', clientId(request), LIMITS.access);
  if (!limit.allowed) return fail(429, 'Too many requests. Please wait a moment.');

  const form = await request.formData().catch(() => null);
  const link = String(form?.get('link') ?? '').trim();
  if (!link || link.length > 200) return fail(400, 'This access link is not valid.');

  const result = await consumeToken(link);

  // Send failures back to the link page, which already explains every outcome.
  if (result.status !== 'granted') {
    return new Response(null, {
      status: 303,
      headers: { Location: `/r/${encodeURIComponent(link)}`, 'Cache-Control': 'no-store' },
    });
  }

  const token = result.token;
  const agent = coarseAgent(request.headers.get('user-agent'));

  await appendAccessLog({
    at: new Date().toISOString(),
    tokenId: token.id,
    label: token.label,
    outcome: 'granted',
    agent,
    country: request.headers.get('x-vercel-ip-country') || 'unknown',
  });

  const owner = ownerAddress();
  if (owner) {
    // Notification must never delay or break a legitimate agency's access.
    void sendMail({
      to: owner,
      ...openedEmail({
        label: token.label,
        organisation: token.organisation,
        scopes: expandScopes(token.scopes),
        views: token.views,
        maxViews: token.maxViews,
        agent,
      }),
    });
  }

  return new Response(null, {
    status: 303,
    headers: {
      Location: '/access',
      'Set-Cookie': await createGrantCookie(await sha256Hex(link), token.expiresAt),
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
};
