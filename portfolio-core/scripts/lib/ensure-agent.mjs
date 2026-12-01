/**
 * `pnpm agent-token`, as a decision instead of a mint.
 *
 * It used to issue a new token every time it ran: a week's lifetime, the
 * copy-editing scopes, and a label carrying the date. Each run left the last
 * token behind, and the new one was short of whatever the job hunt needed, so
 * the owner typed the password again every few days. Now it asks the token
 * already in `.env` what it is (`GET /api/admin/whoami`, which needs no password)
 * and only goes on to a sign-in when there is something to fix:
 *
 *   ok       live, holds every scope asked for, and will last: nothing to do
 *   widen    live and lasting, but short of a scope: add it in place, same secret
 *   remint   dead, absent, or about to lapse and not standing: issue a standing
 *            token in its place
 *
 * The decision is a pure function so every branch can be checked without a
 * server, a terminal or a password.
 */
import { register } from 'node:module';
import { envToken, whoami as askWhoami } from './credentials.mjs';

/** Days a token that does not renew itself may have left and still count as set up. */
const MIN_DAYS_LEFT = 30;

/**
 * `whoami` is the body `GET /api/admin/whoami` returned, or anything else (the
 * `{ ok: false }` a refused call resolves to, or null) when there was no token or
 * it was turned away.
 *
 * A token that will not last is replaced rather than widened, even when it is
 * also short of a scope: widening it would teach a token a scope it is about to
 * lose, and cost a second password prompt a few days later.
 */
export function decideEnsure({ whoami, wantScopes, minDaysLeft = MIN_DAYS_LEFT }) {
  if (!whoami || whoami.status !== 'active') return 'remint';
  if (!whoami.standing && whoami.daysLeft < minDaysLeft) return 'remint';
  const held = whoami.scopes ?? [];
  // The wildcard covers everything, as `grants` does on the server.
  return held.includes('*') || wantScopes.every((scope) => held.includes(scope)) ? 'ok' : 'widen';
}

/**
 * What a plain `pnpm agent-token` asks for: the `copy-edit` and `job-hunt`
 * presets together. Read from the table the dashboard's picker reads, so the two
 * cannot drift apart. The file is TypeScript, hence the loader the self-checks use.
 */
export async function defaultScopes() {
  // The loader runs on its own thread, which reads this at start-up: without it every run opens with Node's "stripTypeScriptTypes is experimental" notice.
  process.env.NODE_NO_WARNINGS = '1';
  register('../ts-resolve.mjs', import.meta.url);
  const { TOKEN_PRESETS } = await import('../../src/lib/token-presets.ts');
  return [...new Set(['copy-edit', 'job-hunt'].flatMap((id) => TOKEN_PRESETS.find((p) => p.id === id).scopes))];
}

/**
 * Asks the token in `.env` what it is and decides what to do about it, without
 * ever asking for a password. `me` is what the server said, or what was wrong:
 * `me.http === 0` is a server that could not be reached, which is a reason to
 * stop and not a reason to mint. `force` is a request to replace a token that
 * would otherwise be left alone.
 */
export async function ensureAgent({ base, wantScopes, force = false }) {
  const token = envToken();
  const me = token ? await askWhoami({ base, headers: { Authorization: `Bearer ${token}` } }) : null;
  const decision = decideEnsure({ whoami: me, wantScopes });
  return { decision: force && decision === 'ok' ? 'remint' : decision, me };
}
