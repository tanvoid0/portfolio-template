#!/usr/bin/env node
/**
 * Queues one browser command and waits for the extension to report back.
 *
 *   pnpm drive '{"action":"extract"}'
 *   pnpm drive '{"action":"navigate","target":"https://example.com"}' 60
 *   pnpm drive --url https://example.com '{"action":"read"}' 45
 *   echo '{"action":"navigate","target":"…?a=1&b=2"}' | pnpm drive - 60
 *
 * ## Why this exists
 *
 * `/api/admin/commands` is one of the two routes no agent token reaches at any
 * scope, so driving the extension end to end means a password session. Queue a
 * command, poll the queue until the browser reports it done or failed, print
 * the row. That loop used to be a shell incantation repeated by hand once per
 * step of an application; it is three lines of `fetch`, so it lives here.
 *
 * ## Credentials
 *
 * `COOKIE` and `CSRF` come from the environment first. `pnpm session` signs in
 * and prints the exact export line for PowerShell and for bash, and a person
 * who exports them once can run this many times with the cookie never touching
 * the disk. That is the path to prefer.
 *
 * An agent driving this through one-shot shell calls has no shell that survives
 * between them, so `JOB/session.env` is read as a fallback: `KEY=value`, one per
 * line, `COOKIE`, `CSRF` and optionally `BASE`. `JOB/` is gitignored. The file
 * is worth the dashboard password until the session expires, so delete it when
 * the run is over rather than leaving it to rot.
 *
 * The server is `--url`, else `PORTFOLIO_URL` from the site's `.env`, else
 * `BASE`, else http://localhost:4333. All of it is `lib/credentials.mjs`, shared
 * with the other scripts.
 *
 * ## What it prints
 *
 * The console lines are cut short on purpose: a Windows console re-encodes what
 * it prints, and neither a reference list nor a job advert survives that intact.
 * The whole row is written to `JOB/last.json` as UTF-8, and that is the copy to
 * read. Exit status is 0 only when the command came back `done`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { apiClient } from './lib/credentials.mjs';

const argv = process.argv.slice(2);
const at = argv.indexOf('--url');
/* Guarded rather than filtered on `i !== at`: with no `--url` present `at` is
   -1, and `i !== at + 1` would then quietly eat the first real argument. */
const rest = at >= 0 ? argv.filter((_, i) => i !== at && i !== at + 1) : argv;
const [payload, seconds] = rest;

/* A session, not a token: the command queue takes no agent token. */
const api = apiClient({ session: true, exitIfDown: true, base: at >= 0 ? argv[at + 1] : undefined });

if (!payload) {
  console.error(`Usage: pnpm drive [--url BASE] '{"action":"extract"}' [seconds]`);
  console.error(`       pnpm drive - [seconds]   reads the command JSON from stdin`);
  process.exit(1);
}

/**
 * `-` reads the command from stdin, because a URL with a query string cannot
 * be passed as an argument on Windows.
 *
 * `pnpm` runs its scripts through `cmd.exe`, and `cmd` treats an unquoted `&`
 * as a command separator whatever the calling shell quoted. So
 * `pnpm drive '{"action":"navigate","target":"…?keywords=nurse&location=Leeds"}'`
 * arrives here truncated at the `&`, and the half that is left is not JSON:
 *
 *   That first argument is not JSON. Unterminated string at position 93
 *   'location' is not recognized as an internal or external command
 *
 * Which reads like a broken script rather than a mangled argument. A job
 * advert's URL almost always carries a query string, so this is not an edge
 * case, it is most of the URLs this tool exists to visit.
 *
 * ponytail: stdin rather than a `--file` flag. A pipe needs no temporary file
 * to write, name, or clean up, and it composes with the heredoc the callers
 * are already using for longer bodies.
 */
const source =
  payload === '-'
    ? await new Promise((resolve, reject) => {
        let text = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (chunk) => (text += chunk));
        process.stdin.on('end', () => resolve(text.trim()));
        process.stdin.on('error', reject);
      })
    : payload;

let body;
try {
  body = JSON.parse(source);
} catch (error) {
  console.error(
    payload === '-'
      ? `Nothing valid arrived on stdin. ${error.message}`
      : `That first argument is not JSON. ${error.message}`,
  );
  process.exit(1);
}

const wait = Number(seconds) > 0 ? Number(seconds) : 30;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Both queueing and listing are PUT: the extension owns GET and POST on this
   route, so the dashboard side of it is a verb the browser will never take. */
const put = (path, init = {}) => api(path, { method: 'PUT', ...init });

const queued = await put('/api/admin/commands', { body: JSON.stringify(body) });
const id = queued.command?.id;

let row = id
  ? null
  : { status: 'refused', error: queued.error || JSON.stringify(queued).slice(0, 200) };

/* `done` and `failed` are the only terminal states the model can hold, and the
   reaper is what turns an abandoned lease into `failed`. Waiting on anything
   else would wait forever. */
for (let i = 0; i < wait && !row; i += 1) {
  await sleep(1000);
  const listed = await put('/api/admin/commands?list=1');
  const found = (listed.commands || []).find((c) => c.id === id);
  if (found && (found.status === 'done' || found.status === 'failed')) row = found;
}

row ||= { status: 'pending', error: `never picked up in ${wait}s` };

console.log('status:', row.status);
console.log('error :', (row.error || '(none)').slice(0, 300));
if (row.result) console.log('result:', JSON.stringify(row.result).slice(0, 700));

const out = 'JOB/last.json';
mkdirSync(dirname(out), { recursive: true });

/* A screenshot comes back as a data URL, and a data URL is the one result that
   is useless in the place every other result is read from. Nobody reads a
   megabyte of base64, and pasting it back out through a shell to decode it was
   a node one-liner retyped once per step of an application. So the bytes are
   written beside it as a file and the field is replaced by that path:
   `last.json` stays something a person can open, and the picture goes somewhere
   a viewer can. */
if (typeof row.result?.image === 'string' && row.result.image.startsWith('data:')) {
  const [meta, base64] = row.result.image.split(',');
  const shot = `JOB/last.${meta.includes('image/png') ? 'png' : 'jpg'}`;
  writeFileSync(shot, Buffer.from(base64 ?? '', 'base64'));
  row.result.image = shot;
  console.log('image :', shot);
}

writeFileSync(out, JSON.stringify(row, null, 1), 'utf8');
console.log('full  :', out);

/* `process.exitCode` rather than `process.exit()`: the pooled socket this
   script just used is still open, and exiting out from under it trips a libuv
   assertion on Windows that reports as exit 127, which reads as a failed
   command when the command in fact succeeded. */
process.exitCode = row.status === 'done' ? 0 : 1;
