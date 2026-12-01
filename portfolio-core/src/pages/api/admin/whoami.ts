import type { APIRoute } from 'astro';
import { fail, ok } from '../../../lib/http';
import { bearerToken, requireAdmin } from '../../../lib/auth';
import { ALL_SCOPES, verifyAgentToken } from '../../../lib/agent-tokens';

export const prerender = false;

const daysUntil = (at: number): number => Math.max(0, Math.round((at - Date.now()) / 86_400_000));

/**
 * What the credential on this request is: its kind, its scopes, whether it
 * renews, and when it ends.
 *
 * Open to any live credential, session or agent token, and it asks for no scope:
 * `ROUTE_SCOPES` lists it with an empty list. A script that wants to know what
 * it may do should ask this rather than provoke a 403 on a real route, and
 * `pnpm agent-token` asks it before it asks anybody for a password.
 *
 * It describes the caller and only the caller. A token that is revoked, expired
 * or unknown never reaches this line: `requireAdmin` has already given it the
 * one 401 every route gives, so this cannot be used to ask whether some other
 * secret is real. The hash and the secret are not in the answer, and the body is
 * built field by field so one added to the record later is not disclosed by
 * accident. `status` is therefore always `active`: the field is here so a client
 * reads a status rather than inferring one from a 200.
 */
export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  if (guard.kind === 'password') {
    const expires = guard.session.exp * 1000;
    return ok({
      kind: 'session',
      scopes: [ALL_SCOPES],
      standing: false,
      status: 'active',
      expiresAt: new Date(expires).toISOString(),
      daysLeft: daysUntil(expires),
    });
  }

  /* The guard has just slid this token's expiry out, so read the record again
     for the date it holds now. A token revoked in the instant between the two
     reads is turned away like any other. */
  const auth = await verifyAgentToken(bearerToken(request));
  if (auth.status !== 'ok') return fail(401, 'Invalid, expired or revoked agent token.');
  const { id, label, scopes, standing, expiresAt } = auth.token;

  return ok({
    kind: 'agent',
    // The key the dashboard's edit route uses, so an agent that must ask for more can name which token.
    id,
    label,
    scopes,
    standing: standing === true,
    status: 'active',
    expiresAt,
    daysLeft: daysUntil(new Date(expiresAt).getTime()),
  });
};
