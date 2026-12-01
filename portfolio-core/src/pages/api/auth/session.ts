import type { APIRoute } from 'astro';
import { fail, json, sameOriginOk } from '../../../lib/http';
import { getSession, clearSessionCookie, isConfigured } from '../../../lib/auth';

export const prerender = false;

/** Lets the dashboard restore state on reload without re-prompting. */
export const GET: APIRoute = async ({ request }) => {
  if (!isConfigured()) return json({ ok: false, configured: false });

  const session = await getSession(request);
  if (!session) return json({ ok: false, configured: true });

  return json({ ok: true, configured: true, csrf: session.csrf, expiresAt: session.exp });
};

/** Sign out. Origin-checked so a cross-site page cannot force a logout. */
export const DELETE: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');
  return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
};
