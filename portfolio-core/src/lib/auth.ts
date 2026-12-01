import { getSecret } from 'astro:env/server';
import { randomToken, signSession, verifySession, timingSafeEqual, type SessionPayload } from './crypto';
import { readCookie } from './http';

export const SESSION_COOKIE = '__Host-pf_session';
const SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours

/**
 * Both values are declared optional in the env schema so that a missing one is
 * a "dashboard not configured yet" state rather than a build failure. They are
 * required at the point of use, which is here.
 *
 * Read through `getSecret` rather than the generated bindings so the value is
 * fetched per call: the self-checks install a signing key after the module
 * graph has already loaded.
 */
function requiredEnv(name: string): string {
  const value = getSecret(name);
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function sessionSecret(): string {
  const value = requiredEnv('SESSION_SECRET');
  /* The same key signs access-link cookies, so every recipient holds a sample to
     guess it against. A short one is refused, as the machine keys are. */
  if (value.length < 32) throw new Error('SESSION_SECRET needs 32 characters or more. `pnpm gen-secret` makes one.');
  return value;
}

export function adminPasswordHash(): string {
  return requiredEnv('ADMIN_PASSWORD_HASH');
}

export function isConfigured(): boolean {
  try {
    sessionSecret();
    adminPasswordHash();
    return true;
  } catch {
    return false;
  }
}

export async function createSession(): Promise<{ cookie: string; csrf: string }> {
  const now = Math.floor(Date.now() / 1000);
  const csrf = randomToken(24);
  const payload: SessionPayload = { sub: 'admin', iat: now, exp: now + SESSION_TTL_SECONDS, csrf };
  const token = await signSession(payload, sessionSecret());

  // __Host- prefix requires Secure, Path=/ and no Domain — the browser then
  // guarantees the cookie can only have been set by this exact origin.
  const cookie = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Strict',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ].join('; ');

  return { cookie, csrf };
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

export async function getSession(request: Request): Promise<SessionPayload | null> {
  const raw = readCookie(request, SESSION_COOKIE);
  if (!raw) return null;
  try {
    const payload = await verifySession(raw, sessionSecret());
    // A valid signature is not enough: the recipient grant cookie is signed
    // with this same key, and its holder can read it out of their own browser.
    // Without this check that cookie, pasted in under this name, would satisfy
    // `requireAdmin` for every admin GET route.
    return payload?.sub === 'admin' ? payload : null;
  } catch {
    return null;
  }
}

/** Reads `Authorization: Bearer <secret>`, or an empty string. */
export function bearerToken(request: Request): string {
  const header = request.headers.get('authorization') || '';
  return /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, '').trim() : '';
}

/**
 * What `requireAdmin` resolved the caller to.
 *
 * `kind` is what a route would branch on if it ever needed to — nothing does
 * today, and nothing should have to: the whole point of enforcing scope inside
 * the guard is that a route stays ignorant of who is calling it.
 */
export type AdminCaller =
  | { kind: 'password'; session: SessionPayload }
  | { kind: 'agent'; session: SessionPayload; tokenId: string; label: string; scopes: string[] };

/**
 * Guard for every admin route. Two credentials reach it, and they are checked
 * in completely different ways.
 *
 * **Password session** (a person on the dashboard). Signed `__Host-` cookie,
 * plus a matching CSRF token on any state-changing verb — the double-submit
 * pattern. Full access; no scope check applies.
 *
 * **Agent token** (a program). `Authorization: Bearer pfa_…`, scoped, expiring
 * and revocable. No CSRF token is demanded and none should be: CSRF defences
 * exist to stop a third-party page riding an AMBIENT credential the browser
 * attaches by itself. A bearer header is not ambient — a cross-origin page
 * cannot set one without a preflight this app never answers, and would need the
 * secret anyway. Same reasoning `api/admin/ingest.ts` and `api/cron/backup.ts`
 * already run on.
 *
 * Scope enforcement lives HERE rather than in the routes, and that is the
 * load-bearing decision. Fifteen routes each remembering to check a scope is
 * fifteen chances to forget, and the one that forgets is the hole. One table
 * (`ROUTE_SCOPES` in `agent-tokens.ts`), consulted at the single point every
 * admin route already passes through, cannot be forgotten — and a route missing
 * from that table is refused rather than waved through.
 */
export async function requireAdmin(request: Request): Promise<AdminCaller | { error: Response }> {
  const { fail } = await import('./http');
  const method = request.method.toUpperCase();
  const bearer = bearerToken(request);

  /* ---------------------------------------------------------------------- */
  /* agent token                                                             */
  /* ---------------------------------------------------------------------- */

  if (bearer) {
    const { verifyAgentToken, touchAgentToken, appendAgentLog, scopeFor, grants } = await import('./agent-tokens');
    const { rateLimit, LIMITS } = await import('./rate-limit');

    const url = new URL(request.url);
    const path = url.pathname;

    const auth = await verifyAgentToken(bearer);
    if (auth.status !== 'ok') {
      /* Only a real token is logged. The log is short, and anyone can send
         nonsense often enough to push every true entry out of it. */
      if (auth.token) {
        await appendAgentLog({
          at: new Date().toISOString(),
          tokenId: auth.token.id,
          label: auth.token.label,
          method,
          path,
          outcome: auth.status,
        });
      }
      /* One message for all three states. "Revoked" and "expired" tell a
         holder something true; they also tell someone probing which of their
         guesses landed on a real record, and the owner can see the difference
         in the log where it belongs. Every refusal in this guard says what to
         do next, so a failing script does not send anyone to the source. */
      return {
        error: fail(
          401,
          'Invalid, expired or revoked agent token. Run `pnpm agent-token` for a new one, or issue one at Dashboard, Agent tokens.',
        ),
      };
    }

    const token = auth.token;

    /* Keyed on the token, not the address: the token is the subject being
       limited, and an agent that moves between addresses is still one agent. */
    const limit = await rateLimit('agent', `agent:${token.id}`, LIMITS.agent);
    if (!limit.allowed) {
      return { error: fail(429, `Too many requests. Try again in ${limit.retryAfter} seconds.`) };
    }

    const required = scopeFor(method, path, url.searchParams);
    /* `grants` rather than `includes` so the wildcard grant satisfies scopes
       that did not exist when the token was minted. It cannot reach past this
       line: `required === null` is decided first, and that is what keeps the
       escalation boundary closed to a `*` token as much as to a bare one. */
    const missing = (required ?? []).filter((s) => !grants(token.scopes, s));

    if (required === null || missing.length) {
      await appendAgentLog({
        at: new Date().toISOString(),
        tokenId: token.id,
        label: token.label,
        method,
        path,
        outcome: 'denied',
        missing: required === null ? '(route not available to agent tokens)' : missing.join(', '),
      });
      if (required === null) {
        return {
          error: fail(
            403,
            'This route is not reachable with an agent token, at any scope. It needs a dashboard login: sign in at /dashboard, or run `pnpm session` for a cookie.',
          ),
        };
      }
      /* Every scope the call lacks, not the first one found: a caller told about
         one, granted it, and refused on the next is being walked through the fix
         one round trip at a time. The command names the whole list because
         `--scopes` replaces what a new token would hold by default. */
      const list = missing.map((s) => `"${s}"`).join(', ');
      return {
        error: fail(
          403,
          `This token is missing the scope${missing.length > 1 ? 's' : ''} ${list}. Edit its scopes at Dashboard, Agent tokens (the same secret keeps working), or run \`pnpm agent-token --scopes ${[...token.scopes, ...missing].join(',')}\` to widen it in place.`,
          { missing },
        ),
      };
    }

    await touchAgentToken(token);
    await appendAgentLog({
      at: new Date().toISOString(),
      tokenId: token.id,
      label: token.label,
      method,
      path,
      outcome: 'allowed',
    });

    /* A synthetic session so the shape a route sees is the same either way.
       `csrf` is empty and unusable on purpose — nothing reads it on this path,
       and a real-looking value would invite something to start. */
    return {
      kind: 'agent',
      session: { sub: 'admin', iat: 0, exp: 0, csrf: '' },
      tokenId: token.id,
      label: token.label,
      scopes: token.scopes,
    };
  }

  /* ---------------------------------------------------------------------- */
  /* password session                                                        */
  /* ---------------------------------------------------------------------- */

  const session = await getSession(request);
  if (!session) {
    /* A program with no credential at all is the common case here (a token
       variable that did not survive into a one-shot shell), so name the token
       route too, but only where a token is accepted: the command queue and the
       assistant refuse every one, and advising it there sends the caller to a
       door that is shut. */
    const { scopeFor } = await import('./agent-tokens');
    const { pathname, searchParams } = new URL(request.url);
    const hint = scopeFor(method, pathname, searchParams) ? ' A program can send an agent token instead: `pnpm agent-token`.' : '';
    return { error: fail(401, `Not authenticated. Sign in at /dashboard, or run \`pnpm session\` for a cookie.${hint}`) };
  }

  if (method !== 'GET' && method !== 'HEAD') {
    const supplied = request.headers.get('x-csrf-token') || '';
    if (!supplied || !timingSafeEqual(supplied, session.csrf)) {
      return {
        error: fail(
          403,
          "Invalid CSRF token. Send the session's csrf value as X-CSRF-Token (`pnpm session` prints it), or reload the dashboard.",
        ),
      };
    }
  }
  return { kind: 'password', session };
}
