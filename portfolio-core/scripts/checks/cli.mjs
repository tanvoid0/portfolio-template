/**
 * Self-check for `scripts/lib/cli.mjs`, the part of `pnpm assess`, `pnpm ask` and
 * `pnpm api` that can be wrong without anyone noticing: reading a flag, turning
 * a reply into the slice that was asked for, putting an event stream back
 * together across reads, refusing a path outside the admin API, and deciding
 * which rows a constraint parks.
 *
 * No server. `call` is run against a `fetch` stub, and the list of stopping
 * constraints is held to the real `blockers` in `src/lib/jobs.ts`, so the copy
 * in `cli.mjs` cannot drift from it quietly.
 *
 *   node node_modules/@portfolio/core/scripts/checks/cli.mjs
 */

import '../use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('../ts-resolve.mjs', import.meta.url);

const { STOPPING, adminPath, blocked, call, clip, parse, pick, rank, sseEvents, whole, wireTurns } = await import(
  '../lib/cli.mjs'
);
const { STOPPING_KEYS, blockers } = await import(new URL('../../src/lib/jobs.ts', import.meta.url).href);

/* -- arguments -------------------------------------------------------------- */

const options = { unassessed: { type: 'boolean' }, limit: { type: 'string' } };
assert.deepEqual({ ...parse(['--unassessed', '--limit', '5', 'one', '-'], options, 'U').values }, { unassessed: true, limit: '5' });
assert.deepEqual(parse(['--unassessed', '--limit', '5', 'one', '-'], options, 'U').positionals, ['one', '-'], '- is a value, for stdin');
assert.throws(() => parse(['--nope'], options, 'pnpm x [--limit N]'), /Unknown option '--nope'\.\nUsage: pnpm x \[--limit N\]$/);
assert.throws(() => parse(['--limit'], options, 'U'), /argument missing\.\nUsage: U$/);

assert.equal(whole('5', 'limit'), 5);
assert.equal(whole('0', 'max', 0), 0, 'a floor of 0 lets --max 0 lift the cut');
for (const bad of ['0', '-2', '1.5', 'ten', '']) assert.throws(() => whole(bad, 'limit'), /--limit takes a whole number/, bad);

/* A scraped title can carry anything, and a terminal obeys it. */
assert.equal(clip('Staff\x1b[31m Engineer\x1b[0m\n\tLondon', 80), 'Staff [31m Engineer [0m London');
assert.equal(clip('x'.repeat(50), 10), `${'x'.repeat(9)}~`);
assert.equal(clip(undefined, 5), '');

/* -- the admin API is the only thing `pnpm api` will call ------------------- */

assert.equal(adminPath('/api/admin/jobs?view=rows'), '/api/admin/jobs?view=rows');
assert.equal(adminPath('/api/admin/jobs?id=a b'), '/api/admin/jobs?id=a%20b');
assert.equal(adminPath('C:/Program Files/Git/api/admin/private'), '/api/admin/private', 'Git Bash turns a bare /api/admin/x into a path under its install');
for (const bad of [
  'C:/Program Files/Git/api/other',
  'C:/Program Files/Git/api/admin/../secret',
  '',
  '/api/other',
  '/api/administrator',
  'api/admin/jobs',
  '//evil.test/api/admin/jobs',
  'https://evil.test/api/admin/jobs',
  '/api/admin/../secret',
  '/api/admin/%2e%2e/secret',
  '/api/admin\\..\\secret',
]) {
  assert.throws(() => adminPath(bad), /^Error: Only \/api\/admin\/ paths are allowed/, `refused: ${bad}`);
}

/* -- --fields --------------------------------------------------------------- */

const inbox = {
  ok: true,
  total: 2,
  jobs: [
    { id: 'a', title: 'A', description: 'long', fit: { score: 80, requirements: [{ requirement: 'x', level: 'green' }] } },
    { id: 'b', title: 'B', description: 'long' },
  ],
};
assert.deepEqual(pick({ a: 1, b: 2 }, ['a']), { a: 1 }, 'the top-level keys of an object');
assert.deepEqual(pick([{ a: 1, b: 2 }, { a: 3 }], ['a']), [{ a: 1 }, { a: 3 }], 'and of each element of an array');
assert.deepEqual(
  pick(inbox, ['id', 'title']),
  { jobs: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] },
  'an envelope gives the slice, not {}',
);
assert.deepEqual(
  pick(inbox, ['requirements']),
  { jobs: [{ fit: { requirements: [{ requirement: 'x', level: 'green' }] } }] },
  'a key further down comes with the path to it, and a row without it is dropped',
);
assert.deepEqual(pick({ blocked: [], tags: ['x'], n: 0 }, ['blocked', 'n']), { blocked: [], n: 0 }, 'a chosen key is kept whatever it holds');
assert.deepEqual(pick({ tags: ['x', 'y'], id: 1 }, ['id']), { id: 1 }, 'a value under a key nobody asked for is not carried');
assert.equal(pick({ a: 1 }, ['zzz']), undefined, 'nothing matched');
assert.equal(pick('text', ['a']), undefined);

/* -- the event stream, across reads ----------------------------------------- */

assert.deepEqual(sseEvents('data: {"t":"text","v":"Hel"}\n\ndata: {"t":"text","v":"lo"}\n\n'), {
  events: [{ t: 'text', v: 'Hel' }, { t: 'text', v: 'lo' }],
  rest: '',
});

const first = sseEvents('data: {"t":"text","v":"a"}\n\ndata: {"t":"te');
assert.deepEqual(first.events, [{ t: 'text', v: 'a' }]);
assert.equal(first.rest, 'data: {"t":"te', 'a frame that has not finished arriving is held back');
assert.deepEqual(sseEvents(`${first.rest}xt","v":"b"}\n\n`).events, [{ t: 'text', v: 'b' }], 'and is whole when the next read lands');

const split = sseEvents('data: {"t":"done"}\r');
assert.deepEqual(split.events, [], 'a CR at the end of a read is not a boundary');
assert.deepEqual(sseEvents(`${split.rest}\n\r\n`).events, [{ t: 'done' }], 'the LF that follows it completes the frame');

assert.deepEqual(
  sseEvents(': keep-alive\r\n\r\ndata: nope\r\n\r\ndata: {"t":"done","usage":{"rounds":1}}\r\n\r\n').events,
  [{ t: 'done', usage: { rounds: 1 } }],
  'a comment and a frame that is not JSON cost one event, not the turn',
);

/* -- which rows a constraint parks ------------------------------------------ */

assert.deepEqual(STOPPING, [...STOPPING_KEYS], 'cli.mjs has drifted from STOPPING_KEYS in src/lib/jobs.ts');

const constraints = {
  authorisation: { verdict: 'no' },
  location: { verdict: 'yes' },
  open: { verdict: 'no' },
  salary: { verdict: 'no' },
};
assert.deepEqual(blocked({ constraints }), blockers({ constraints }), 'the same answer as the route gives');
assert.deepEqual(blocked({ constraints }), ['authorisation', 'open'], 'salary is asked and stops nothing');
assert.deepEqual(blocked(undefined), []);

const row = (id, score, parked = []) => ({ id, score, blocked: parked });
const rows = [row('a', 92, ['authorisation']), row('b', 71), row('c', 80), row('d', 92, ['open'])];
assert.deepEqual(rank(rows).map((r) => r.id), ['c', 'b', 'a', 'd'], 'a reachable 71 beats an unreachable 92');
assert.equal(rows[0].id, 'a', 'ranking does not reorder what it was given');

/* -- a stored conversation, as the model is sent it ------------------------- */

assert.deepEqual(
  wireTurns([
    { role: 'user', text: 'q' },
    { role: 'activity', steps: [] },
    { role: 'model', text: 'a', usage: { rounds: 1 } },
    { role: 'model' },
    null,
  ]),
  [{ role: 'user', text: 'q' }, { role: 'model', text: 'a' }],
  'questions and answers, and not the dashboard\'s own activity rows',
);
assert.deepEqual(wireTurns(), []);

/* -- one request, against a stub -------------------------------------------- */

const seen = [];
const reply = (answer) => {
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), init });
    if (answer instanceof Error) throw answer;
    return answer;
  };
};
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const creds = { base: 'http://host.test:4333', headers: { Authorization: 'Bearer secret-token' } };

reply(json({ ok: true, jobs: [] }));
assert.deepEqual(await call(creds, '/api/admin/jobs?view=rows'), { status: 200, body: { ok: true, jobs: [] } });
assert.equal(seen.at(-1).url, 'http://host.test:4333/api/admin/jobs?view=rows');
assert.equal(seen.at(-1).init.method, 'GET');
assert.deepEqual(seen.at(-1).init.headers, creds.headers, 'the credential goes with the request');

reply(json({ ok: true }));
await call(creds, '/api/admin/jobs', { method: 'POST', body: '{"a":1}' });
assert.equal(seen.at(-1).init.method, 'POST');
assert.equal(seen.at(-1).init.body, '{"a":1}');

reply(json({ ok: false, error: 'Invalid CSRF token.' }, 403));
assert.deepEqual(await call(creds, '/x'), { status: 403, body: { ok: false, error: 'Invalid CSRF token.' } }, 'a refusal keeps its status');

reply(new Response('plain words', { headers: { 'content-type': 'text/plain' } }));
assert.deepEqual(await call(creds, '/x'), { status: 200, body: 'plain words' });

reply(new Response(null, { status: 204 }));
assert.deepEqual(await call(creds, '/x'), { status: 204, body: '' }, 'an empty answer is not a parse failure');

reply(new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/pdf' } }));
assert.deepEqual(await call(creds, '/x'), { status: 200, body: '(application/pdf, 3 bytes, not shown)' }, 'a binary reply is described, not dumped');

reply(new Response('data: {"t":"done"}\n\n', { headers: { 'content-type': 'text/event-stream' } }));
const streamed = await call(creds, '/x');
assert.ok(streamed.stream && !('body' in streamed), 'an event stream comes back unread');
assert.equal(await new Response(streamed.stream).text(), 'data: {"t":"done"}\n\n');

reply(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
const down = await call(creds, '/x');
assert.equal(down.status, 0, 'a server that is down is status 0, not a throw');
assert.match(down.body.error, /^Could not reach http:\/\/host\.test:4333\. Is the server running\? ECONNREFUSED$/);
assert.ok(!JSON.stringify(down).includes('secret-token'), 'the credential is never in what comes back');

console.log('cli: all checks passed');
