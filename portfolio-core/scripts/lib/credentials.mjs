/**
 * Where the command-line scripts find a credential and a server.
 *
 * `drive`, `pack:apply`, `apply:status`, `backfill:applications` and `recheck`
 * all need the same three answers: which server, which credential, and what to
 * say when there is none. They each used to carry their own copy of the code
 * that finds out. This is the one copy.
 *
 * ## Precedence, highest first
 *
 *   the real environment, then the site's `.env`, then `JOB/session.env`
 *
 * The first two are one source, because `process.loadEnvFile` never overrides a
 * variable that is already set. `JOB/session.env` is `KEY=value`, one per line,
 * for a shell that does not survive between calls; `JOB/` is gitignored.
 *
 *   PORTFOLIO_TOKEN      an agent token. Used first when there is one: it is the
 *                        narrower credential (scoped, revocable, logged under its
 *                        own label). A session is the whole dashboard.
 *   COOKIE and CSRF      a dashboard session, from `pnpm session`.
 *   PORTFOLIO_URL, BASE  the server, in that order, else http://localhost:4333.
 *
 * `session: true` is for the routes no agent token reaches, the command queue
 * being the one a script drives. The token is then ignored and a session is
 * required.
 */
import { existsSync, readFileSync } from 'node:fs';

const SESSION_FILE = 'JOB/session.env';

/** `KEY=value`, one per line. No file is the normal case, not a failure. */
function fromSessionFile() {
  try {
    return Object.fromEntries(
      readFileSync(SESSION_FILE, 'utf8')
        .split('\n')
        .filter((line) => line.includes('='))
        .map((line) => [line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1).trim()]),
    );
  } catch {
    return {};
  }
}

const NO_CREDENTIAL =
  'No credential. For an agent token, run `pnpm agent-token` (it writes PORTFOLIO_TOKEN into .env). ' +
  `For a session, run \`pnpm session\` and put COOKIE and CSRF in ${SESSION_FILE}. ` +
  'Both prompt for the dashboard password, so they need a terminal.';

const NO_SESSION =
  `No session. Run \`pnpm session\` and put COOKIE and CSRF in ${SESSION_FILE}, or export them. ` +
  'It prompts for the dashboard password, so it needs a terminal. An agent token will not do: this route takes none.';

/**
 * `{ base, headers }` for a request. With no credential it throws, and the
 * message says which command mints one.
 *
 * `base` overrides the environment, for a `--url` flag.
 */
export function loadCredentials({ session = false, base } = {}) {
  /* Without this the token sitting in `.env` is invisible to a script run by
     hand, and the run stops to ask for a password it never needed. */
  if (existsSync('.env')) process.loadEnvFile('.env');

  const creds = { ...fromSessionFile(), ...process.env };
  const { PORTFOLIO_TOKEN: token, COOKIE, CSRF } = creds;
  const headers = { 'Content-Type': 'application/json' };

  if (token && !session) headers.Authorization = `Bearer ${token}`;
  else if (COOKIE && CSRF) Object.assign(headers, { Cookie: COOKIE, 'X-CSRF-Token': CSRF });
  else throw new Error(session ? NO_SESSION : NO_CREDENTIAL);

  return { base: base || creds.PORTFOLIO_URL || creds.BASE || 'http://localhost:4333', headers };
}

/**
 * `api(path, init)`: `fetch` with those credentials, resolving to the parsed JSON
 * body.
 *
 * It does not throw. A server that is down, or an answer that is not JSON, comes
 * back as `{ ok: false, error }`, so one failed call costs one job and not the
 * batch: a dev server restarting mid-run, which publishing from the dashboard
 * does, used to take every job after it down too. `exitIfDown` is for the
 * scripts with nothing to carry on to: an unreachable server ends the run.
 *
 * A missing credential ends the run with the message above. This is for
 * scripts: a caller that cannot exit takes `loadCredentials` and catches.
 */
export function apiClient({ exitIfDown = false, ...options } = {}) {
  let creds;
  try {
    creds = loadCredentials(options);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  const { base, headers } = creds;

  return async function api(path, init = {}) {
    let res;
    try {
      res = await fetch(new URL(path, base), { headers, ...init });
    } catch (error) {
      const message = `Could not reach ${base}. Is the server running? ${String(error?.cause?.code ?? error?.message ?? error)}`;
      if (!exitIfDown) return { ok: false, error: message };
      console.error(message);
      process.exit(1);
    }
    const text = await res.text();
    try {
      return JSON.parse(text || '{}');
    } catch {
      return { ok: false, error: `${res.status} ${text.slice(0, 200)}` };
    }
  };
}

/**
 * The agent token the real environment, `.env` or `JOB/session.env` holds, or
 * undefined. `loadCredentials` falls back to a session and throws when there is
 * nothing; this answers "is there a token" and leaves the rest to the caller.
 */
export function envToken() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  return { ...fromSessionFile(), ...process.env }.PORTFOLIO_TOKEN || undefined;
}

/**
 * What the server says a credential is: `GET /api/admin/whoami`, which any live
 * credential may call and which asks for no scope. It takes what `loadCredentials`
 * returns, so `whoami(loadCredentials())` is the whole call.
 *
 * Resolves to the body when it works (`{ ok: true, kind, id, label, scopes,
 * standing, status, expiresAt, daysLeft }`) and to `{ ok: false, http, error }`
 * when it does not. `http` is the HTTP status: 401 for a token that is invalid,
 * expired or revoked (one answer for all three, on purpose), and 0 when the server
 * could not be reached. It is not called `status`, which the body uses for the
 * credential's own. Never throws.
 */
export async function whoami({ base, headers }) {
  try {
    const res = await fetch(new URL('/api/admin/whoami', base), { headers });
    const body = await res.json().catch(() => ({}));
    return res.ok ? body : { ok: false, http: res.status, error: body.error ?? '' };
  } catch (error) {
    return { ok: false, http: 0, error: `Could not reach ${base}. ${String(error?.cause?.code ?? error?.message ?? error)}` };
  }
}
