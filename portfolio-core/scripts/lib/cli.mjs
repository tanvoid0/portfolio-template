/**
 * What `assess`, `ask` and `api` do to their arguments and to what the server
 * sends back, kept apart from the commands so `checks/cli.mjs` can run it with
 * no server.
 *
 * Nothing here prints or exits. `call` is the one place with a network in it,
 * and the one place a status code survives: `apiClient` in `credentials.mjs`
 * resolves to the parsed body alone, and these commands have to tell a 403
 * (stop, here is the fix) from a 400 (this row, carry on).
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

/** `util.parseArgs`, with the usage line in the error instead of a stack trace and a paragraph of advice. */
export function parse(argv, options, usage) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true });
  } catch (error) {
    throw new Error(`${error.message.split('. ')[0]}.\nUsage: ${usage}`);
  }
}

/** A flag that takes a count. `parseArgs` only knows strings. */
export function whole(value, name, min = 1) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new Error(`--${name} takes a whole number from ${min} up, not "${value}".`);
  return n;
}

/**
 * One line of at most `n` characters. A scraped title can carry any control
 * character, and a terminal, or whoever reads the output, acts on them.
 */
export function clip(text, n) {
  const line = String(text ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return line.length > n ? `${line.slice(0, n - 1)}~` : line;
}

/** `-` reads the value from stdin: pnpm on Windows hands arguments to cmd.exe, which cuts one short at an unquoted `&`. */
export const orStdin = (value) => (value === '-' ? readFileSync(0, 'utf8').trim() : value);

const ADMIN = '/api/admin/';

/**
 * The route a path names, or a refusal. Judged on the parsed URL as well as the
 * string: `/api/admin/../x` starts the way an admin path does and is not one.
 *
 * Git Bash rewrites a bare argument that starts with `/` into a path under its
 * own install, so `/api/admin/private` arrives as
 * `C:/Program Files/Git/api/admin/private`. What sits before `api/admin/` in
 * that is not part of the route, and is dropped.
 */
export function adminPath(path) {
  const route = path.replace(/^[A-Za-z]:.*?(?=[\\/]api[\\/]admin[\\/])/, '');
  const url = route.startsWith(ADMIN) ? new URL(route, 'http://admin.invalid') : null;
  if (!url || url.origin !== 'http://admin.invalid' || !url.pathname.startsWith(ADMIN)) {
    throw new Error(`Only ${ADMIN} paths are allowed, not "${clip(path, 60)}".`);
  }
  return url.pathname + url.search;
}

/**
 * The keys in `fields`, wherever they sit: at the top of an object, in each
 * element of an array, or further down inside either, with everything under a
 * chosen key kept. The rest is dropped, and so is a branch left with nothing,
 * which is what makes `--fields id,score` on `{ok, jobs: [...]}` the slice and
 * not `{}`. `undefined` means nothing matched.
 */
export function pick(value, fields) {
  if (Array.isArray(value)) {
    const kept = value.map((item) => pick(item, fields)).filter((item) => item !== undefined);
    return kept.length ? kept : undefined;
  }
  if (!value || typeof value !== 'object') return undefined;

  const out = {};
  for (const [key, child] of Object.entries(value)) {
    const kept = fields.includes(key) ? child : pick(child, fields);
    if (kept !== undefined) out[key] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The events in an SSE buffer, parsed, and the tail whose frame has not
 * finished arriving: the caller keeps it and puts the next chunk after it.
 *
 * The framing of `sseFrames` in `src/lib/chat.ts`, which is TypeScript and
 * would drag the whole assistant in to be read. A frame that is not JSON is
 * dropped: one lost event is not a failed turn.
 */
export function sseEvents(buffer) {
  const frames = buffer.replace(/\r/g, '').split('\n\n');
  const rest = frames.pop();
  const events = [];

  for (const frame of frames) {
    try {
      events.push(JSON.parse(frame.split('\n').find((line) => line.startsWith('data:')).slice(5)));
    } catch {
      /* a comment frame, or one that is not JSON */
    }
  }
  return { events, rest };
}

/**
 * The constraints that stop an application. The same three as `STOPPING_KEYS`
 * in `src/lib/jobs.ts`, which `checks/cli.mjs` holds this list to: salary is
 * asked and shown and stops nothing.
 */
export const STOPPING = ['authorisation', 'location', 'open'];
export const blocked = (fit) => STOPPING.filter((key) => fit?.constraints?.[key]?.verdict === 'no');

/** Rows that can be taken first, then by score: a 71 that is reachable outranks a 92 that is not. */
export const rank = (rows) =>
  [...rows].sort((a, b) => Boolean(a.blocked.length) - Boolean(b.blocked.length) || b.score - a.score);

/**
 * What the model is sent of a stored conversation: the questions and the
 * answers. The dashboard keeps its activity rows in the same list, and what
 * the assistant did is that screen's business.
 */
export const wireTurns = (turns = []) =>
  turns
    .filter((turn) => (turn?.role === 'user' || turn?.role === 'model') && typeof turn.text === 'string')
    .map(({ role, text }) => ({ role, text }));

/**
 * One authenticated request, as `{ status, body }`.
 *
 * The body is parsed when it is JSON. A reply that is neither JSON nor text is
 * described rather than decoded, and an event stream comes back as
 * `{ status, stream }` unread, for the caller that asked for one. It does not
 * throw: a server that is down is status 0 and a sentence saying so, so a
 * caller can end its run instead of wrapping every call.
 */
export async function call({ base, headers }, path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(new URL(path, base), { method, headers, body });
  } catch (error) {
    const why = error?.cause?.code ?? error?.message;
    return { status: 0, body: { error: `Could not reach ${base}. Is the server running? ${why}` } };
  }

  const type = res.headers.get('content-type') || '';
  if (type.includes('event-stream')) return { status: res.status, stream: res.body };
  if (type && !/json|text/.test(type)) {
    return { status: res.status, body: `(${type}, ${(await res.arrayBuffer()).byteLength} bytes, not shown)` };
  }

  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: text };
  }
}
