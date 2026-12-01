/**
 * Self-check for browser pairing.
 *
 * A pairing exchanges for BOTH API keys, which makes `PUT /api/admin/pair` the
 * most valuable unauthenticated-looking verb in the app. Every property below
 * fails silently rather than loudly when it breaks:
 *
 *  - **The escalation boundary.** No agent token reaches this route at any
 *    scope. If one ever did, a narrow credential could mint itself a browser
 *    pairing and read back any page the user is logged into — the same reason
 *    `backup`, `tokens`, `agents` and `commands` sit behind the password.
 *  - **Revocation means now.** A revoked pairing must stop exchanging on the
 *    next call, not when something expires. Revocation is the only mechanism
 *    that can take one laptop offline, so a revoked record that still exchanges
 *    is the whole feature failing quietly.
 *  - **No half-configured setup.** A server missing either key, holding one
 *    that is too short, or holding the SAME value for both must refuse to pair
 *    rather than hand over what it has. A browser that paired against a broken
 *    server looks connected and silently never runs anything.
 *  - **The two halves of the pairing string agree.** The server writes it and
 *    the extension parses it, in different languages, with no shared code. That
 *    seam is checked here because nothing else looks at both sides.
 *
 *   node scripts/test-pair.mjs
 *
 * The storage half runs against a JSON file store in a scratch directory — the
 * process chdirs there first, so it cannot touch a real `.data/store.json`. No
 * database is needed and none is used.
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

if (existsSync('.env')) process.loadEnvFile('.env');

/* Set before the first import: the env shim snapshots `process.env` when it
   loads, exactly as Astro's generated module does. */
const INGEST = 'i'.repeat(48);
const COMMAND = 'c'.repeat(48);
process.env.INGEST_API_KEY = INGEST;
process.env.COMMAND_API_KEY = COMMAND;
process.env.SESSION_SECRET = 's'.repeat(64);
delete process.env.DATABASE_URI;
delete process.env.MONGODB_URI;

const scratch = mkdtempSync(join(tmpdir(), 'portfolio-pair-'));
const cwd = process.cwd();
process.chdir(scratch);

const url = (p) => new URL(p, import.meta.url).href;

const { GET, POST, PUT, PATCH, DELETE } = await import(url('../src/pages/api/admin/pair.ts'));
const {
  DEFAULT_ACT_HOSTS,
  DEFAULT_READ_HOSTS,
  createPairedBrowser,
  deletePairedBrowser,
  listPairedBrowsers,
  pairingString,
  revokePairedBrowser,
  sanitiseReport,
  verifyPairedBrowser,
} = await import(url('../src/lib/pairing.ts'));
const { scopeFor, AGENT_SCOPES } = await import(url('../src/lib/agent-tokens.ts'));

const ORIGIN = 'https://site.example';
const req = (method, { auth, body } = {}) =>
  new Request(`${ORIGIN}/api/admin/pair`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
      Origin: ORIGIN,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const call = (handler, request) => handler({ request, url: new URL(request.url) });

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
  } catch (error) {
    failures += 1;
    console.error(`  ✗ ${name}\n    ${error.message}`);
  }
};

/* --- the escalation boundary ---------------------------------------------- */

await check('no agent token reaches this route, at any scope', () => {
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal(
      scopeFor('/api/admin/pair', method),
      null,
      `${method} /api/admin/pair must be absent from ROUTE_SCOPES — a pairing exchanges for both API keys`,
    );
  }

  // Belt and braces: the same must hold if somebody adds a scope named for it.
  for (const scope of AGENT_SCOPES) {
    assert.equal(scopeFor('/api/admin/pair', 'PUT'), null, `still refused with ${scope.id} in the vocabulary`);
  }
});

/* --- the password verbs refuse a stranger --------------------------------- */

for (const [method, handler] of [
  ['GET', GET],
  ['POST', POST],
  ['PATCH', PATCH],
  ['DELETE', DELETE],
]) {
  await check(`${method} refuses an unauthenticated caller`, async () => {
    // GET carries no body; the others need one to get past shape validation.
    const res = await call(handler, req(method, method === 'GET' ? {} : { body: { label: 'x', id: 'x' } }));
    assert.ok(res.status === 401 || res.status === 403, `expected 401/403, got ${res.status}`);
  });
}

/* --- the exchange --------------------------------------------------------- */

await check('PUT refuses a caller with no bearer', async () => {
  const res = await call(PUT, req('PUT'));
  assert.equal(res.status, 401);
});

await check('PUT refuses an invented secret', async () => {
  const res = await call(PUT, req('PUT', { auth: `pfb_${'z'.repeat(43)}` }));
  assert.equal(res.status, 401);
});

await check('PUT refuses an agent token pasted into the wrong place', async () => {
  const res = await call(PUT, req('PUT', { auth: `pfa_${'z'.repeat(43)}` }));
  assert.equal(res.status, 401, 'the prefix check must reject it before any lookup');
});

await check('a valid secret exchanges for both keys and the default hosts', async () => {
  const { secret } = await createPairedBrowser('laptop');

  const res = await call(PUT, req('PUT', { auth: secret, body: {} }));
  assert.equal(res.status, 200, 'a valid pairing exchanges');

  const payload = await res.json();
  assert.equal(payload.ingestKey, INGEST, 'the ingest key is handed over verbatim');
  assert.equal(payload.commandKey, COMMAND, 'the command key is handed over verbatim');
  assert.notEqual(payload.ingestKey, payload.commandKey, 'the two keys stay different values');
  assert.equal(payload.server, ORIGIN, 'the server it reports to is the origin it was asked on');
  assert.deepEqual(payload.readHosts, DEFAULT_READ_HOSTS);
  assert.deepEqual(payload.actHosts, DEFAULT_ACT_HOSTS);
  assert.deepEqual(DEFAULT_ACT_HOSTS, [], 'acting is never a setup default — it is typed in by hand or not at all');
});

await check('a revoked pairing stops exchanging immediately', async () => {
  const { secret, record } = await createPairedBrowser('old laptop');

  assert.equal((await call(PUT, req('PUT', { auth: secret, body: {} }))).status, 200, 'works before revoking');

  assert.equal(await revokePairedBrowser(record.id), true);

  const after = await call(PUT, req('PUT', { auth: secret, body: {} }));
  assert.equal(after.status, 403, 'a revoked pairing is refused on the very next call');
  assert.equal((await verifyPairedBrowser(secret)).status, 'revoked');
});

await check('deleting takes the record and the secret with it', async () => {
  const { secret, record } = await createPairedBrowser('retired laptop');

  assert.equal((await call(PUT, req('PUT', { auth: secret, body: {} }))).status, 200, 'works before deleting');

  assert.equal(await deletePairedBrowser(record.id), true);
  assert.equal(await deletePairedBrowser(record.id), false, 'deleting the same id twice is a 404, not a second delete');

  assert.equal(
    (await listPairedBrowsers()).find((b) => b.id === record.id),
    undefined,
    'the row is gone, so the dashboard cannot still be offering to unpair it',
  );

  /* Revoking answers 403 — "this one was unpaired". Deleting leaves nothing to
     say that about, so the secret reads as invented and answers 401. Both stop
     the browser; only one of them still remembers why. */
  const after = await call(PUT, req('PUT', { auth: secret, body: {} }));
  assert.equal(after.status, 401, 'a deleted pairing is indistinguishable from one that never existed');
  assert.equal((await verifyPairedBrowser(secret)).status, 'unknown');
});

await check('the secret is never stored, only its hash', async () => {
  const { secret } = await createPairedBrowser('hash check');
  const records = await listPairedBrowsers();
  const serialised = JSON.stringify(records);
  assert.ok(!serialised.includes(secret), 'the device secret must not appear in any stored record');
  assert.ok(serialised.includes('"hash"'), 'the verifier that IS stored is a hash');
});

await check('an exchange records that it happened', async () => {
  const { secret, record } = await createPairedBrowser('seen check');
  await call(PUT, req('PUT', { auth: secret, body: { reported: { readHosts: ['linkedin.com'], polling: true } } }));

  // `touchPairedBrowser` is deliberately not awaited by the route, so give the
  // microtask that writes it a turn before reading it back.
  await new Promise((resolve) => setTimeout(resolve, 50));

  const stored = (await listPairedBrowsers()).find((b) => b.id === record.id);
  assert.ok(stored.lastSeenAt, 'lastSeenAt is what the dashboard calls "Connected"');
  assert.deepEqual(stored.reported.readHosts, ['linkedin.com'], 'the browser self-report is kept for the panel');
  assert.equal(stored.reported.polling, true);
});

/* --- no half-configured setup --------------------------------------------- */

for (const [why, patch] of [
  ['the ingest key is missing', { INGEST_API_KEY: '' }],
  ['the command key is missing', { COMMAND_API_KEY: '' }],
  ['the ingest key is too short to be one', { INGEST_API_KEY: 'short' }],
  ['the command key is too short to be one', { COMMAND_API_KEY: 'short' }],
  ['both keys are the same value, so one leak is both', { INGEST_API_KEY: COMMAND }],
]) {
  await check(`pairing is refused when ${why}`, async () => {
    const saved = { ...process.env };
    Object.assign(process.env, patch);
    try {
      const { secret } = await createPairedBrowser('broken server');
      const res = await call(PUT, req('PUT', { auth: secret, body: {} }));
      assert.equal(res.status, 503, `expected 503 when ${why}, got ${res.status}`);
    } finally {
      process.env.INGEST_API_KEY = saved.INGEST_API_KEY;
      process.env.COMMAND_API_KEY = saved.COMMAND_API_KEY;
    }
  });
}

/* --- the report is a report, not a control -------------------------------- */

await check('a browser self-report is clamped to a shape the panel can render', () => {
  assert.equal(sanitiseReport(null), null);
  assert.equal(sanitiseReport('nonsense'), null);

  const clamped = sanitiseReport({
    readHosts: ['LinkedIn.com', ' linkedin.com ', 42, '', 'example.com'],
    actHosts: 'not an array',
    polling: 'yes',
    version: 'v'.repeat(200),
  });

  assert.deepEqual(clamped.readHosts, ['linkedin.com', 'example.com'], 'lowercased, trimmed, deduped, non-strings gone');
  assert.deepEqual(clamped.actHosts, [], 'a non-array becomes empty rather than throwing');
  assert.equal(clamped.polling, false, 'only a real boolean true counts as on');
  assert.equal(clamped.version.length, 32, 'version is capped');

  const flood = sanitiseReport({ readHosts: Array.from({ length: 400 }, (_, i) => `h${i}.example`) });
  assert.equal(flood.readHosts.length, 50, 'a flooded report cannot make the panel unusable');
});

/* --- the seam between server and extension -------------------------------- */

await check('what the server writes is what the extension parses', async () => {
  /* The extension lives beside this package in the workspace and NOT inside the
     installed copy under `node_modules`, so this half only runs from a checkout.
     Skipped loudly rather than quietly: a seam check that silently stopped
     running is worse than one that is not there. */
  let parsePairing;
  try {
    ({ parsePairing } = await import(url('../../browser-automation-extension/pair.js')));
  } catch {
    console.log('  – extension not beside this package; the parse half of the seam is not checked here');
    return;
  }

  const { secret } = await createPairedBrowser('seam');

  const parsed = parsePairing(pairingString(ORIGIN, secret));
  assert.ok(parsed, 'the extension must be able to parse what the server minted');
  assert.equal(parsed.server, ORIGIN, 'the origin survives the round trip');
  assert.equal(parsed.secret, secret, 'the secret survives the round trip');

  // The one that would be silent: an origin the extension refuses to send a
  // secret to. The server mints against its own origin, so a site served over
  // plain http would hand out codes no browser will ever accept.
  assert.equal(
    parsePairing(pairingString('http://site.example', secret)),
    null,
    'a plain-http origin is refused by the extension, whatever the server minted',
  );
});

/* --- done ----------------------------------------------------------------- */

process.chdir(cwd);
rmSync(scratch, { recursive: true, force: true });

if (failures) {
  console.error(`portfolio/pair: ${failures} failed`);
  process.exit(1);
}
console.log('portfolio/pair: ok');
