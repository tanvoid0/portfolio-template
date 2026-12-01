import type { APIRoute } from 'astro';
import { fail, json, readJsonBody, sameOriginOk, clientId } from '../../lib/http';
import { rateLimit, LIMITS } from '../../lib/rate-limit';
import { checkToken, consumeToken, appendAccessLog, coarseAgent } from '../../lib/tokens';
import { sha256Hex } from '../../lib/crypto';
import {
  createGrantCookie,
  issueCode,
  checkCode,
  emailMatches,
  normaliseEmail,
  CODE_TTL_MINUTES,
} from '../../lib/grant';
import { sendMail, ownerAddress, mailConfigured } from '../../lib/mail';
import { expandScopes } from '../../lib/private-data';
import { verificationEmail, openedEmail } from '@profile/mail-template';

export const prerender = false;

const SEND_FLOOR_MS = 3000;

/**
 * Email verification for links issued with `requireEmail`.
 *
 * Two steps over one endpoint: a request without `code` sends one out, a
 * request with `code` redeems the link and returns the grant cookie.
 *
 * The address is never disclosed, only checked. A wrong address gets the same
 * response as a right one — otherwise this route would confirm to anyone
 * holding a forwarded link exactly who it was meant for.
 */
export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const limit = await rateLimit('verify', clientId(request), LIMITS.verify);
  if (!limit.allowed) {
    return json({ ok: false, error: 'Too many attempts. Please wait a few minutes.' }, 429, {
      'Retry-After': String(limit.retryAfter),
    });
  }

  const body = await readJsonBody<{ link?: unknown; email?: unknown; code?: unknown }>(request, 4 * 1024);
  const link = typeof body?.link === 'string' ? body.link.trim() : '';
  const email = typeof body?.email === 'string' ? normaliseEmail(body.email) : '';
  const supplied = typeof body?.code === 'string' ? body.code.trim() : '';

  if (!link || link.length > 200) return fail(400, 'This access link is not valid.');
  if (!email || email.length > 200 || !email.includes('@')) return fail(400, 'Enter a valid email address.');

  const result = await checkToken(link);
  if (result.status !== 'granted') return fail(403, 'This access link is not valid.');

  const token = result.token;
  if (!token.requireEmail) return fail(400, 'This link does not use email verification.');
  if (!mailConfigured() || !token.recipientEmail) {
    return fail(503, 'Verification is unavailable right now. Please request a new link.');
  }

  const addressOk = emailMatches(email, token.recipientEmail);

  /* --- step 1: send a code ------------------------------------------------ */
  if (!supplied) {
    // Counted before the address is judged, so the refusal says nothing about it.
    const sends = await rateLimit('verify-send', token.id, LIMITS.verifySend);
    if (!sends.allowed) return fail(429, 'Too many codes have been requested for this link. Try again later.');

    /* The same wait and the same answer either way. Only a matching address
       talks to the mail server, and neither its delay nor its failure may show. */
    const floor = new Promise((resolve) => setTimeout(resolve, SEND_FLOOR_MS));
    if (addressOk) {
      const code = await issueCode(token.id);
      const delivered = await sendMail({
        to: token.recipientEmail,
        ...verificationEmail({ code, minutes: CODE_TTL_MINUTES }),
      });
      if (!delivered) console.error('verification code not sent for link', token.id);
    }
    await floor;

    return json({ ok: true, sent: true });
  }

  /* --- step 2: redeem ----------------------------------------------------- */
  const logBase = {
    at: new Date().toISOString(),
    tokenId: token.id,
    label: token.label,
    agent: coarseAgent(request.headers.get('user-agent')),
    country: request.headers.get('x-vercel-ip-country') || 'unknown',
  };

  // Check the code even when the address is wrong, so both failures cost the
  // same work and return the same message.
  const codeResult = await checkCode(token.id, supplied);

  if (!addressOk || codeResult !== 'ok') {
    await appendAccessLog({ ...logBase, outcome: 'unverified' });
    // One message: which way it failed would tell a stranger whether a code was ever sent to that address.
    return fail(403, 'That code is not correct or has expired. Request a new one.');
  }

  const consumed = await consumeToken(link, { emailVerified: true });
  if (consumed.status !== 'granted') return fail(403, 'This access link is no longer valid.');

  await appendAccessLog({ ...logBase, outcome: 'granted' });

  const owner = ownerAddress();
  if (owner) {
    void sendMail({
      to: owner,
      ...openedEmail({
        label: token.label,
        organisation: token.organisation,
        scopes: expandScopes(token.scopes),
        views: consumed.token.views,
        maxViews: token.maxViews,
        agent: logBase.agent,
        verifiedEmail: token.recipientEmail,
      }),
    });
  }

  return json({ ok: true, redirect: '/access' }, 200, {
    'Set-Cookie': await createGrantCookie(await sha256Hex(link), consumed.token.expiresAt),
  });
};
