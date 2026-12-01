#!/usr/bin/env node
/**
 * An authenticated call to the admin API, with the answer cut down to size.
 *
 *   pnpm api GET "/api/admin/jobs?view=rows"
 *   pnpm api GET /api/admin/applications --fields id,company,status
 *   pnpm api GET "/api/admin/jobs?id=greenhouse-1000001" --fields requirements,constraints
 *   pnpm api PUT /api/admin/applications --data '{"application": {...}}'
 *   pnpm api GET /api/admin/chats --session
 *
 * ## Why this exists
 *
 * A hand-rolled `curl` against this API sends a cookie and a CSRF header it had
 * to be told about, prints the whole record, and does it again for the next
 * call. This finds the credential like every other script here, sends the CSRF
 * header the session needs, and prints the body on one line.
 *
 * ## What it prints
 *
 * `--fields a,b` keeps those keys wherever they sit (the top of an object, each
 * element of an array, or inside either) and what is under them, and drops the
 * rest, so `--fields id,score` on `{ok, jobs: [...]}` is the slice and not `{}`.
 * It is applied only to an answer that succeeded: a refusal is shown whole.
 * `--pretty` indents it.
 *
 * The answer is cut at 30000 characters, about eight thousand tokens, because
 * the failure this exists for is the whole inbox (a megabyte) pulled to read
 * one field. `--max 0` lifts the cut, `--max N` moves it. A reply that is
 * neither JSON nor text is described, not dumped.
 *
 * ## Credentials
 *
 * `lib/credentials.mjs`: the token when there is one, else the session. A few
 * routes take no token at any scope (the assistant, the command queue, pairing,
 * backup) and answer 403; `--session` sends `COOKIE` and `CSRF` even when a
 * token is set. The credential is never printed. Only `/api/admin/` paths are
 * sent, and one that resolves outside it is refused.
 *
 * Two Windows traps. Git Bash rewrites a bare `/api/admin/x` argument (one with
 * no query string) into a path under its own install, which `adminPath` undoes.
 * And pnpm hands the line to cmd.exe, which cuts an argument at an unquoted `&`:
 * a path with two query parameters goes through
 * `node node_modules/@portfolio/core/scripts/api.mjs ...`, and a body with an
 * `&` in it through `--data -`, which reads it from stdin.
 *
 * Exit status is 1 for any answer that is not 2xx.
 */
import { loadCredentials } from './lib/credentials.mjs';
import { adminPath, call, orStdin, parse, pick, whole } from './lib/cli.mjs';

const USAGE =
  "pnpm api <GET|POST|PUT|PATCH|DELETE> </api/admin/...> [--data '<json>'] [--fields a,b] [--pretty] [--max N] [--session]";

try {
  const {
    values: flags,
    positionals: [method = '', path = ''],
  } = parse(
    process.argv.slice(2),
    {
      data: { type: 'string' },
      fields: { type: 'string' },
      pretty: { type: 'boolean' },
      max: { type: 'string' },
      session: { type: 'boolean' },
    },
    USAGE,
  );
  const verb = method.toUpperCase();
  if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(verb) || !path) throw new Error(`Usage: ${USAGE}`);

  const data = flags.data === undefined ? undefined : orStdin(flags.data);
  if (data !== undefined) {
    if (verb === 'GET') throw new Error('GET takes no body.');
    try {
      JSON.parse(data);
    } catch (error) {
      throw new Error(`--data is not JSON. ${error.message}`);
    }
  }
  const max = flags.max === undefined ? 30_000 : whole(flags.max, 'max', 0);
  const fields = flags.fields?.split(',').map((name) => name.trim()).filter(Boolean);

  const creds = loadCredentials({ session: flags.session });
  const { status, body } = await call(creds, adminPath(path), { method: verb, body: data });

  const ok = status >= 200 && status < 300;
  const shown = ok && fields?.length && body && typeof body === 'object' ? (pick(body, fields) ?? {}) : body;

  let out = typeof shown === 'string' ? shown : JSON.stringify(shown, null, flags.pretty ? 2 : 0);
  if (max && out.length > max) {
    out = `${out.slice(0, max)}\n[cut at ${max} of ${out.length} characters. Narrow it with --fields or a ?view= or ?id= query, or lift the cut with --max 0]`;
  }

  if (ok) console.log(out);
  else console.error(status ? `HTTP ${status} ${out}` : out);

  /* `exitCode`, not `process.exit()`: the socket just used is still open, and
     exiting out from under it trips a libuv assertion on Windows. */
  process.exitCode = ok ? 0 : 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
