/**
 * Self-check for agent tokens.
 *
 * This is the file that matters most in the feature, because what it guards is
 * invisible when it breaks. A scope table that quietly starts returning a scope
 * for `/api/admin/backup` does not fail a build, does not fail a type check, and
 * does not fail any other check in this repository — it just hands a program a
 * full export of a private record. Every assertion below exists because its
 * absence would be silent.
 *
 * Four things are pinned:
 *
 *  - The ESCALATION BOUNDARY. `/api/admin/tokens`, `/api/admin/backup` and
 *    `/api/admin/agents` must be unreachable with any token holding any scope.
 *  - The FAIL-CLOSED DEFAULT. A route absent from the table is refused, so an
 *    admin route added later is password-only until somebody decides otherwise.
 *  - The GUARD. A revoked token stops working immediately, a missing scope is a
 *    403 rather than a 200, and no CSRF token is demanded of a bearer.
 *  - The WORDING. Every refusal names its fix, and a missing-scope refusal lists
 *    every scope the call lacked rather than the first one it tripped on.
 *
 * Three more cover a token that is meant to stay. A STANDING token slides with
 * no ceiling and its lapsed record is kept a month; minting can REPLACE the live
 * tokens of one label and touch no other; and `GET /api/admin/whoami` tells any
 * live credential what it is without asking for a scope, and tells nobody
 * anything about a secret that is not theirs.
 *
 * Then `scripts/lib/credentials.mjs`, which the command-line scripts use to find
 * the credential this guard judges, and last `pnpm agent-token` itself: its
 * decision, and the script run against a stub server to pin that a token that
 * already works is answered with one line and no password prompt.
 *
 *   node scripts/test-agents.mjs
 *
 * The storage half runs against a JSON file store in a scratch directory — the
 * process chdirs there first, so it cannot touch a real `.data/store.json`. No
 * database is needed and none is used.
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

register('./ts-resolve.mjs', import.meta.url);

if (existsSync('.env')) process.loadEnvFile('.env');

/* Set before the first import: the env shim snapshots `process.env` when it
   loads, exactly as Astro's generated module does. Nothing on the bearer path
   reads this, but the password path in `requireAdmin` would. */
process.env.SESSION_SECRET = 's'.repeat(64);
delete process.env.DATABASE_URI;
delete process.env.MONGODB_URI;

/* Everything that touches the store writes `.data/store.json` relative to the
   working directory. Moving first is what keeps this check off a real one. */
const scratch = mkdtempSync(join(tmpdir(), 'portfolio-agents-'));
const origin = process.cwd();
process.chdir(scratch);

const url = (p) => new URL(p, import.meta.url).href;

const {
  AGENT_SCOPES,
  MAX_TTL_DAYS,
  STANDING_TTL_DAYS,
  amendAgentTokenScopes,
  createAgentToken,
  deleteAgentToken,
  listAgentTokens,
  readAgentLog,
  revokeAgentToken,
  sanitiseScopes,
  scopeFor,
  slidExpiry,
  ttlSeconds,
  verifyAgentToken,
  ALL_SCOPES,
  grants,
} = await import(url('../src/lib/agent-tokens.ts'));

const { requireAdmin, createSession } = await import(url('../src/lib/auth.ts'));
const { getStore, KEYS } = await import(url('../src/lib/store.ts'));
const { loadCredentials, apiClient, envToken, whoami } = await import(url('./lib/credentials.mjs'));
const { sameOriginOk } = await import(url('../src/lib/http.ts'));

/** Today's vocabulary, spelled out. Distinct from `ALL_SCOPES`, the wildcard that outlives it. */
const EVERY_SCOPE_ID = AGENT_SCOPES.map((s) => s.id);

try {
  /* ---------------------------------------------------------------------- */
  /* the escalation boundary                                                 */
  /* ---------------------------------------------------------------------- */
  {
    // The three routes that turn a limited credential into an unlimited one:
    // a backup carries the private record, an access token releases it, and
    // minting agent tokens would let a narrow token widen itself.
    const forbidden = [
      ['/api/admin/backup', ['GET', 'POST']],
      ['/api/admin/tokens', ['GET', 'POST', 'PATCH', 'DELETE']],
      ['/api/admin/agents', ['GET', 'POST', 'PATCH', 'DELETE']],
    ];

    for (const [path, methods] of forbidden) {
      for (const method of methods) {
        assert.equal(scopeFor(method, path), null, `${method} ${path} must be unreachable with an agent token`);
        assert.equal(scopeFor(method, `${path}/`), null, `${method} ${path}/ must not slip past on a trailing slash`);
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* fail-closed default                                                     */
  /* ---------------------------------------------------------------------- */
  {
    assert.equal(scopeFor('GET', '/api/admin/something-added-next-year'), null, 'an unknown route is refused');
    assert.equal(scopeFor('GET', '/api/auth/login'), null, 'a non-admin route is refused');
    assert.equal(scopeFor('POST', '/api/admin/content'), null, 'a verb the route does not declare is refused');
    assert.equal(scopeFor('DELETE', '/api/admin/private'), null, 'a verb the route does not declare is refused');
    // The extension's own write path keeps its own bearer key and is not an
    // agent-token route, whatever scopes a token holds.
    assert.equal(scopeFor('POST', '/api/admin/ingest'), null, 'the capture write path is not an agent-token route');
  }

  /* ---------------------------------------------------------------------- */
  /* the table itself                                                        */
  /* ---------------------------------------------------------------------- */
  {
    assert.deepEqual(scopeFor('GET', '/api/admin/content'), ['content:read']);
    assert.deepEqual(scopeFor('PUT', '/api/admin/content'), ['content:write']);
    assert.deepEqual(scopeFor('GET', '/api/admin/private'), ['private:read']);
    assert.deepEqual(scopeFor('PUT', '/api/admin/private'), ['private:write']);
    assert.deepEqual(scopeFor('GET', '/api/admin/content/'), ['content:read'], 'a trailing slash is the same route');

    // `critique` reads a saved application's document out of `KEYS.applications`
    // and files the verdict back onto that row, which is the store
    // `/api/admin/applications` guards with `jobs`. Dropping it here would hand
    // a drafting token read and write on rows it cannot otherwise reach.
    assert.deepEqual(
      scopeFor('POST', '/api/admin/critique'),
      ['documents', 'private:read', 'jobs'],
      'critique carries `jobs` for the row it reads and writes',
    );

    // Publishing is a separate decision from saving, and `?publish=1` is what
    // turns one into the other. Without this line `content:write` alone would
    // put copy in front of search engines.
    assert.deepEqual(
      scopeFor('PUT', '/api/admin/content', new URLSearchParams('publish=1')),
      ['content:write', 'publish'],
      'publish=1 pulls in the publish scope',
    );
    assert.deepEqual(
      scopeFor('PUT', '/api/admin/content', new URLSearchParams('publish=0')),
      ['content:write'],
      'publish=0 does not',
    );

    // Both of `fix`'s actions are covered, because the table cannot see a body.
    assert.deepEqual(scopeFor('POST', '/api/admin/fix'), ['content:write', 'publish']);

    /* Every route that touches the private record must demand a private scope,
       whatever else it also demands. This is the general rule rather than three
       assertions about three routes, because the thing that goes wrong is a
       FOURTH route being added that reads `getPrivateData()` under a scope
       called something else — which is exactly how `generate`, `translate` and
       `overview` came to be disclosing contact details, document titles and
       expiry dates under `documents` and `content:read`.

       Keep this list in step with `grep -rl getPrivateData\\|readPrivateRecord
       src/pages/api/admin`. */
    const PRIVATE_READING = [
      ['GET', '/api/admin/private'],
      ['PUT', '/api/admin/private'],
      ['POST', '/api/admin/generate'],
      ['GET', '/api/admin/translate'],
      ['POST', '/api/admin/translate'],
      ['GET', '/api/admin/overview'],
      // The fit assessment, which is the only verb on `jobs` that reads it.
      ['POST', '/api/admin/jobs'],
    ];
    for (const [method, path] of PRIVATE_READING) {
      const required = scopeFor(method, path);
      assert.ok(required, `${method} ${path} should be reachable`);
      assert.ok(
        required.some((s) => s === 'private:read' || s === 'private:write'),
        `${method} ${path} reaches the private record but requires only ${required.join(', ')}`,
      );
    }

    // ...and the verbs on the same route that do NOT touch it stay cheap, or
    // the rule above would just be "everything needs private:read".
    for (const method of ['GET', 'PUT', 'DELETE']) {
      assert.deepEqual(scopeFor(method, '/api/admin/jobs'), ['jobs'], `${method} /api/admin/jobs stays scoped to jobs`);
    }

    // Every scope named in the table has to exist in the vocabulary, or a token
    // could never be minted that satisfies it.
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of ['/api/admin/content', '/api/admin/private', '/api/admin/jobs', '/api/admin/fix']) {
        for (const scope of scopeFor(method, path) ?? []) {
          assert.ok(EVERY_SCOPE_ID.includes(scope), `${scope} is required by ${method} ${path} but is not a real scope`);
        }
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* token presets                                                           */
  /* ---------------------------------------------------------------------- */
  {
    /* What the dashboard's preset picker and its private:read auto-tick read.
       Both are claims about the route table above, so each is checked against
       the table itself rather than against a second copy of what it says. */
    const { TOKEN_PRESETS, NEEDS_PRIVATE_READ, secretSnippets } = await import(url('../src/lib/token-presets.ts'));

    const ids = TOKEN_PRESETS.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length, 'preset ids are unique');
    for (const preset of TOKEN_PRESETS) {
      assert.ok(preset.label && preset.note && preset.scopes.length, `${preset.id} is filled in`);
      for (const scope of preset.scopes) {
        assert.ok(EVERY_SCOPE_ID.includes(scope), `${preset.id} names ${scope}, which is not a scope`);
      }
      // Generate, translate and critique all disclose the record: documents alone cannot do its job.
      if (preset.scopes.includes('documents')) {
        assert.ok(preset.scopes.includes('private:read'), `${preset.id} holds documents without private:read`);
      }
    }

    /* The auto-tick list is exactly the scopes that sit beside private:read on a
       route. content:read does too, on the overview alone, and is left out on
       purpose: a copy-editing token is meant not to read the record. A fourth
       scope that starts asking for it fails here, so the picker learns of it. */
    const routes = readdirSync(new URL('../src/pages/api/admin/', import.meta.url)).map(
      (file) => `/api/admin/${file.replace(/\.[^.]+$/, '')}`,
    );
    const beside = new Set();
    for (const path of routes) {
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        const required = scopeFor(method, path) ?? [];
        if (required.includes('private:read')) for (const scope of required) beside.add(scope);
      }
    }
    beside.delete('private:read');
    beside.delete('content:read');
    assert.deepEqual([...beside].sort(), [...NEEDS_PRIVATE_READ].sort(), 'NEEDS_PRIVATE_READ matches the route table');

    /* Each n8n role holds exactly what its workflow's requests need, read off the
       exported workflows. Every one opens with the overview, which wants
       content:read as well as private:read, so a table of roles written by hand
       is the thing that goes quietly wrong here. */
    const workflows = new URL('../../docs/n8n/', import.meta.url);
    if (existsSync(workflows)) {
      const needs = {};
      for (const file of readdirSync(workflows).filter((f) => f.endsWith('.json'))) {
        for (const node of JSON.parse(readFileSync(new URL(file, workflows), 'utf8')).nodes) {
          const credential = Object.values(node.credentials ?? {})[0]?.name;
          const route = /\/api\/admin\/[\w-]+/.exec(node.parameters?.url ?? '')?.[0];
          if (!credential || !route) continue;
          const required = scopeFor(node.parameters.method ?? 'GET', route);
          assert.ok(required, `${credential} calls ${route}, which no agent token can reach`);
          for (const scope of required) (needs[credential] ??= new Set()).add(scope);
        }
      }
      assert.ok(Object.keys(needs).length >= 5, 'the five n8n roles were found in the workflows');

      const jobHunt = TOKEN_PRESETS.find((p) => p.id === 'job-hunt');
      for (const [credential, scopes] of Object.entries(needs)) {
        const id = `n8n-${credential.replace(/^Portfolio /, '').toLowerCase()}`;
        const preset = TOKEN_PRESETS.find((p) => p.id === id);
        assert.ok(preset, `the n8n credential ${credential} has no preset called ${id}`);
        assert.deepEqual([...preset.scopes].sort(), [...scopes].sort(), `${id} holds exactly what its workflow requests`);
        for (const scope of scopes) assert.ok(jobHunt.scopes.includes(scope), `job-hunt covers ${credential}'s ${scope}`);
      }
    } else {
      console.log('agents: docs/n8n not found, the n8n role presets were not checked');
    }

    const snippet = Object.fromEntries(secretSnippets('https://site.test/', 'pfa_abc').map((s) => [s.id, s.text]));
    assert.equal(snippet.env, 'PORTFOLIO_TOKEN=pfa_abc');
    assert.equal(snippet.export, "export PORTFOLIO_TOKEN='pfa_abc'");
    assert.equal(snippet.n8n, 'Bearer pfa_abc', 'n8n takes the header value, scheme included');
    assert.equal(
      snippet.curl,
      'curl -s https://site.test/api/admin/content -H "Authorization: Bearer pfa_abc"',
      'the origin is used once, trailing slash and all',
    );
  }

  /* ---------------------------------------------------------------------- */
  /* scope sanitising                                                        */
  /* ---------------------------------------------------------------------- */
  {
    assert.deepEqual(sanitiseScopes(['content:read', 'content:read']), ['content:read'], 'duplicates collapse');
    assert.deepEqual(sanitiseScopes(['content:read', 'admin:*']), ['content:read'], 'an invented scope is dropped');
    assert.deepEqual(sanitiseScopes('content:read'), [], 'a bare string is not a scope list');
    assert.deepEqual(sanitiseScopes([{ id: 'content:read' }]), [], 'an object is not a scope');
    assert.deepEqual(sanitiseScopes(null), [], 'null yields nothing');

    /* The wildcard. It is stored as itself rather than expanded, which is the
       entire point — an expanded list is a snapshot of today's vocabulary, and
       a token minted as "everything" would quietly stop meaning everything the
       next time a scope is added. */
    assert.deepEqual(sanitiseScopes([ALL_SCOPES]), [ALL_SCOPES], 'the wildcard survives sanitising');
    assert.deepEqual(
      sanitiseScopes([ALL_SCOPES, 'content:read']),
      [ALL_SCOPES],
      'the wildcard subsumes anything ticked beside it',
    );
    assert.ok(!EVERY_SCOPE_ID.includes(ALL_SCOPES), 'the wildcard is not itself a scope in the vocabulary');
  }

  /* ---------------------------------------------------------------------- */
  /* the wildcard grant                                                      */
  /* ---------------------------------------------------------------------- */
  {
    assert.equal(grants([ALL_SCOPES], 'content:read'), true, 'the wildcard satisfies a known scope');
    assert.equal(
      grants([ALL_SCOPES], 'a:scope:invented:next:year'),
      true,
      'the wildcard satisfies a scope that did not exist when the token was minted — the inheritance this exists for',
    );
    assert.equal(grants(['content:read'], 'publish'), false, 'a named scope still grants only itself');
    assert.equal(grants([], 'content:read'), false, 'an empty grant list grants nothing');
    for (const id of EVERY_SCOPE_ID) {
      assert.equal(grants([ALL_SCOPES], id), true, `the wildcard covers ${id}`);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* the bearer exemption in sameOriginOk                                    */
  /* ---------------------------------------------------------------------- */
  {
    const req = (headers) => new Request('https://site.test/api/admin/content', { method: 'PUT', headers });

    assert.equal(sameOriginOk(req({})), true, 'no Origin is allowed, as before');
    assert.equal(
      sameOriginOk(req({ origin: 'https://evil.test', host: 'site.test' })),
      false,
      'a foreign origin is still refused',
    );
    assert.equal(
      sameOriginOk(req({ origin: 'https://evil.test', host: 'site.test', authorization: 'Bearer pfa_x' })),
      true,
      'a bearer with no cookie is not an ambient credential',
    );
    // The half that matters: a page riding the session cookie must not buy its
    // way past the origin check by adding an Authorization header.
    assert.equal(
      sameOriginOk(
        req({
          origin: 'https://evil.test',
          host: 'site.test',
          authorization: 'Bearer pfa_x',
          cookie: '__Host-pf_session=abc',
        }),
      ),
      false,
      'a bearer alongside a cookie does NOT skip the origin check',
    );
  }

  /* ---------------------------------------------------------------------- */
  /* lifecycle                                                               */
  /* ---------------------------------------------------------------------- */
  {
    const { token, record } = await createAgentToken({
      label: 'test',
      scopes: ['content:read', 'content:write'],
      expiresInDays: 7,
      note: '',
    });

    assert.ok(token.startsWith('pfa_'), 'the secret carries its prefix');
    assert.ok(token.length > 40, 'the secret is long enough to be unguessable');
    assert.ok(record.expiresAt, 'a token always expires');
    assert.ok(!Object.values(record).includes(token), 'the secret is not stored on the record');

    assert.equal((await verifyAgentToken(token)).status, 'ok');
    assert.equal((await verifyAgentToken('pfa_nope')).status, 'unknown', 'an unknown secret is unknown');
    assert.equal((await verifyAgentToken(token.slice(4))).status, 'unknown', 'the prefix is required');
    assert.equal((await verifyAgentToken(`${token}x`)).status, 'unknown', 'a mutated secret does not match');

    // The listing feeds the dashboard, so it must not carry the verifier.
    const listed = await listAgentTokens();
    assert.ok(listed.some((t) => t.id === record.id), 'the token is listed');

    await revokeAgentToken(record.id);
    assert.equal((await verifyAgentToken(token)).status, 'revoked', 'revoking takes effect immediately');

    await deleteAgentToken(record.id);
    assert.equal((await verifyAgentToken(token)).status, 'unknown', 'a deleted token is gone');
  }

  /* --- expiry is clamped, never unbounded ---------------------------------- */
  {
    const { record } = await createAgentToken({ label: 'long', scopes: ['content:read'], expiresInDays: 3650, note: '' });
    const days = (new Date(record.expiresAt).getTime() - Date.now()) / 86_400_000;
    assert.ok(days <= MAX_TTL_DAYS + 0.01, `a ten-year request is clamped to ${MAX_TTL_DAYS} days, got ${days}`);
    await deleteAgentToken(record.id);
  }

  /* ---------------------------------------------------------------------- */
  /* standing: the owner's decision that a token stays                       */
  /* ---------------------------------------------------------------------- */
  {
    const D = 86_400_000;
    const t0 = Date.parse('2026-01-01T00:00:00Z');
    const rec = (days, extra = {}) => ({
      createdAt: new Date(t0).toISOString(),
      expiresAt: new Date(t0 + days * D).toISOString(),
      ttlDays: days,
      ...extra,
    });
    const day = (iso) => Math.round((Date.parse(iso) - t0) / D);

    /* Used on day 170 with a 90 day lifetime. A normal token meets the ceiling,
       180 days from creation. A standing token has none. */
    assert.equal(day(slidExpiry(rec(90), t0 + 170 * D)), 180, 'a normal token is still held to the ceiling');
    assert.equal(day(slidExpiry(rec(90, { standing: false }), t0 + 170 * D)), 180, 'standing: false is not standing');
    assert.equal(day(slidExpiry(rec(90, { standing: true }), t0 + 170 * D)), 260, 'a standing token slides past it');
    assert.equal(day(slidExpiry(rec(90, { standing: true }), t0 + 400 * D)), 490, 'and keeps sliding a year on');
    for (const standing of [true, false]) {
      const far = { ...rec(90, { standing }), expiresAt: new Date(t0 + 175 * D).toISOString() };
      assert.ok(day(slidExpiry(far, t0 + D)) >= 175, `a use never pulls expiry earlier (standing: ${standing})`);
    }

    /* The record outlives its expiry by a week, or a month when standing: the
       window in which Refresh can still reach a token that lapsed. */
    const inDays = (n) => new Date(Date.now() + n * D).toISOString();
    const kept = (record) => Math.round(ttlSeconds(record) / 86_400);
    assert.equal(kept({ expiresAt: inDays(1) }), 8, 'a normal record is kept a week past its expiry');
    assert.equal(kept({ expiresAt: inDays(1), standing: true }), 31, 'a standing record a month');
    assert.equal(kept({ expiresAt: inDays(-10) }), 0, 'ten days after it lapsed a normal record is gone');
    assert.equal(kept({ expiresAt: inDays(-10), standing: true }), 20, 'a standing one is still there to refresh');

    /* The same through the real guard and store: a token 170 days old with ten
       days to run. Used once, the normal one stays where the ceiling put it and
       the standing one is pushed a full lifetime out. */
    const aged = async (standing) => {
      const { token, record } = await createAgentToken({
        label: `aged ${standing}`,
        scopes: ['content:read'],
        expiresInDays: 90,
        note: '',
        standing,
      });
      const old = { ...record, createdAt: new Date(Date.now() - 170 * D).toISOString(), expiresAt: inDays(10) };
      await getStore().set(KEYS.agentToken(record.hash), old, 3600);
      const used = await requireAdmin(
        new Request('https://site.test/api/admin/content', { headers: { authorization: `Bearer ${token}` } }),
      );
      assert.ok(!('error' in used), 'the aged token is accepted');
      const left = (Date.parse((await verifyAgentToken(token)).token.expiresAt) - Date.now()) / D;
      await deleteAgentToken(record.id);
      return left;
    };
    const normalLeft = await aged(false);
    const standingLeft = await aged(true);
    assert.ok(normalLeft < 11, `a normal token at its ceiling does not slide: ${normalLeft} days left`);
    assert.ok(standingLeft > 89, `a standing token does: ${standingLeft} days left`);
  }

  /* ---------------------------------------------------------------------- */
  /* minting: standing, and replacing by label                               */
  /* ---------------------------------------------------------------------- */
  {
    const D = 86_400_000;
    const { GET: list, POST: mint, PATCH: edit } = await import(url('../src/pages/api/admin/agents.ts'));
    const session = await createSession();
    const asOwner = (handler, method, body) =>
      handler({
        request: new Request('https://site.test/api/admin/agents', {
          method,
          headers: { cookie: session.cookie.split(';')[0], 'x-csrf-token': session.csrf },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      });
    const minted = [];
    const mintAs = async (label, extra = {}) => {
      const body = await (await asOwner(mint, 'POST', { label, scopes: ['content:read'], ...extra })).json();
      minted.push(body.record.id);
      return body;
    };
    const state = async (m) => (await verifyAgentToken(m.token)).status;

    // A body without the new fields mints exactly what it always did.
    const plain = await mintAs('plain');
    assert.equal(plain.record.standing, undefined, 'a token is not standing unless asked');
    assert.equal(plain.record.ttlDays, 7, 'and keeps the week it always defaulted to');
    assert.equal(plain.replaced, 0, 'and replaces nothing');
    assert.equal((await mintAs('truthy', { standing: 'yes' })).record.standing, undefined, 'only a real true is believed');

    // Asked for, stored, and a blank lifetime becomes the longest there is.
    const first = await mintAs('claude', { standing: true });
    assert.equal(first.record.standing, true, 'standing is stored');
    assert.equal(first.record.ttlDays, STANDING_TTL_DAYS, 'a blank lifetime on a standing token is the maximum');
    assert.equal((await mintAs('short', { standing: true, expiresInDays: 30 })).record.ttlDays, 30, 'a named one is kept');
    assert.ok(!('hash' in first.record), 'the verifier is not in the response');

    /* Replacing is by exact label. A longer label that starts the same and the
       same letters in another case are different labels. */
    const near = await mintAs('claude-2', { standing: true });
    const cased = await mintAs('Claude', { standing: true });
    const second = await mintAs('claude', { standing: true, replaceLabel: true });
    assert.equal(second.replaced, 1, 'one live token carried that label');
    assert.equal(await state(first), 'revoked', 'and it is revoked');
    for (const [what, kept] of [
      ['a label that merely starts the same', near],
      ['the same letters in another case', cased],
      ['a token with nothing in common', plain],
      ['the replacement itself', second],
    ]) {
      assert.equal(await state(kept), 'ok', `${what} is left alone`);
    }

    // Opt in only: the same label again without asking revokes nothing.
    const third = await mintAs('claude', { standing: true });
    assert.equal(third.replaced, 0);
    assert.equal(await state(second), 'ok', 'a mint that did not ask leaves the earlier token live');

    // Both live ones go, and the one revoked already is not counted a second time.
    const fourth = await mintAs('claude', { replaceLabel: true });
    assert.equal(fourth.replaced, 2, 'two were live under that label');
    assert.equal(await state(second), 'revoked');
    assert.equal(await state(third), 'revoked');
    assert.equal(await state(fourth), 'ok');

    // By id: that one goes, and its namesake (another checkout's token) stays.
    const mine = await mintAs('claude');
    const swapped = await mintAs('claude', { replaceId: mine.record.id });
    assert.equal(swapped.replaced, 1);
    assert.equal(await state(mine), 'revoked');
    assert.equal(await state(fourth), 'ok', 'same label, not named, left alone');

    // The list says which are standing, with a real boolean, and still no verifier.
    const listing = await (await asOwner(list, 'GET')).json();
    const row = (m) => listing.tokens.find((t) => t.id === m.record.id);
    assert.equal(row(near).standing, true);
    assert.equal(row(plain).standing, false, 'false, not missing, for one that is not');
    assert.ok(listing.tokens.every((t) => !('hash' in t)), 'the list never carries a verifier');
    assert.equal(listing.standingTtlDays, STANDING_TTL_DAYS);

    /* Refresh reaches a standing token that lapsed ten days ago, which is past
       the week a normal record would have been kept. */
    const lapsed = await mintAs('lapsed', { standing: true, expiresInDays: 30 });
    const stored = (await listAgentTokens()).find((t) => t.id === lapsed.record.id);
    const past = new Date(Date.now() - 10 * D).toISOString();
    await getStore().set(KEYS.agentToken(stored.hash), { ...stored, expiresAt: past }, ttlSeconds({ expiresAt: past, standing: true }));
    assert.equal(await state(lapsed), 'expired', 'it has lapsed');
    const refreshed = await asOwner(edit, 'PATCH', { id: lapsed.record.id, action: 'refresh' });
    assert.equal(refreshed.status, 200, 'Refresh still reaches it');
    assert.equal(await state(lapsed), 'ok', 'and it works again on the same secret');

    /* The escalation boundary, for the one property that matters here: an agent
       cannot grant itself `standing`, or mint at all, whatever it holds. */
    const wild = await createAgentToken({ label: 'wild', scopes: [ALL_SCOPES], expiresInDays: 1, note: '' });
    const sneaky = JSON.stringify({ label: 'sneaky', scopes: [ALL_SCOPES], standing: true });
    for (const method of ['POST', 'PATCH']) {
      const refused = await requireAdmin(
        new Request('https://site.test/api/admin/agents', { method, headers: { authorization: `Bearer ${wild.token}` }, body: sneaky }),
      );
      assert.ok('error' in refused && refused.error.status === 403, `${method} is refused to a wildcard token at the guard`);
    }
    const direct = await mint({
      request: new Request('https://site.test/api/admin/agents', { method: 'POST', headers: { authorization: `Bearer ${wild.token}` }, body: sneaky }),
    });
    assert.equal(direct.status, 403, 'the route itself will not mint for a bearer either');
    assert.ok(!(await listAgentTokens()).some((t) => t.label === 'sneaky'), 'and nothing was minted');

    for (const id of [...minted, wild.record.id]) await deleteAgentToken(id);
  }

  /* ---------------------------------------------------------------------- */
  /* whoami                                                                  */
  /* ---------------------------------------------------------------------- */
  {
    const { GET: whoamiRoute } = await import(url('../src/pages/api/admin/whoami.ts'));
    const ask = (headers = {}) => whoamiRoute({ request: new Request('https://site.test/api/admin/whoami', { headers }) });
    const as = (secret) => ask({ authorization: `Bearer ${secret}` });

    // Listed with an empty list, which is not the same as absent: absent is refused.
    assert.deepEqual(scopeFor('GET', '/api/admin/whoami'), [], 'it asks for no scope');
    assert.deepEqual(scopeFor('GET', '/api/admin/whoami/'), [], 'on a trailing slash too');
    assert.equal(scopeFor('POST', '/api/admin/whoami'), null, 'and only the read is open');

    // A token whose one scope has nothing to do with it is answered anyway.
    const narrow = await createAgentToken({ label: 'narrow', scopes: ['repos'], expiresInDays: 30, note: '' });
    const res = await as(narrow.token);
    assert.equal(res.status, 200, 'any live token may ask, whatever it holds');
    const me = await res.json();
    assert.deepEqual(
      Object.keys(me).sort(),
      ['daysLeft', 'expiresAt', 'id', 'kind', 'label', 'ok', 'scopes', 'standing', 'status'],
      'the answer is exactly these fields',
    );
    assert.deepEqual(
      { ...me, expiresAt: typeof me.expiresAt },
      { ok: true, kind: 'agent', id: narrow.record.id, label: 'narrow', scopes: ['repos'], standing: false, status: 'active', expiresAt: 'string', daysLeft: 30 },
    );
    const said = JSON.stringify(me);
    assert.ok(!said.includes(narrow.token) && !said.includes(narrow.record.hash), 'neither the secret nor its hash is in it');
    const denied = await requireAdmin(
      new Request('https://site.test/api/admin/content', { headers: { authorization: `Bearer ${narrow.token}` } }),
    );
    assert.equal(denied.error.status, 403, 'the same token is still refused a real route: whoami is the exception');

    const keeper = await createAgentToken({ label: 'keeper', scopes: ['jobs'], expiresInDays: 90, note: '', standing: true });
    const keeperMe = await (await as(keeper.token)).json();
    assert.equal(keeperMe.standing, true, 'a standing token says so');
    assert.equal(keeperMe.daysLeft, 90);

    // A dashboard session is answered too, as the whole of the API with no label of its own.
    const cookie = (await createSession()).cookie.split(';')[0];
    const sessionMe = await (await ask({ cookie })).json();
    assert.deepEqual(
      { ...sessionMe, expiresAt: typeof sessionMe.expiresAt },
      { ok: true, kind: 'session', scopes: [ALL_SCOPES], standing: false, status: 'active', expiresAt: 'string', daysLeft: 0 },
    );

    /* Not an oracle. A revoked secret, a lapsed one and an invented one get the
       same answer as each other, so asking cannot tell a real record from a guess. */
    const revoked = await createAgentToken({ label: 'revoked', scopes: ['repos'], expiresInDays: 1, note: '' });
    await revokeAgentToken(revoked.record.id);
    const lapsed = await createAgentToken({ label: 'lapsed', scopes: ['repos'], expiresInDays: 1, note: '' });
    await getStore().set(
      KEYS.agentToken(lapsed.record.hash),
      { ...lapsed.record, expiresAt: new Date(Date.now() - 1000).toISOString() },
      3600,
    );
    const answers = [];
    for (const secret of [revoked.token, lapsed.token, 'pfa_never_issued', 'not-even-a-token']) {
      const refused = await as(secret);
      assert.equal(refused.status, 401, 'a token that is not live is a 401');
      answers.push(JSON.stringify(await refused.json()));
    }
    assert.equal(new Set(answers).size, 1, 'revoked, lapsed and invented read the same');
    assert.equal((await ask()).status, 401, 'no credential at all is a 401 too');

    assert.ok(
      (await readAgentLog()).some((e) => e.path === '/api/admin/whoami' && e.outcome === 'allowed'),
      'it is written to the audit log like any other call',
    );
    for (const { record } of [narrow, keeper, revoked, lapsed]) await deleteAgentToken(record.id);
  }

  /* ---------------------------------------------------------------------- */
  /* the guard, end to end                                                   */
  /* ---------------------------------------------------------------------- */
  {
    const { token, record } = await createAgentToken({
      label: 'reader',
      scopes: ['content:read'],
      expiresInDays: 1,
      note: '',
    });

    const call = (method, path, headers = {}) =>
      requireAdmin(
        new Request(`https://site.test${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, ...headers },
        }),
      );

    // Held scope, no CSRF token anywhere in sight.
    const allowed = await call('GET', '/api/admin/content');
    assert.ok(!('error' in allowed), 'a held scope is allowed');
    assert.equal(allowed.kind, 'agent', 'the caller is identified as an agent');
    assert.equal(allowed.tokenId, record.id);

    // A write with a read-only token.
    const denied = await call('PUT', '/api/admin/content');
    assert.ok('error' in denied, 'a missing scope is refused');
    assert.equal(denied.error.status, 403);

    // The private record, which this token was never given.
    const privateDenied = await call('GET', '/api/admin/private');
    assert.equal(privateDenied.error.status, 403, 'the private record needs its own scope');

    // The escalation boundary, through the real guard rather than the table.
    for (const path of ['/api/admin/backup', '/api/admin/tokens', '/api/admin/agents']) {
      const result = await call('GET', path);
      assert.ok('error' in result, `${path} is refused`);
      assert.equal(result.error.status, 403, `${path} is refused with 403`);
    }

    // No credential at all is 401, not 403 — the distinction the client needs.
    const anonymous = await requireAdmin(new Request('https://site.test/api/admin/content'));
    assert.ok('error' in anonymous && anonymous.error.status === 401, 'no credential is 401');

    // A garbage bearer must not fall through to the cookie path and read as
    // anonymous-but-fine; it is a presented credential that failed.
    const bogus = await requireAdmin(
      new Request('https://site.test/api/admin/content', { headers: { authorization: 'Bearer pfa_wrong' } }),
    );
    assert.ok('error' in bogus && bogus.error.status === 401, 'an invalid bearer is 401');

    /* Every refusal the guard can issue says what to do next, so a failing
       script does not send anyone to the source. The words are free to change;
       naming a command or a screen is not. */
    const said = async (refusal) => (await refusal.error.json()).error;
    const sessionCookie = (await createSession()).cookie.split(';')[0];
    const anonymousSaid = await said(anonymous);
    for (const [what, text] of [
      ['no credential', anonymousSaid],
      ['an invalid bearer', await said(bogus)],
      ['a missing scope', await said(denied)],
      ['a route no token reaches', await said(await call('GET', '/api/admin/backup'))],
      [
        'a session without its CSRF token',
        await said(
          await requireAdmin(
            new Request('https://site.test/api/admin/content', { method: 'PUT', headers: { cookie: sessionCookie } }),
          ),
        ),
      ],
    ]) {
      assert.match(text, /pnpm (agent-token|session)|Dashboard|\/dashboard/, `${what} must name its fix: ${text}`);
    }

    // The agent-token advice is only for routes that take one. The command queue
    // refuses every token, so pointing a caller at one there is a door that is shut.
    assert.match(anonymousSaid, /pnpm agent-token/, 'a route that takes a token says so');
    const queue = await requireAdmin(new Request('https://site.test/api/admin/commands', { method: 'PUT' }));
    assert.doesNotMatch(await said(queue), /agent-token/, 'a password-only route must not offer one');

    /* --- a token holding EVERY scope still cannot escalate ----------------- */
    const { token: superToken, record: superRecord } = await createAgentToken({
      label: 'everything',
      scopes: EVERY_SCOPE_ID,
      expiresInDays: 1,
      note: '',
    });

    for (const path of ['/api/admin/backup', '/api/admin/tokens', '/api/admin/agents']) {
      const result = await requireAdmin(
        new Request(`https://site.test${path}`, { headers: { authorization: `Bearer ${superToken}` } }),
      );
      assert.ok('error' in result, `${path} is refused even with every scope`);
      assert.equal(result.error.status, 403);
    }

    /* --- and neither can a WILDCARD token, which is the same claim about a
           grant that was never enumerated ------------------------------------ */
    const { token: starToken, record: starRecord } = await createAgentToken({
      label: 'wildcard',
      scopes: sanitiseScopes([ALL_SCOPES]),
      expiresInDays: 1,
      note: '',
    });

    assert.deepEqual(starRecord.scopes, [ALL_SCOPES], 'the record stores the decision, not its expansion');

    for (const path of ['/api/admin/backup', '/api/admin/tokens', '/api/admin/agents']) {
      const result = await requireAdmin(
        new Request(`https://site.test${path}`, { headers: { authorization: `Bearer ${starToken}` } }),
      );
      assert.ok('error' in result, `${path} is refused even with the wildcard`);
      assert.equal(result.error.status, 403, `${path} is refused with 403 for a wildcard token`);
    }

    // What it CAN do: every route in the table, without any of them being named
    // on the record.
    for (const [method, path] of [
      ['GET', '/api/admin/private'],
      ['PUT', '/api/admin/private'],
      ['POST', '/api/admin/generate'],
      ['PUT', '/api/admin/content?publish=1'],
    ]) {
      const result = await requireAdmin(
        new Request(`https://site.test${path}`, { method, headers: { authorization: `Bearer ${starToken}` } }),
      );
      assert.ok(!('error' in result), `${method} ${path} is allowed by the wildcard`);
    }

    await deleteAgentToken(starRecord.id);

    // Publishing is a scope a full token does hold, so this one succeeds — the
    // separation is only meaningful if it can be granted as well as withheld.
    const publishing = await requireAdmin(
      new Request('https://site.test/api/admin/content?publish=1', {
        method: 'PUT',
        headers: { authorization: `Bearer ${superToken}` },
      }),
    );
    assert.ok(!('error' in publishing), 'a token with publish may publish');

    // ...and a writer without it may not.
    const { token: writer, record: writerRecord } = await createAgentToken({
      label: 'writer',
      scopes: ['content:read', 'content:write'],
      expiresInDays: 1,
      note: '',
    });
    const blocked = await requireAdmin(
      new Request('https://site.test/api/admin/content?publish=1', {
        method: 'PUT',
        headers: { authorization: `Bearer ${writer}` },
      }),
    );
    assert.ok('error' in blocked && blocked.error.status === 403, 'content:write alone cannot publish');

    /* The disclosure this table exists to prevent, exercised through the guard:
       a token that can generate documents but was never given the private
       record must not be able to pull a CV carrying a phone number and a postal
       address out of `/api/admin/generate`. */
    const { token: docWriter, record: docRecord } = await createAgentToken({
      label: 'documents only',
      scopes: ['documents'],
      expiresInDays: 1,
      note: '',
    });
    for (const [method, path] of [
      ['POST', '/api/admin/generate'],
      ['POST', '/api/admin/translate'],
      ['GET', '/api/admin/overview'],
      /* The critique route reads the whole record to check a document's claims
         against it, so it ships one to the model exactly as `generate` does and
         carries that pair plus `jobs`. A route that discloses the record and is
         scoped only for documents is the failure this loop exists to catch. */
      ['POST', '/api/admin/critique'],
    ]) {
      const result = await requireAdmin(
        new Request(`https://site.test${path}`, { method, headers: { authorization: `Bearer ${docWriter}` } }),
      );
      assert.ok('error' in result, `${method} ${path} is refused without private:read`);
      assert.equal(result.error.status, 403);
    }

    /* `critique` needs three scopes and this token holds one. The refusal has to
       list both it lacks, in the message and in `missing`: a caller told about
       one, granted it, and refused on the next is being walked through the fix a
       round trip at a time. */
    const short = await requireAdmin(
      new Request('https://site.test/api/admin/critique', { method: 'POST', headers: { authorization: `Bearer ${docWriter}` } }),
    );
    const shortBody = await short.error.json();
    assert.deepEqual(shortBody.missing, ['private:read', 'jobs'], 'the body lists every missing scope');
    for (const scope of shortBody.missing) assert.ok(shortBody.error.includes(`"${scope}"`), `the message names ${scope}`);
    assert.ok(!shortBody.error.includes('"documents"'), 'a scope the token holds is not named as missing');
    await deleteAgentToken(docRecord.id);

    // Revocation is read per request, so it lands mid-session.
    await revokeAgentToken(record.id);
    const afterRevoke = await call('GET', '/api/admin/content');
    assert.ok('error' in afterRevoke && afterRevoke.error.status === 401, 'a revoked token stops working at once');

    /* --- amending scopes ---------------------------------------------------- */

    /* The convenience: a token that turns out to need one more scope is widened
       in place rather than reissued, so whatever holds the secret keeps working.
       The security property that has to survive it is that widening needs the
       password, and that is structural rather than checked here: the boundary
       loop above already asserts `/api/admin/agents` refuses this token, and a
       wildcard one, at the guard. What follows checks the store function. */
    {
      const { token: narrow, record: narrowRec } = await createAgentToken({
        label: 'narrow',
        scopes: ['content:read'],
        expiresInDays: 1,
        note: '',
      });
      const callNarrow = (method, path) =>
        requireAdmin(
          new Request(`https://site.test${path}`, {
            method,
            headers: { authorization: `Bearer ${narrow}` },
          }),
        );

      const before = await callNarrow('PUT', '/api/admin/content');
      assert.ok('error' in before && before.error.status === 403, 'a read-only token cannot write first');

      const amended = await amendAgentTokenScopes(narrowRec.id, ['content:read', 'content:write']);
      assert.ok(amended.ok, 'a live token is re-scoped');
      assert.deepEqual(amended.from, ['content:read'], 'and reports what it held before');

      const after = await callNarrow('PUT', '/api/admin/content');
      assert.ok(!('error' in after), 'the same secret now passes the scope check, unreissued');

      // Revocation is terminal. An edit that could undo it is not a revocation.
      await revokeAgentToken(narrowRec.id);
      const onRevoked = await amendAgentTokenScopes(narrowRec.id, ['content:read']);
      assert.equal(onRevoked.ok, false, 'a revoked token cannot be re-scoped back to life');
      assert.equal(onRevoked.reason, 'revoked');

      assert.equal(
        (await amendAgentTokenScopes('no-such-id', ['content:read'])).reason,
        'missing',
        'an unknown id is a miss, not a crash',
      );

      await deleteAgentToken(narrowRec.id);
    }

    /* --- the audit trail ---------------------------------------------------- */
    const log = await readAgentLog();
    assert.ok(log.length > 0, 'requests are written down');
    assert.ok(
      log.some((e) => e.outcome === 'denied' && e.path === '/api/admin/backup'),
      'a refusal at the escalation boundary is recorded',
    );
    assert.ok(log.some((e) => e.outcome === 'allowed'), 'an allowed request is recorded');
    assert.ok(log.some((e) => e.outcome === 'revoked'), 'use of a revoked token is recorded');
    assert.ok(
      log.every((e) => !JSON.stringify(e).includes(token) && !JSON.stringify(e).includes(superToken)),
      'no secret is ever written to the log',
    );

    await deleteAgentToken(record.id);
    await deleteAgentToken(superRecord.id);
    await deleteAgentToken(writerRecord.id);
  }

  /* ---------------------------------------------------------------------- */
  /* the command-line scripts' credential loader                             */
  /* ---------------------------------------------------------------------- */
  {
    /* It reads `.env` and `JOB/session.env` from the working directory and loads
       `.env` into `process.env`, so this runs in a directory of its own and puts
       the environment back after, whatever the real `.env` held at the top. */
    const keys = ['PORTFOLIO_TOKEN', 'PORTFOLIO_URL', 'BASE', 'COOKIE', 'CSRF'];
    const kept = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    const dir = mkdtempSync(join(tmpdir(), 'portfolio-creds-'));
    const setup = ({ dotenv, sessionFile, env } = {}) => {
      rmSync('.env', { force: true });
      rmSync('JOB', { recursive: true, force: true });
      for (const k of keys) delete process.env[k];
      if (dotenv) writeFileSync('.env', dotenv);
      if (sessionFile) {
        mkdirSync('JOB');
        writeFileSync('JOB/session.env', sessionFile);
      }
      Object.assign(process.env, env);
    };

    const server = createServer((req, res) => {
      if (req.url !== '/json') return res.writeHead(502).end('<html>bad gateway</html>');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, auth: req.headers.authorization, method: req.method }));
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');

    process.chdir(dir);
    try {
      setup();
      assert.throws(() => loadCredentials(), /pnpm agent-token[^]*pnpm session/, 'no credential names both commands');
      assert.throws(
        () => loadCredentials({ session: true }),
        (error) => /pnpm session/.test(error.message) && !/pnpm agent-token/.test(error.message),
        'a route that takes no token does not send anyone to mint one',
      );

      setup({ sessionFile: 'COOKIE=c1\r\nCSRF=x1\nBASE=http://example.test:1\n' });
      let got = loadCredentials();
      assert.equal(got.headers.Cookie, 'c1', 'the session file is read, CRLF and all');
      assert.equal(got.headers['X-CSRF-Token'], 'x1');
      assert.equal(got.base, 'http://example.test:1', 'BASE comes from the session file');

      setup({ env: { PORTFOLIO_TOKEN: 'pfa_t', COOKIE: 'c', CSRF: 'x' } });
      got = loadCredentials();
      assert.equal(got.headers.Authorization, 'Bearer pfa_t', 'a token is preferred to a session');
      assert.equal(got.base, 'http://localhost:4333', 'the default is the dev server port, not 4321');
      assert.equal(loadCredentials({ session: true }).headers.Cookie, 'c', 'a session-only route ignores the token');
      assert.equal(loadCredentials({ base: 'http://x.test' }).base, 'http://x.test', 'a --url flag wins');

      setup({
        dotenv: 'PORTFOLIO_TOKEN="pfa_file"\nPORTFOLIO_URL=http://site.test:2\n',
        sessionFile: 'BASE=http://example.test:1\n',
        env: { PORTFOLIO_TOKEN: 'pfa_env' },
      });
      got = loadCredentials();
      assert.equal(got.headers.Authorization, 'Bearer pfa_env', 'the real environment beats .env');
      assert.equal(got.base, 'http://site.test:2', 'PORTFOLIO_URL beats BASE');
      setup({ dotenv: 'PORTFOLIO_TOKEN="pfa_file"\n' });
      assert.equal(loadCredentials().headers.Authorization, 'Bearer pfa_file', '.env supplies the token');
      assert.equal(envToken(), 'pfa_file', 'envToken reads it the same way');
      setup({ dotenv: 'PORTFOLIO_TOKEN="pfa_file"\n', env: { PORTFOLIO_TOKEN: 'pfa_env' } });
      assert.equal(envToken(), 'pfa_env', 'and the real environment still wins');
      setup({ sessionFile: 'COOKIE=c\nCSRF=x\n' });
      assert.equal(envToken(), undefined, 'a session is not a token: no token is an answer, not a throw');
      setup({ sessionFile: 'COOKIE=from-file\nCSRF=x\n', env: { COOKIE: 'from-env' } });
      assert.equal(loadCredentials().headers.Cookie, 'from-env', 'the environment beats the session file');

      /* The client the scripts share: JSON back as parsed, anything else and a
         dead server as `{ ok: false, error }` rather than a throw, so one failed
         call costs one job and not the batch. */
      const base = `http://127.0.0.1:${server.address().port}`;
      setup({ env: { PORTFOLIO_TOKEN: 'pfa_t', PORTFOLIO_URL: base } });
      const api = apiClient();
      assert.deepEqual(await api('/json', { method: 'POST' }), { ok: true, auth: 'Bearer pfa_t', method: 'POST' });
      const html = await api('/anything');
      assert.ok(html.ok === false && /^502 /.test(html.error), 'a non-JSON answer is reported with its status');
      server.closeAllConnections();
      server.close();
      const down = await api('/json');
      assert.ok(down.ok === false && /Could not reach/.test(down.error), 'a dead server is an error value, not a throw');
    } finally {
      process.chdir(scratch);
      for (const k of keys) {
        if (kept[k] === undefined) delete process.env[k];
        else process.env[k] = kept[k];
      }
      rmSync(dir, { recursive: true, force: true });
      server.close();
    }
  }

  /* ---------------------------------------------------------------------- */
  /* `pnpm agent-token`: the decision, and the script itself                 */
  /* ---------------------------------------------------------------------- */
  {
    const { decideEnsure, defaultScopes } = await import(url('./lib/ensure-agent.mjs'));
    const { TOKEN_PRESETS } = await import(url('../src/lib/token-presets.ts'));

    /* One list, read from the table the dashboard's picker reads. Listed again
       in the script it would drift, and this is what would say so. */
    const defaults = await defaultScopes();
    const preset = (id) => TOKEN_PRESETS.find((p) => p.id === id).scopes;
    assert.deepEqual(
      [...defaults].sort(),
      [...new Set([...preset('copy-edit'), ...preset('job-hunt')])].sort(),
      'the default scopes are the copy-edit and job-hunt presets together',
    );
    for (const scope of defaults) assert.ok(EVERY_SCOPE_ID.includes(scope), `${scope} is a real scope`);

    /* --- the decision --------------------------------------------------- */
    const body = (extra = {}) => ({
      ok: true,
      kind: 'agent',
      status: 'active',
      scopes: ['content:read', 'jobs'],
      standing: false,
      daysLeft: 60,
      ...extra,
    });
    const want = ['content:read', 'jobs'];
    const decide = (whoamiBody, wantScopes = want) => decideEnsure({ whoami: whoamiBody, wantScopes });

    assert.equal(decide(body()), 'ok', 'live, covers the request, two months left');
    assert.equal(decide(body({ daysLeft: 30 })), 'ok', 'a month left is enough');
    assert.equal(decide(body({ daysLeft: 29 })), 'remint', 'less, and it is replaced');
    assert.equal(decide(body({ daysLeft: 2, standing: true })), 'ok', 'a standing token renews, so days left do not matter');
    assert.equal(decide(body({ scopes: ['*'] })), 'ok', 'the wildcard covers everything');
    assert.equal(decide(body({ scopes: ['content:read', 'jobs', 'repos'] })), 'ok', 'holding more than asked is fine');
    assert.equal(decide(body({ scopes: ['content:read'] })), 'widen', 'short of a scope: add it in place');
    assert.equal(decide(body({ scopes: ['content:read'], standing: true, daysLeft: 3 })), 'widen', 'standing and short');
    assert.equal(
      decide(body({ scopes: ['content:read'], daysLeft: 5 })),
      'remint',
      'short of a scope and about to lapse: replaced, not widened',
    );
    assert.equal(decide(null), 'remint', 'no token at all');
    assert.equal(decide({ ok: false, http: 401, error: 'Invalid, expired or revoked' }), 'remint', 'a token turned away');
    assert.equal(decide(body({ status: 'expired' })), 'remint', 'a status other than active is not ok');
    assert.equal(decide(body(), []), 'ok', 'asking for nothing is met');
    assert.equal(decideEnsure({ whoami: body({ daysLeft: 10 }), wantScopes: want, minDaysLeft: 5 }), 'ok', 'the minimum is a parameter');

    /* --- the helper ----------------------------------------------------- */
    const calls = [];
    let reply = null; // what whoami says; null is a refusal
    const stub = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const call = { method: req.method, path: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined };
      calls.push(call);
      const send = (status, payload, headers = {}) =>
        res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(payload));
      if (call.path === '/api/admin/whoami') {
        if (typeof reply === 'number') return send(reply, { ok: false, error: 'try later' });
        return reply ? send(200, { ok: true, ...reply }) : send(401, { ok: false, error: 'Invalid, expired or revoked agent token.' });
      }
      if (call.path === '/api/auth/login') return send(200, { ok: true, csrf: 'csrf-secret' }, { 'set-cookie': '__Host-pf_session=cookie-secret; Path=/' });
      if (call.path === '/api/auth/session') return send(200, { ok: true, expiresAt: 4_000_000_000 });
      if (call.path === '/api/admin/agents' && call.method === 'POST') {
        return send(200, { ok: true, token: 'pfa_brand_new', replaced: 1, record: { ...call.body, expiresAt: '2030-01-01T00:00:00.000Z' } });
      }
      if (call.path === '/api/admin/agents' && call.method === 'PATCH') return send(200, { ok: true, record: { scopes: call.body.scopes } });
      send(404, { ok: false, error: 'no such route' });
    }).listen(0, '127.0.0.1');
    await once(stub, 'listening');
    const base = `http://127.0.0.1:${stub.address().port}`;
    const dead = createServer().listen(0, '127.0.0.1');
    await once(dead, 'listening');
    const deadBase = `http://127.0.0.1:${dead.address().port}`;
    dead.close();
    await once(dead, 'close');

    const live = (extra = {}) => ({
      kind: 'agent',
      id: 'tok1',
      label: 'claude',
      scopes: defaults,
      standing: true,
      status: 'active',
      expiresAt: '2030-01-01T00:00:00.000Z',
      daysLeft: 90,
      ...extra,
    });

    try {
      reply = live();
      assert.deepEqual(await whoami({ base, headers: { Authorization: 'Bearer pfa_x' } }), { ok: true, ...live() }, 'the body, as served');
      reply = null;
      assert.deepEqual(
        await whoami({ base, headers: {} }),
        { ok: false, http: 401, error: 'Invalid, expired or revoked agent token.' },
        'a refusal says which HTTP status, under a name the body does not use',
      );
      assert.equal((await whoami({ base: deadBase, headers: {} })).http, 0, 'a server that is down is http 0, not a throw');

      /* --- the script, against a server that only answers ---------------- */
      const cli = fileURLToPath(new URL('./session.mjs', import.meta.url));
      const startEnv = 'PORTFOLIO_TOKEN="pfa_old"\nKEEP=me\n';
      const run = async (flags, { dotenv = startEnv, url: server = base } = {}) => {
        const dir = mkdtempSync(join(tmpdir(), 'portfolio-cli-'));
        writeFileSync(join(dir, '.env'), dotenv);
        calls.length = 0;
        /* The real token and URL are in this process's environment, and a variable
           that is already set beats `.env`, so they have to be taken out. */
        const env = { ...process.env };
        for (const key of ['PORTFOLIO_TOKEN', 'PORTFOLIO_URL', 'BASE', 'COOKIE', 'CSRF']) delete env[key];
        const child = spawn(process.execPath, [cli, '--agent-token', '--url', server, ...flags], { cwd: dir, env, timeout: 30_000 });
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        // The password, for the runs that ask. A run that does not ask never reads it.
        child.stdin.on('error', () => {});
        child.stdin.end('hunter2\n');
        const [code] = await once(child, 'close');
        const result = { code, out, err, env: readFileSync(join(dir, '.env'), 'utf8'), calls: [...calls] };
        rmSync(dir, { recursive: true, force: true });
        return result;
      };
      const paths = (r) => r.calls.map((c) => `${c.method} ${c.path}`);
      const noSecrets = (r) => assert.ok(!/pfa_brand_new|cookie-secret|csrf-secret|hunter2/.test(r.out + r.err), 'no secret is printed');

      // A token that already works: one question, one line, and no password.
      reply = live();
      let r = await run([]);
      assert.equal(r.code, 0);
      assert.equal(r.out.trim(), 'already set up: claude, 90 days left');
      assert.equal(r.err.trim(), '', 'and nothing else is said');
      assert.deepEqual(paths(r), ['GET /api/admin/whoami'], 'it asked once and signed in to nothing');
      assert.equal(r.calls[0].auth, 'Bearer pfa_old', 'about the token that is in .env');
      assert.equal(r.env, startEnv, '.env is not touched');

      // --force replaces a token that passes.
      r = await run(['--force']);
      assert.equal(r.code, 0);
      assert.deepEqual(paths(r), ['GET /api/admin/whoami', 'POST /api/auth/login', 'GET /api/auth/session', 'POST /api/admin/agents']);
      assert.equal(r.env, 'PORTFOLIO_TOKEN="pfa_brand_new"\nKEEP=me\n', 'the line is replaced and the rest of .env stays');
      noSecrets(r);
      assert.equal(r.calls.at(-1).body.replaceId, 'tok1', 'and revokes exactly the one it replaces');

      // A token that is turned away: already dead, so there is nothing to revoke.
      reply = null;
      r = await run([]);
      assert.equal(r.code, 0);
      assert.equal(r.calls[1].body.password, 'hunter2', 'it signed in with what was typed');
      assert.deepEqual(r.calls.at(-1).body, { label: 'claude', scopes: defaults, expiresInDays: 90, standing: true });
      assert.match(r.out, /Minted "claude" \(standing\) with /);
      assert.match(r.out, /Revoked the token it replaces\./);
      noSecrets(r);

      // Every flag it takes.
      r = await run(['--label', 'work', '--scopes', 'content:read, jobs', '--days', '30', '--no-standing']);
      assert.deepEqual(r.calls.at(-1).body, { label: 'work', scopes: ['content:read', 'jobs'], expiresInDays: 30, standing: false });

      // Live but short of a scope: widened in place, nothing held is lost, the secret is left alone.
      reply = live({ scopes: ['repos', 'content:read'] });
      r = await run([]);
      const patch = r.calls.at(-1);
      assert.equal(patch.method, 'PATCH');
      assert.equal(patch.body.id, 'tok1');
      assert.equal(patch.body.action, 'scopes');
      assert.deepEqual([...patch.body.scopes].sort(), [...new Set(['repos', ...defaults])].sort(), 'held scopes stay and the missing ones are added');
      assert.ok(!paths(r).includes('POST /api/admin/agents'), 'nothing was minted');
      assert.equal(r.env, startEnv, 'so .env is as it was');
      assert.match(r.out, /Widened "claude"/);

      // About to lapse and not standing: replaced, even though it is also short of a scope.
      reply = live({ standing: false, daysLeft: 12, scopes: ['content:read'] });
      assert.equal((await run([])).calls.at(-1).method, 'POST', 'a token that will not last is not worth widening');

      // No token in .env at all: nothing to ask about, so straight to the sign-in.
      r = await run([], { dotenv: 'KEEP=me\n' });
      assert.ok(!paths(r).includes('GET /api/admin/whoami'));
      assert.equal(r.env, 'KEEP=me\nPORTFOLIO_TOKEN="pfa_brand_new"\n', 'the line is added');

      // Busy or broken is not dead: stop, ask for no password, revoke nothing.
      for (const status of [429, 500]) {
        reply = status;
        r = await run([]);
        assert.equal(r.code, 1);
        assert.deepEqual(paths(r), ['GET /api/admin/whoami']);
        assert.equal(r.env, startEnv);
      }

      // A server that is down is a reason to stop, before anybody is asked for a password.
      r = await run([], { url: deadBase });
      assert.equal(r.code, 1);
      assert.match(r.err, /Could not reach/);
      assert.equal(r.calls.length, 0);
    } finally {
      stub.closeAllConnections();
      stub.close();
    }
  }
} finally {
  process.chdir(origin);
  rmSync(scratch, { recursive: true, force: true });
}

console.log('agents: ok');
