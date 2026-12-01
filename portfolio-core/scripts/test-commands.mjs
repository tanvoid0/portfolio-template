/**
 * Self-check for the browser command queue.
 *
 * This route can make a browser holding the user's logged-in sessions fetch a
 * page and hand the contents back. Three properties keep that from being a
 * disaster, and none of them fail loudly when broken:
 *
 *  - Only a PASSWORD may fill the queue. No agent token reaches it at any
 *    scope, because whoever queues a `navigate` + `read` pair can read any page
 *    the browser is authenticated for. That is the same escalation boundary
 *    `backup`, `tokens` and `agents` sit behind.
 *  - The extension's key is NOT the ingest key. They authorise different blast
 *    radii and must fail independently.
 *  - The acting verbs stay separated from the reading ones. `click` and `type`
 *    exist, but `ACTING_ACTIONS` has to keep naming them, because that list is
 *    what the dashboard consults before asking the human and what the extension
 *    consults before checking its second allowlist. A verb that acts while
 *    everything downstream believes it observes is the failure this file is
 *    watching for.
 *
 *   node scripts/test-commands.mjs
 *
 * Pure and storage-free: every assertion below is reached before the route
 * touches a database.
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

if (existsSync('.env')) process.loadEnvFile('.env');

const KEY = 'c'.repeat(48);
process.env.COMMAND_API_KEY = KEY;
process.env.SESSION_SECRET = 's'.repeat(64);
delete process.env.DATABASE_URI;
delete process.env.MONGODB_URI;

const url = (p) => new URL(p, import.meta.url).href;

const { validateCommand, GET, POST, PUT, DELETE } = await import(url('../src/pages/api/admin/commands.ts'));
const { COMMAND_ACTIONS, ACTING_ACTIONS, isActing } = await import(url('../src/models/commands.ts'));
const { scopeFor, AGENT_SCOPES, createAgentToken, deleteAgentToken } = await import(url('../src/lib/agent-tokens.ts'));
const { requireAdmin } = await import(url('../src/lib/auth.ts'));

/* --- the vocabulary ------------------------------------------------------- */
{
  assert.deepEqual(
    [...COMMAND_ACTIONS],
    [
      'navigate',
      'read',
      'extract',
      'wait',
      'waitFor',
      'scroll',
      'back',
      'shot',
      'click',
      'type',
      'select',
      'press',
    ],
    'the queue speaks exactly these verbs',
  );

  // The assertion that matters most in this file. Every verb that changes a
  // page has to be in ACTING_ACTIONS, because that is what the dashboard checks
  // before asking the human and what the extension checks against its second
  // allowlist. One missing here is one that acts with nobody watching.
  assert.deepEqual([...ACTING_ACTIONS], ['click', 'type', 'select', 'press'], 'the acting verbs are named');
  for (const acting of ['click', 'type', 'select', 'press']) {
    assert.ok(isActing(acting), `${acting} counts as acting`);
    assert.ok(COMMAND_ACTIONS.includes(acting), `${acting} is a real verb`);
  }

  /* `scroll`, `waitFor` and `shot` observe: nothing on a page is submitted by
     being looked at, scrolled to or waited for. `back` navigates, and the
     extension re-checks the page it lands on against the read allowlist. */
  for (const reading of ['navigate', 'read', 'extract', 'wait', 'waitFor', 'scroll', 'back', 'shot']) {
    assert.ok(!isActing(reading), `${reading} is not an acting verb`);
  }

  // Still no arbitrary execution, and no verb the extension has never heard of.
  for (const forbidden of ['submit', 'fill', 'eval', 'screenshot', 'download', 'upload', 'drag']) {
    assert.ok(!COMMAND_ACTIONS.includes(forbidden), `"${forbidden}" must not be a command action`);
    assert.ok(validateCommand({ action: forbidden, target: 'https://x.test' }).error, `"${forbidden}" is refused`);
  }

  /* `press` carries a key name, not free text: a synthetic Ctrl+something in
     somebody's logged-in tab is not a capability this queue offers. */
  assert.ok(validateCommand({ action: 'press', target: '@r3', text: 'Enter' }).action === 'press');
  assert.equal(
    validateCommand({ action: 'press', target: '@r3' }).text,
    'Enter',
    'a press with no key means Enter',
  );
  assert.ok(validateCommand({ action: 'press', target: '@r3', text: 'F12' }).error, 'an arbitrary key is refused');
  assert.ok(validateCommand({ action: 'select', target: '@r3' }).error, 'select needs the option to choose');

  /* A ref is a target like any other as far as this route is concerned. It
     cannot check one — the page it points into is in the browser, which is the
     whole reason refs exist. */
  assert.equal(validateCommand({ action: 'click', target: '@r7' }).target, '@r7', 'a ref is a valid target');
  assert.ok(validateCommand({ action: 'click' }).error, 'but a click still needs one');
  assert.ok(!validateCommand({ action: 'shot' }).error, 'shot needs no target at all');
  assert.ok(!validateCommand({ action: 'back' }).error, 'nor does back');

  /* EVERY verb the route advertises has to survive the route. This loop exists
     because the block above tested the classification table instead: `waitFor`
     was asserted not to be an acting verb, which was true, while the route
     lowercased the action before matching it and so rejected `waitFor` as
     unknown -- naming it in the list of things it would accept as it did so.
     Implemented in the extension, listed in COMMAND_ACTIONS, unqueueable. */
  for (const verb of COMMAND_ACTIONS) {
    const enough = {
      action: verb,
      target: verb === 'navigate' ? 'https://x.test/' : '@r1',
      text: verb === 'press' ? 'Enter' : 'x',
      ms: 5_000,
    };
    const parsed = validateCommand(enough);
    assert.ok(!parsed.error, `${verb} must be queueable, got: ${parsed.error}`);
    assert.equal(parsed.action, verb, `${verb} keeps the spelling the extension dispatches on`);
  }

  // Case-insensitive on the way in, canonical on the way out.
  assert.equal(validateCommand({ action: 'WAITFOR', target: '@r1', ms: 5_000 }).action, 'waitFor');
  assert.equal(validateCommand({ action: ' Navigate ', target: 'https://x.test/' }).action, 'navigate');
}

/* --- validation ----------------------------------------------------------- */
{
  assert.equal(validateCommand({ action: 'navigate', target: 'https://x.test/a' }).action, 'navigate');
  assert.equal(validateCommand({ action: 'NAVIGATE', target: 'https://x.test/a' }).action, 'navigate', 'case is forgiven');
  assert.equal(validateCommand({ action: 'read' }).action, 'read', 'read needs no target');
  assert.equal(validateCommand({ action: 'wait', ms: 500 }).ms, 500);

  // Clamped rather than refused: a caller asking for an hour gets the cap.
  assert.equal(validateCommand({ action: 'wait', ms: 999_999 }).ms, 30_000, 'wait is clamped');
  assert.ok(validateCommand({ action: 'wait', ms: 0 }).error, 'a zero wait is pointless and refused');

  /* A queued `javascript:` URL would be script execution inside whatever page
     the browser has open — a categorically larger capability than fetching a
     page, and reachable with only the command key. */
  for (const target of ['javascript:fetch(1)', 'data:text/html,x', 'file:///C:/x', 'chrome://settings', 'nonsense']) {
    assert.ok(validateCommand({ action: 'navigate', target }).error, `navigate to ${target} is refused`);
  }

  for (const body of [null, {}, { action: '' }, { action: 'navigate' }, { action: 'navigate', target: '' }]) {
    assert.ok(validateCommand(body).error, 'an incomplete command is refused');
  }
}

/* --- the acting verbs ----------------------------------------------------- */
{
  assert.equal(validateCommand({ action: 'click', target: '#apply' }).action, 'click');
  assert.equal(validateCommand({ action: 'type', target: '#name', text: 'Alex' }).text, 'Alex');
  assert.equal(validateCommand({ action: 'extract' }).action, 'extract', 'extract may take the whole page');
  assert.equal(validateCommand({ action: 'extract', target: 'main' }).target, 'main');

  /* A click with no selector is a click on whatever happens to be first, which
     is never what anyone meant and is how the wrong button gets pressed. */
  assert.ok(validateCommand({ action: 'click' }).error, 'click needs a selector');
  assert.ok(validateCommand({ action: 'click', target: '   ' }).error, 'whitespace is not a selector');
  assert.ok(validateCommand({ action: 'type', target: '#name' }).error, 'type needs text');
  assert.ok(validateCommand({ action: 'type', text: 'x' }).error, 'type needs a selector');

  assert.ok(validateCommand({ action: 'click', target: '#'.repeat(600) }).error, 'a selector has a length cap');
  assert.ok(validateCommand({ action: 'type', target: '#a', text: 'x'.repeat(5000) }).error, 'so does the text');

  /* `text` is only meaningful for `type`. Clearing it everywhere else means a
     stored command cannot carry a payload the executing verb never reads —
     which is where a later "just use command.text" would find it. */
  assert.equal(validateCommand({ action: 'click', target: '#a', text: 'sneaky' }).text, '', 'click carries no text');
  assert.equal(validateCommand({ action: 'navigate', target: 'https://x.test', text: 'sneaky' }).text, '');
}

/* --- the extension's key gates polling and reporting ---------------------- */

const call = (handler, method, path, headers, body) =>
  handler({
    request: new Request(`https://example.test${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    url: new URL(`https://example.test${path}`),
  });

{
  for (const headers of [{}, { Authorization: 'Bearer wrong' }, { Authorization: `Bearer ${KEY.slice(0, -1)}` }]) {
    const polled = await call(GET, 'GET', '/api/admin/commands', headers);
    assert.equal(polled.status, 401, 'polling needs the command key');
    const reported = await call(POST, 'POST', '/api/admin/commands', headers, { id: 'x', ok: true });
    assert.equal(reported.status, 401, 'reporting needs the command key');
  }

  // A weak configured key closes the route, even when the caller matches it.
  process.env.COMMAND_API_KEY = 'short';
  assert.equal((await call(GET, 'GET', '/api/admin/commands', { Authorization: 'Bearer short' })).status, 503);
  delete process.env.COMMAND_API_KEY;
  assert.equal((await call(GET, 'GET', '/api/admin/commands', { Authorization: `Bearer ${KEY}` })).status, 503);
  process.env.COMMAND_API_KEY = KEY;
}

/* --- the ingest key does not open this route ------------------------------ */
{
  /* The two keys exist precisely so one leaking does not grant the other. If
     they were ever collapsed into one variable this is the assertion that
     would notice. */
  process.env.INGEST_API_KEY = 'i'.repeat(48);
  const withIngestKey = await call(GET, 'GET', '/api/admin/commands', {
    Authorization: `Bearer ${process.env.INGEST_API_KEY}`,
  });
  assert.equal(withIngestKey.status, 401, 'the ingest key cannot poll the command queue');
}

/* --- filling the queue is password-only ----------------------------------- */

const origin = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), 'commands-check-'));
process.chdir(scratch);

try {
  // Absent from ROUTE_SCOPES, so the fail-closed default refuses it.
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
    assert.equal(
      scopeFor(method, '/api/admin/commands'),
      null,
      `${method} /api/admin/commands must be unreachable with an agent token`,
    );
    assert.equal(scopeFor(method, '/api/admin/commands/'), null, 'and not via a trailing slash');
  }

  // Through the real guard, with a token holding every scope there is.
  const all = AGENT_SCOPES.map((s) => s.id);
  const { token, record } = await createAgentToken({ label: 'everything', scopes: all, expiresInDays: 1, note: '' });

  try {
    for (const [handler, method] of [
      [PUT, 'PUT'],
      [DELETE, 'DELETE'],
    ]) {
      const res = await call(handler, method, '/api/admin/commands', { Authorization: `Bearer ${token}` }, {
        action: 'navigate',
        target: 'https://example.test/',
      });
      assert.equal(res.status, 403, `${method} is refused even to a token holding every scope`);
    }

    // And the command key is not a dashboard credential either.
    const withCommandKey = await requireAdmin(
      new Request('https://example.test/api/admin/commands', {
        method: 'PUT',
        headers: { authorization: `Bearer ${KEY}` },
      }),
    );
    assert.ok('error' in withCommandKey, 'the command key cannot queue commands');
  } finally {
    await deleteAgentToken(record.id);
  }

  // No credential at all.
  const anonymous = await call(PUT, 'PUT', '/api/admin/commands', {}, { action: 'read' });
  assert.equal(anonymous.status, 401, 'queuing needs a credential');
} finally {
  process.chdir(origin);
  rmSync(scratch, { recursive: true, force: true });
}

/* --- an abandoned command is closed, never re-issued ---------------------- */

/**
 * The lease that stops a command a dead browser took from sitting `taken` for
 * ever, and the one thing it must never do.
 *
 * Reaping to `pending` would look like the obvious fix and is the dangerous
 * one: the command may already have run. A browser that took a `press` and was
 * quit before it reported back may well have submitted the form, and handing
 * that back to the next browser to poll submits it twice — the single failure
 * this whole queue is shaped around.
 *
 * Asserted against the source rather than a database, because that is where the
 * property lives and this file is deliberately storage-free.
 */
{
  const src = readFileSync(new URL('../src/models/commands.ts', import.meta.url), 'utf8');

  const reaper = src.slice(
    src.indexOf('async function reapAbandoned'),
    src.indexOf('export async function takeNextCommand'),
  );
  assert.ok(reaper.length > 0, 'commands.ts must reap commands whose lease expired');
  assert.ok(reaper.includes("status: 'taken'"), 'only a taken command has a lease to expire');
  assert.ok(reaper.includes("status: 'failed'"), 'an expired lease resolves the command');
  assert.ok(!reaper.includes("'pending'"), 'an expired lease must never put the command back in the queue');

  const abandon = src.slice(src.indexOf('export async function abandonCommand'), src.indexOf('export async function completeCommand'));
  assert.ok(abandon.length > 0, 'commands.ts must be able to cancel a command nothing picked up');
  assert.ok(
    abandon.includes("{ _id: id, status: 'pending' }"),
    'cancelling is conditional on the command still being pending, so a browser mid-command keeps it',
  );
}

console.log('commands: ok');
