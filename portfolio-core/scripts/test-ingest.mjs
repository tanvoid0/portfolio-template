/**
 * Self-check for the capture ingest route.
 *
 * Two things are worth pinning down here, and they are not the same thing:
 *
 *  - The BOUNCER. `/api/admin/ingest` is the only write endpoint in the app
 *    reachable without a session cookie, so the bearer-key check is the entire
 *    door. A regression that let an empty key, a missing header, or a
 *    short-and-guessable configured key through would be silent — every
 *    legitimate caller keeps working, and nothing else in this repo would
 *    notice.
 *  - The VALIDATOR. Captures arrive from a DOM scrape of a third-party site, so
 *    the envelope check is the only thing standing between "whatever LinkedIn's
 *    markup produced today" and a stored document.
 *
 * Both halves are pure and run without a database:
 *
 *   node scripts/test-ingest.mjs
 *   DATABASE_URI_FOR_CHECK=<uri> node scripts/test-ingest.mjs   # + storage round trip
 *
 * As in test-store.mjs, the Mongo half is opt-in under its own variable and
 * writes to a scratch database it drops afterwards. `DATABASE_URI` alone must
 * not enable it.
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

if (existsSync('.env')) process.loadEnvFile('.env');

/**
 * Set BEFORE the first import: `astro-env-shim.mjs` reads `process.env` once,
 * when it is first loaded, exactly as Astro's generated module does.
 */
const KEY = 'k'.repeat(40);
process.env.INGEST_API_KEY = KEY;

const mongoUri = process.env.DATABASE_URI_FOR_CHECK;
if (mongoUri) {
  process.env.DATABASE_URI = mongoUri;
  process.env.MONGODB_DB = `portfolio-selfcheck-${process.pid}`;
} else {
  delete process.env.DATABASE_URI;
  delete process.env.MONGODB_URI;
}

const url = (p) => new URL(p, import.meta.url).href;

const { validateCapture, POST, GET, DELETE } = await import(url('../src/pages/api/admin/ingest.ts'));
const { importSchema } = await import(url('../src/models/imports.ts'));

/* --- the envelope validator ---------------------------------------------- */
{
  const good = validateCapture({ source: 'LinkedIn', url: 'https://www.linkedin.com/in/x', data: { name: 'A' } });
  assert.ok(good.capture, 'a well-formed capture is accepted');
  assert.equal(good.capture.source, 'linkedin', 'source is lowercased');
  assert.deepEqual(good.capture.data, { name: 'A' }, 'the payload survives untouched');

  // A capture with no URL is legitimate — not every source has one.
  assert.ok(validateCapture({ source: 'paste', data: { text: 'x' } }).capture, 'url is optional');
  assert.equal(validateCapture({ source: 'paste', data: { text: 'x' } }).capture.url, '', 'a missing url reads as empty');

  const refused = [
    [null, 'a null body'],
    [{ data: { a: 1 } }, 'a missing source'],
    [{ source: '', data: { a: 1 } }, 'an empty source'],
    [{ source: 'has space', data: { a: 1 } }, 'a source with a space'],
    [{ source: '-leading', data: { a: 1 } }, 'a source starting with a hyphen'],
    [{ source: 'x'.repeat(33), data: { a: 1 } }, 'an over-long source'],
    [{ source: 'linkedin' }, 'a missing payload'],
    [{ source: 'linkedin', data: null }, 'a null payload'],
    [{ source: 'linkedin', data: [1, 2] }, 'a list payload'],
    [{ source: 'linkedin', data: 'text' }, 'a string payload'],
    [{ source: 'linkedin', data: {} }, 'an empty payload'],
    // The one that actually bites: a stored `javascript:` URL becomes a link in
    // the dashboard later.
    [{ source: 'linkedin', url: 'javascript:alert(1)', data: { a: 1 } }, 'a javascript: url'],
    [{ source: 'linkedin', url: 'data:text/html,x', data: { a: 1 } }, 'a data: url'],
    [{ source: 'linkedin', url: 'file:///etc/passwd', data: { a: 1 } }, 'a file: url'],
    [{ source: 'linkedin', url: 'not a url', data: { a: 1 } }, 'an unparseable url'],
    [{ source: 'linkedin', url: `https://x.com/${'a'.repeat(2100)}`, data: { a: 1 } }, 'an over-long url'],
  ];

  for (const [body, label] of refused) {
    const result = validateCapture(body);
    assert.ok(result.error, `${label} is refused`);
    assert.ok(!result.capture, `${label} yields no capture`);
  }
}

/* --- the bearer-key gate -------------------------------------------------- */

const post = (headers, body) =>
  POST({
    request: new Request('https://example.test/api/admin/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body ?? { source: 'linkedin', data: { name: 'A' } }),
    }),
  });

{
  // Every one of these must be refused BEFORE the route reaches storage, which
  // is also why this half needs no database.
  const rejections = [
    [{}, 401, 'no Authorization header'],
    [{ Authorization: '' }, 401, 'an empty Authorization header'],
    [{ Authorization: 'Bearer ' }, 401, 'a Bearer prefix with no key'],
    [{ Authorization: 'Bearer wrong-key' }, 401, 'the wrong key'],
    [{ Authorization: `Bearer ${KEY.slice(0, -1)}` }, 401, 'a key missing its last character'],
    [{ Authorization: `Bearer ${KEY}x` }, 401, 'a key with something appended'],
    // The header is parsed by stripping a `Bearer ` prefix, so a raw key with
    // no scheme reaches the comparison. That is fine, but assert it rather than
    // leave it to chance.
    [{ Authorization: KEY.slice(0, 10) }, 401, 'a truncated key with no scheme'],
  ];

  for (const [headers, status, label] of rejections) {
    const res = await post(headers);
    assert.equal(res.status, status, `${label} is refused with ${status}`);
  }
}

/* --- a weak or absent configured key closes the route --------------------- */
{
  // The route reads the key per call through `getSecret`, so `process.env` is
  // the knob — exactly as test-mail.mjs does for the mail credentials.
  delete process.env.INGEST_API_KEY;
  let res = await post({ Authorization: `Bearer ${KEY}` });
  assert.equal(res.status, 503, 'an unconfigured INGEST_API_KEY closes the route');

  // The check that stops `INGEST_API_KEY=letmein` from being the only thing in
  // front of a cookie-less write endpoint. Note the supplied key MATCHES here:
  // the route must refuse on weakness alone, not on mismatch.
  process.env.INGEST_API_KEY = 'short';
  res = await post({ Authorization: 'Bearer short' });
  assert.equal(res.status, 503, 'a too-short INGEST_API_KEY closes the route even when the key matches');

  process.env.INGEST_API_KEY = KEY;
}

/* --- everything past here reaches the store ------------------------------- */

/**
 * `requireAdmin` resolves any bearer through the agent-token layer, which reads
 * the store and WRITES an audit entry for every credential that fails. Run from
 * the site root that store is the developer's real `.data/store.json`, so this
 * check used to file two phantom "unknown token" refusals against
 * `/api/admin/ingest` into their audit log on every run — noise in the one place
 * a real probe would show up. Move first, exactly as test-agents.mjs does.
 */
const origin = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), 'ingest-check-'));
process.chdir(scratch);

try {
  const call = (handler, method, path, headers) => {
    const full = `https://example.test${path}`;
    return handler({
      request: new Request(full, { method, headers }),
      url: new URL(full),
    });
  };

  /* --- the ingest key does not open the dashboard doors ------------------- */
  {
    const authorised = { Authorization: `Bearer ${KEY}` };

    // Since agent tokens landed, this passes for a NEW reason: the ingest key
    // is not a `pfa_` secret, so the agent layer rejects it rather than the
    // route never having looked at a bearer. Same verdict, different mechanism,
    // and worth pinning precisely because the mechanism changed underneath it.
    const listed = await call(GET, 'GET', '/api/admin/ingest', authorised);
    assert.equal(listed.status, 401, 'the ingest key cannot list captures');

    const deleted = await call(DELETE, 'DELETE', '/api/admin/ingest?id=x', authorised);
    assert.equal(deleted.status, 401, 'the ingest key cannot delete captures');
  }

  /* --- the captures scope, which nothing else covers ---------------------- */
  {
    const { scopeFor } = await import(url('../src/lib/agent-tokens.ts'));

    // test-agents.mjs pins that POST is NOT an agent route. The other half of
    // that table entry — that GET and DELETE ARE, under `captures` — is pinned
    // here, where the route it describes lives.
    assert.deepEqual(scopeFor('GET', '/api/admin/ingest'), ['captures'], 'reading captures needs the captures scope');
    assert.deepEqual(scopeFor('DELETE', '/api/admin/ingest'), ['captures'], 'deleting captures needs it too');
    assert.equal(scopeFor('POST', '/api/admin/ingest'), null, 'the write path stays on its own bearer key');

    const { createAgentToken, deleteAgentToken } = await import(url('../src/lib/agent-tokens.ts'));

    const holder = await createAgentToken({ label: 'captures', scopes: ['captures'], expiresInDays: 1, note: '' });
    const stranger = await createAgentToken({ label: 'reader', scopes: ['content:read'], expiresInDays: 1, note: '' });

    try {
      // A token holding `captures` gets past the guard. It then fails at the
      // database, which is absent here — so the assertion is "not 401 and not
      // 403", i.e. it was authorised, rather than a specific success code.
      for (const [handler, method, path] of [
        [GET, 'GET', '/api/admin/ingest'],
        [DELETE, 'DELETE', '/api/admin/ingest?id=507f1f77bcf86cd799439011'],
      ]) {
        const res = await call(handler, method, path, { Authorization: `Bearer ${holder.token}` });
        assert.ok(
          res.status !== 401 && res.status !== 403,
          `${method} is authorised by the captures scope, got ${res.status}`,
        );
      }

      // ...and one without it is refused, or the scope would be decorative.
      for (const [handler, method, path] of [
        [GET, 'GET', '/api/admin/ingest'],
        [DELETE, 'DELETE', '/api/admin/ingest?id=507f1f77bcf86cd799439011'],
      ]) {
        const res = await call(handler, method, path, { Authorization: `Bearer ${stranger.token}` });
        assert.equal(res.status, 403, `${method} is refused without the captures scope`);
      }
    } finally {
      await deleteAgentToken(holder.record.id);
      await deleteAgentToken(stranger.record.id);
    }
  }
} finally {
  process.chdir(origin);
  rmSync(scratch, { recursive: true, force: true });
}

/* --- the model's envelope is strict, its payload is not ------------------- */
{
  const schema = importSchema();
  for (const path of ['source', 'url', 'capturedAt', 'data']) {
    assert.ok(schema.path(path), `the capture schema is missing ${path}`);
  }
  assert.equal(schema.path('source').isRequired, true, 'source is required');
  assert.equal(schema.path('data').instance, 'Mixed', 'the payload is free-form by design');
}

/* --- storage round trip, when a database is asked for --------------------- */
if (!mongoUri) {
  console.log('ingest: storage half skipped. Set DATABASE_URI_FOR_CHECK to run it.');
} else {
  const { saveCapture, listCaptures, readCapture, deleteCapture } = await import(url('../src/models/imports.ts'));
  const { mongo, disconnectMongo } = await import(url('../src/lib/mongo.ts'));

  try {
    const payload = { name: 'A Person', headline: 'Engineer', nested: { list: [1, 2] } };
    const id = await saveCapture({ source: 'linkedin', url: 'https://www.linkedin.com/in/x', data: payload });
    assert.ok(id, 'saving returns an id');

    const back = await readCapture(id);
    assert.deepEqual(back.data, payload, 'the payload round-trips unflattened');
    assert.equal(back.source, 'linkedin', 'the source round-trips');

    // The list is what the dashboard renders, and it must not drag every
    // payload along with it.
    const summaries = await listCaptures(10);
    assert.ok(summaries.length >= 1, 'the capture appears in the list');
    assert.equal(summaries[0].data, undefined, 'the list omits payloads');
    assert.ok(summaries[0].id, 'a summary still carries its id');

    assert.deepEqual(await listCaptures(10, 'nothing-uses-this'), [], 'filtering by source excludes others');

    // A malformed id in a query string is "not found", never a 500.
    assert.equal(await readCapture('not-an-object-id'), null, 'a malformed id reads as absent');
    assert.equal(await deleteCapture('not-an-object-id'), false, 'a malformed id deletes nothing');

    assert.equal(await deleteCapture(id), true, 'the capture deletes');
    assert.equal(await readCapture(id), null, 'a deleted capture is gone');
    assert.equal(await deleteCapture(id), false, 'deleting twice reports nothing removed');
  } finally {
    const mongoose = await mongo();
    const db = mongoose.connection.db;
    for (const { name } of await db.listCollections().toArray()) {
      await db.collection(name).deleteMany({});
    }
    await db.dropDatabase().catch(() => {
      console.log(`ingest: left the empty scratch database ${process.env.MONGODB_DB} behind (no dbAdmin rights)`);
    });
    await disconnectMongo();
  }
}

console.log('ingest: ok');
