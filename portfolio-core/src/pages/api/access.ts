import type { APIRoute } from 'astro';
import { fail, json, clientId } from '../../lib/http';
import { rateLimit, LIMITS } from '../../lib/rate-limit';
import { checkTokenByHash } from '../../lib/tokens';
import { readGrantCookie, clearGrantCookie } from '../../lib/grant';
import { getPrivateData, projectScopes, expandScopes } from '../../lib/private-data';

export const prerender = false;

/**
 * GET /api/access — reads the grant cookie set at `/r/<code>`.
 *
 * The token itself never reaches this route. It was spent once at redemption;
 * what remains is a signed cookie carrying the token's hash, so the record is
 * re-checked on every request and a revocation or expiry ends a session that is
 * already open.
 *
 * This is the only route that returns private data without an admin session.
 * Everything it returns passes through `projectScopes`, so a grant can never
 * reach data outside the scopes its link was issued with.
 */
export const GET: APIRoute = async ({ request }) => {
  const limit = await rateLimit('access', clientId(request), LIMITS.access);
  if (!limit.allowed) {
    return json({ ok: false, error: 'Too many requests. Please wait a moment.' }, 429, {
      'Retry-After': String(limit.retryAfter),
    });
  }

  const hash = await readGrantCookie(request);
  if (!hash) return fail(401, 'No active session. Please open your access link again.');

  const result = await checkTokenByHash(hash);

  /* `exhausted` is let through: this cookie exists only because a view was spent
     to make it, so refusing here took the last view away from whoever spent it. */
  if (!result.token || (result.status !== 'granted' && result.status !== 'exhausted')) {
    const messages: Record<string, string> = {
      expired: 'This access link has expired. Please request a new one.',
      revoked: 'This access link has been revoked.',
      unknown: 'This access link is not valid.',
    };
    // Drop the cookie too — the session is over, not merely rejected.
    return json({ ok: false, status: result.status, error: messages[result.status] }, 403, {
      'Set-Cookie': clearGrantCookie(),
    });
  }

  const token = result.token;
  const data = await getPrivateData();

  // Redemption is the audited event; a reload of an open session is not, which
  // is also why it no longer spends a view.
  return json({
    ok: true,
    grant: {
      label: token.label,
      organisation: token.organisation,
      // Expanded here, so the record renderer only ever deals in real ids.
      scopes: expandScopes(token.scopes),
      issuedAt: token.createdAt,
      expiresAt: token.expiresAt,
      viewsRemaining: token.maxViews === null ? null : Math.max(0, token.maxViews - token.views),
      note: token.note,
    },
    data: projectScopes(data, token.scopes),
  });
};
