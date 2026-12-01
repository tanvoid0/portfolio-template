import type { APIRoute } from 'astro';
import { fail, ok, json, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { requireAdmin } from '../../../lib/auth';
import {
  AGENT_SCOPES,
  DEFAULT_TTL_DAYS,
  MAX_TTL_DAYS,
  STANDING_TTL_DAYS,
  amendAgentTokenScopes,
  appendAgentLog,
  createAgentToken,
  deleteAgentToken,
  listAgentTokens,
  readAgentLog,
  refreshAgentToken,
  revokeAgentToken,
  sanitiseScopes,
} from '../../../lib/agent-tokens';
import { str } from '../../../lib/format';

export const prerender = false;

/**
 * Minting, re-scoping and revoking agent tokens.
 *
 * ## Password only, and not by a rule written here
 *
 * This route is absent from `ROUTE_SCOPES` in `agent-tokens.ts`, so `scopeFor`
 * returns null for it and `requireAdmin` refuses every agent token that reaches
 * it — including one holding every scope there is. That is the fail-closed
 * default doing its job rather than a special case: a credential that could
 * mint credentials is not a limited credential, and the way to be sure of that
 * is for the widening path to be unreachable rather than merely unticked.
 *
 * The same is true of `/api/admin/tokens` (access links to the private record)
 * and `/api/admin/backup` (a full export, private record included). Neither is
 * in the table either. All three stay behind the password.
 */

/* -------------------------------------------------------------------------- */

/** The tokens, the scope vocabulary the dashboard renders, and the audit trail. */
export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  // The stored hash is a credential verifier. It never leaves the server, for
  // the same reason a password hash does not — see `tokens.ts` GET.
  const tokens = (await listAgentTokens()).map(({ hash, ...rest }) => ({ ...rest, standing: rest.standing === true }));

  return json({
    ok: true,
    tokens,
    scopes: AGENT_SCOPES,
    log: await readAgentLog(),
    defaultTtlDays: DEFAULT_TTL_DAYS,
    standingTtlDays: STANDING_TTL_DAYS,
    maxTtlDays: MAX_TTL_DAYS,
  });
};

/**
 * Issues one. The secret is in the response and nowhere else, ever again.
 *
 * `standing` is the owner's decision that this one stays: no 180 day ceiling and
 * a month's grace for Refresh. It can be set here and nowhere else, and this
 * route turns away every agent token, so an agent can never grant itself the
 * property. `replaceLabel` revokes the other live tokens with exactly this label
 * once the new one is stored, and `replaceId` revokes just that one, so a re-mint
 * replaces rather than piles up. All are opt-in: a body without them mints
 * exactly what it always did.
 */
export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('admin', clientId(request), LIMITS.admin);
  if (!limit.allowed) return fail(429, 'Slow down.');

  const body = await readJsonBody<Record<string, unknown>>(request, 16 * 1024);
  if (!body) return fail(400, 'Invalid request body.');

  const label = str(body.label, 120).trim();
  if (!label) return fail(400, 'A label is required, so you can tell tokens apart when revoking one.');

  const scopes = sanitiseScopes(body.scopes);
  if (scopes.length === 0) return fail(400, 'Select at least one scope. A token with none can do nothing.');

  const standing = body.standing === true;

  /* Clamped rather than rejected: the caller asked for a lifetime and the
     answer is "yes, but shorter". `createAgentToken` clamps again — this is
     here so the message can say what happened. */
  const fallback = standing ? STANDING_TTL_DAYS : DEFAULT_TTL_DAYS;
  const requested = Number.parseInt(String(body.expiresInDays ?? fallback), 10);
  const expiresInDays = Number.isFinite(requested) ? Math.min(Math.max(1, requested), MAX_TTL_DAYS) : fallback;

  const { token, record, replaced } = await createAgentToken({
    label,
    scopes,
    expiresInDays,
    note: str(body.note, 500),
    standing,
    replaceLabel: body.replaceLabel === true,
    replaceId: str(body.replaceId, 64) || undefined,
  });

  const { hash: _hash, ...safe } = record;
  void _hash;

  return json({
    ok: true,
    token,
    record: safe,
    clamped: expiresInDays !== requested && Number.isFinite(requested),
    replaced,
  });
};

/**
 * Revokes a token, or re-scopes one.
 *
 * Two acts behind one verb, which this file would rather not do — but they are
 * the same act at heart, "change what this credential is", and both are already
 * gated the same way. So `action` names which, explicitly, rather than the
 * route inferring it from whichever field happens to be present. It defaults to
 * `revoke`, because that is what every existing caller sends and a security
 * control should not change meaning under a client that has not been updated.
 *
 * Re-scoping widens or narrows a credential without reissuing it, which is a
 * real convenience and not a new power: the password could always revoke and
 * mint a replacement. What it saves is the re-paste into every `.env` holding
 * the old value. See `amendAgentTokenScopes` for why this cannot become an
 * escalation path.
 */
export const PATCH: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('admin', clientId(request), LIMITS.admin);
  if (!limit.allowed) return fail(429, 'Slow down.');

  const body = await readJsonBody<{ id?: unknown; action?: unknown; scopes?: unknown }>(request, 16 * 1024);
  const id = str(body?.id, 64);
  if (!id) return fail(400, 'Missing token id.');

  if (body?.action === 'refresh') {
    const result = await refreshAgentToken(id);
    if (!result.ok) {
      return result.reason === 'missing'
        ? fail(404, 'Token not found. An expired token is kept for a week, a standing one for a month, so mint a new one.')
        : fail(409, 'That token is revoked. Revoking is final, so mint a new one.');
    }
    await appendAgentLog({
      at: new Date().toISOString(),
      tokenId: id,
      label: result.record.label,
      method: 'PATCH',
      path: '/api/admin/agents',
      outcome: 'refreshed',
    });
    const { hash: _h, ...safe } = result.record;
    void _h;
    return ok({ record: safe });
  }

  const action = body?.action === 'scopes' ? 'scopes' : 'revoke';
  if (action === 'revoke') {
    return (await revokeAgentToken(id)) ? ok({ revoked: id }) : fail(404, 'Token not found.');
  }

  const scopes = sanitiseScopes(body?.scopes);
  if (scopes.length === 0) {
    return fail(400, 'Select at least one scope. To leave a token able to do nothing, revoke it instead.');
  }

  const result = await amendAgentTokenScopes(id, scopes);
  if (!result.ok) {
    if (result.reason === 'missing') return fail(404, 'Token not found.');
    return fail(
      409,
      result.reason === 'revoked'
        ? 'That token is revoked. Revoking is final, so mint a new one rather than re-scoping this.'
        : 'That token has expired. Scopes are not what is stopping it, so mint a new one.',
    );
  }

  /* The one thing this feature owes the audit trail. Every other entry records
     a request a token made; this records a change made TO a token, without
     which reading an old entry back gives today's scopes for last week's call. */
  await appendAgentLog({
    at: new Date().toISOString(),
    tokenId: id,
    label: result.record.label,
    method: 'PATCH',
    path: '/api/admin/agents',
    outcome: 'amended',
    from: result.from.map(String),
    to: scopes.map(String),
  });

  const { hash: _hash, ...safe } = result.record;
  void _hash;
  return ok({ record: safe, from: result.from });
};

/** Removes the record entirely. Revoke is usually what you want. */
export const DELETE: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ id?: unknown }>(request, 4 * 1024);
  const id = str(body?.id, 64);
  if (!id) return fail(400, 'Missing token id.');

  return (await deleteAgentToken(id)) ? ok({ deleted: id }) : fail(404, 'Token not found.');
};
