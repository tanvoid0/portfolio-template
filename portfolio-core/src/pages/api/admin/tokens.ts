import type { APIRoute } from 'astro';
import { fail, ok, json, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { requireAdmin } from '../../../lib/auth';
import { createToken, listTokens, revokeToken, deleteToken } from '../../../lib/tokens';
import { SCOPES } from '@profile/data/private-default';
import { ALL_SCOPES, type PrivateScopeGrant } from '../../../lib/private-data';
import { mailConfigured } from '../../../lib/mail';
import { normaliseEmail } from '../../../lib/grant';
import { str } from '../../../lib/format';

export const prerender = false;

const VALID_SCOPES = new Set<string>(SCOPES.map((s) => s.id));

function sanitiseScopes(input: unknown): PrivateScopeGrant[] {
  if (!Array.isArray(input)) return [];
  // `*` releases every slice the profile declares, now and later, so it stands
  // alone rather than alongside a snapshot of today's ids.
  if (input.includes(ALL_SCOPES)) return [ALL_SCOPES];
  return [...new Set(input.filter((s): s is PrivateScopeGrant => typeof s === 'string' && VALID_SCOPES.has(s)))];
}

function posInt(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/* -------------------------------------------------------------------------- */

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  // The stored hash is a credential verifier — never send it to the client.
  const tokens = (await listTokens()).map(({ hash, ...rest }) => rest);
  // The dashboard hides the verification option when mail is not configured,
  // rather than letting the owner issue a link nobody can open.
  return json({ ok: true, tokens, scopes: SCOPES, mailConfigured: mailConfigured() });
};

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('admin', clientId(request), LIMITS.admin);
  if (!limit.allowed) return fail(429, 'Slow down.');

  const body = await readJsonBody<Record<string, unknown>>(request, 16 * 1024);
  if (!body) return fail(400, 'Invalid request body.');

  const scopes = sanitiseScopes(body.scopes);
  if (scopes.length === 0) return fail(400, 'Select at least one scope to release.');

  const label = str(body.label, 120).trim();
  if (!label) return fail(400, 'A label is required so you can tell links apart.');

  const recipientEmail = normaliseEmail(str(body.recipientEmail, 200));
  const requireEmail = body.requireEmail === true;

  if (requireEmail) {
    if (!mailConfigured()) {
      return fail(400, 'Email verification needs GMAIL_USER and GMAIL_APP_PASSWORD to be set.');
    }
    if (!recipientEmail.includes('@') || recipientEmail.length < 5) {
      return fail(400, 'Enter the recipient address the link should be verified against.');
    }
  }

  const { token, record } = await createToken({
    label,
    organisation: str(body.organisation, 120).trim(),
    scopes,
    expiresInDays: posInt(body.expiresInDays),
    maxViews: posInt(body.maxViews),
    note: str(body.note, 500),
    recipientEmail,
    requireEmail,
  });

  const { hash, ...safe } = record;

  // `token` is returned exactly once — it is not recoverable afterwards.
  return json({ ok: true, token, record: safe });
};

export const PATCH: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ id?: unknown }>(request, 4 * 1024);
  const id = str(body?.id, 64);
  if (!id) return fail(400, 'Missing token id.');

  return (await revokeToken(id)) ? ok({ revoked: id }) : fail(404, 'Token not found.');
};

export const DELETE: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ id?: unknown }>(request, 4 * 1024);
  const id = str(body?.id, 64);
  if (!id) return fail(400, 'Missing token id.');

  return (await deleteToken(id)) ? ok({ deleted: id }) : fail(404, 'Token not found.');
};
