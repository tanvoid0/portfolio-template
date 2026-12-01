import type { APIRoute } from 'astro';
import { fail, json, clientId, readJsonBody, sameOriginOk } from '../../../lib/http';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { verifyPassword } from '../../../lib/crypto';
import { adminPasswordHash, createSession, isConfigured, clearSessionCookie } from '../../../lib/auth';
import { coarseAgent } from '../../../lib/tokens';
import { isMissingStoreOnVercel } from '../../../lib/store';
import { sendMail, ownerAddress } from '../../../lib/mail';
import { signInEmail } from '@profile/mail-template';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!isConfigured()) {
    return fail(503, 'Dashboard is not configured. Set ADMIN_PASSWORD_HASH and SESSION_SECRET (32 characters or more).');
  }
  // The limiter below refuses when it cannot count, so say why rather than "too many".
  if (isMissingStoreOnVercel()) return fail(503, 'Sign-in needs a database. Set DATABASE_URI.');

  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  // Two windows, and both have to allow the attempt: one for this client, one
  // for everybody at once. The per-client window is the useful one in normal
  // operation; the global window is what an attacker spreading guesses across
  // many addresses runs into instead of nothing at all.
  const perClient = await rateLimit('login', clientId(request), LIMITS.login);
  // Counted only for attempts this client was allowed, or one address could fill it for everyone.
  const global = perClient.allowed ? await rateLimit('login', 'all-clients', LIMITS.loginGlobal) : perClient;

  if (!perClient.allowed || !global.allowed) {
    const retryAfter = Math.max(perClient.retryAfter, global.retryAfter);
    return json({ ok: false, error: 'Too many attempts. Try again later.' }, 429, {
      'Retry-After': String(retryAfter),
    });
  }

  const body = await readJsonBody<{ password?: unknown }>(request, 8 * 1024);
  const password = typeof body?.password === 'string' ? body.password : '';

  // Always run the KDF, even for an empty password, so response time does not
  // reveal whether the field was populated.
  const valid = await verifyPassword(password, adminPasswordHash());

  if (!valid) {
    return json({ ok: false, error: 'Incorrect password.', remaining: perClient.remaining }, 401, {
      'Set-Cookie': clearSessionCookie(),
    });
  }

  const { cookie, csrf } = await createSession();

  // Detection, not prevention. Rate limiting narrows how fast a password can be
  // guessed; nothing else in the app would tell the owner that a guess landed.
  // Fire-and-forget: a mail outage must not stop the owner signing in.
  const owner = ownerAddress();
  if (owner) {
    void sendMail({
      to: owner,
      ...signInEmail({
        at: new Date(),
        agent: coarseAgent(request.headers.get('user-agent')),
        country: request.headers.get('x-vercel-ip-country') || 'unknown',
      }),
    });
  }

  return json({ ok: true, csrf }, 200, { 'Set-Cookie': cookie });
};
