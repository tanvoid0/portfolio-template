/**
 * Self-check for link redemption: view accounting, grant cookies and the
 * email verification codes. Uses the development file store, so it runs in a
 * scratch directory (it writes `.data/store.json` under the working directory).
 *
 *   node scripts/test-access.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

register('./ts-resolve.mjs', import.meta.url);

const cwd = process.cwd();
const scratch = await mkdtemp(join(tmpdir(), 'access-check-'));
process.chdir(scratch);

// Signing key for the grant cookie. Read at call time by lib/auth.
process.env.SESSION_SECRET = 'test-secret-not-used-anywhere-real';

const url = (p) => new URL(p, import.meta.url).href;
const { createToken, checkToken, consumeToken, revokeToken, appendAccessLog, readAccessLog } = await import(
  url('../src/lib/tokens.ts')
);
const { getStore, KEYS } = await import(url('../src/lib/store.ts'));
const { createGrantCookie, readGrantCookie, issueCode, checkCode, emailMatches } = await import(
  url('../src/lib/grant.ts')
);
const { sha256Hex } = await import(url('../src/lib/crypto.ts'));
const { createSession, getSession, SESSION_COOKIE } = await import(url('../src/lib/auth.ts'));
const { GRANT_COOKIE } = await import(url('../src/lib/grant.ts'));
const { readCookie, readJsonBody } = await import(url('../src/lib/http.ts'));

const base = {
  label: 'Test Agency',
  organisation: 'Test Ltd',
  scopes: ['contact'],
  expiresInDays: null,
  maxViews: null,
  note: '',
  recipientEmail: '',
  requireEmail: false,
};

/** Builds a Request carrying the cookie a Set-Cookie header just issued. */
const withCookie = (setCookie) => new Request('https://x/', { headers: { cookie: setCookie.split(';')[0] } });

/* --- a reload must not spend a view ------------------------------------- */
{
  const { token } = await createToken({ ...base, maxViews: 2 });

  assert.equal((await checkToken(token)).status, 'granted');
  assert.equal((await checkToken(token)).status, 'granted', 'checking must never consume');
  assert.equal((await checkToken(token)).token.views, 0, 'checking must not spend a view');

  assert.equal((await consumeToken(token)).token.views, 1);
  assert.equal((await consumeToken(token)).token.views, 2);
  assert.equal((await consumeToken(token)).status, 'exhausted', 'maxViews must be enforced');
}

/* --- grant cookie round trip -------------------------------------------- */
{
  const { token } = await createToken(base);
  const hash = await sha256Hex(token);

  const cookie = await createGrantCookie(hash, null);
  assert.match(cookie, /^__Host-pf_grant=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/, 'a link arrives cross-site from a mail client');
  assert.equal(await readGrantCookie(withCookie(cookie)), hash);

  // A tampered signature must not verify.
  const forged = cookie.replace(/=([^;]+)/, (_, v) => `=${v.slice(0, -2)}xy`);
  assert.equal(await readGrantCookie(withCookie(forged)), null, 'a forged cookie must be rejected');

  assert.equal(await readGrantCookie(new Request('https://x/')), null);
}

/* --- a grant never outlives its token ----------------------------------- */
{
  const soon = new Date(Date.now() + 60_000).toISOString();
  const cookie = await createGrantCookie('deadbeef', soon);
  const maxAge = Number(cookie.match(/Max-Age=(\d+)/)[1]);
  assert.ok(maxAge <= 60, `grant outlived its token: Max-Age=${maxAge}`);
}

/* --- revocation ends a session already in progress ---------------------- */
{
  const { token, record } = await createToken(base);
  const hash = await sha256Hex(token);
  const cookie = await createGrantCookie(hash, null);

  assert.equal(await readGrantCookie(withCookie(cookie)), hash);
  await revokeToken(record.id);

  // The cookie still verifies — the record behind it is what says no.
  const { checkTokenByHash } = await import(url('../src/lib/tokens.ts'));
  assert.equal((await checkTokenByHash(hash)).status, 'revoked');
}

/* --- verification codes -------------------------------------------------- */
{
  const { record } = await createToken({
    ...base,
    recipientEmail: 'Contact@Agency.com',
    requireEmail: true,
  });

  assert.equal(record.recipientEmail, 'contact@agency.com', 'addresses are stored normalised');
  assert.ok(emailMatches(' CONTACT@agency.com ', record.recipientEmail), 'matching ignores case and padding');
  assert.ok(!emailMatches('someone@else.com', record.recipientEmail));
  assert.ok(!emailMatches('anything', ''), 'an empty allowed address matches nothing');

  const code = await issueCode(record.id);
  assert.match(code, /^\d{6}$/);

  const wrong = code === '000000' ? '111111' : '000000';
  assert.equal(await checkCode(record.id, wrong), 'invalid');
  assert.equal(await checkCode(record.id, code), 'ok');
  assert.equal(await checkCode(record.id, code), 'expired', 'a correct code is single use');

  // Attempts are capped, and the cap is reached before the right code can help.
  const again = await issueCode(record.id);
  const other = again === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal(await checkCode(record.id, other), 'invalid');
  assert.equal(await checkCode(record.id, again), 'exhausted', 'the correct code stops working too');
  assert.equal(await checkCode(record.id, again), 'expired', 'and the record is gone');
}

/* --- GET /api/access reads the cookie, and only the cookie -------------- */
{
  const { GET } = await import(url('../src/pages/api/access.ts'));
  const { token, record } = await createToken({ ...base, maxViews: 3 });
  const hash = await sha256Hex(token);

  const anonymous = await GET({ request: new Request('https://x/api/access') });
  assert.equal(anonymous.status, 401, 'no cookie must not reach private data');

  const cookie = await createGrantCookie(hash, null);
  const request = withCookie(cookie);

  const first = await GET({ request });
  assert.equal(first.status, 200);
  const body = await first.json();
  assert.equal(body.ok, true);
  assert.equal(body.grant.label, 'Test Agency');
  assert.ok(body.data, 'a granted session returns the record');

  // The whole point of the cookie: reloading is free.
  await GET({ request });
  await GET({ request });
  assert.equal((await checkToken(token)).token.views, 0, 'reads must never spend a view');

  // A revoked link ends a session already open, and takes the cookie with it.
  await revokeToken(record.id);
  const after = await GET({ request });
  assert.equal(after.status, 403);
  assert.match(after.headers.get('set-cookie') ?? '', /Max-Age=0/, 'the dead session must be cleared');
}

/* --- POST /api/open is what spends a view ------------------------------- */
{
  const { POST } = await import(url('../src/pages/api/open.ts'));
  const { token } = await createToken({ ...base, maxViews: 1 });

  const open = (link) =>
    POST({
      request: new Request('https://x/api/open', {
        method: 'POST',
        body: new URLSearchParams({ link }),
      }),
    });

  const first = await open(token);
  assert.equal(first.status, 303);
  assert.equal(first.headers.get('location'), '/access');
  assert.match(first.headers.get('set-cookie') ?? '', /^__Host-pf_grant=/);
  assert.equal((await checkToken(token)).status, 'exhausted', 'one view means one opening');

  // A second attempt goes back to the link page rather than issuing a session.
  const second = await open(token);
  assert.equal(second.status, 303);
  assert.match(second.headers.get('location'), /^\/r\//);
  assert.equal(second.headers.get('set-cookie'), null, 'an exhausted link must issue no session');

  // Cross-site form posts are refused outright.
  const crossSite = await POST({
    request: new Request('https://x/api/open', {
      method: 'POST',
      headers: { origin: 'https://evil.example', host: 'x' },
      body: new URLSearchParams({ link: token }),
    }),
  });
  assert.equal(crossSite.status, 403);
}

/* --- POST /api/verify does not disclose the recipient ------------------- */
{
  const { POST } = await import(url('../src/pages/api/verify.ts'));
  const { token } = await createToken({
    ...base,
    recipientEmail: 'right@agency.com',
    requireEmail: true,
  });

  const post = (payload) =>
    POST({
      request: new Request('https://x/api/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    });

  // Mail is deliberately not configured here: a verified link must fail closed
  // rather than fall back to opening without a code.
  const closed = await post({ link: token, email: 'right@agency.com' });
  assert.equal(closed.status, 503, 'no mail configured must not downgrade to open access');

  // With credentials present, a wrong address gets the same answer a right one
  // would — sending is skipped, but nothing about it is observable.
  process.env.GMAIL_USER = 'nobody@example.com';
  process.env.GMAIL_APP_PASSWORD = 'not-a-real-app-password';

  const wrongAddress = await post({ link: token, email: 'someone@else.com' });
  assert.equal(wrongAddress.status, 200);
  assert.deepEqual(await wrongAddress.json(), { ok: true, sent: true }, 'a wrong address must look identical');

  // A code cannot be guessed into working, whatever the address.
  const guessed = await post({ link: token, email: 'someone@else.com', code: '123456' });
  assert.equal(guessed.status, 403);
  assert.match((await guessed.json()).error, /^That code is not correct or has expired/);
  assert.equal(guessed.headers.get('set-cookie'), null, 'a failed check must issue no session');

  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
}

/* --- whoever spent the last view still sees the record ------------------ */
{
  const { GET } = await import(url('../src/pages/api/access.ts'));
  const { token } = await createToken({ ...base, maxViews: 1 });
  assert.equal((await consumeToken(token)).status, 'granted');
  const cookie = await createGrantCookie(await sha256Hex(token), null);
  assert.equal((await GET({ request: withCookie(cookie) })).status, 200, 'a one view link must show one view');
}

/* --- a revoke that lands while a link is being opened stays ------------- */
{
  const { token, record } = await createToken({ ...base, maxViews: 5 });
  const [opened] = await Promise.all([consumeToken(token), revokeToken(record.id)]);
  assert.equal((await checkToken(token)).status, 'revoked', `opening (${opened.status}) must not undo a revoke`);
}

/* --- a link that asks for a code opens no other way ---------------------- */
{
  const { POST } = await import(url('../src/pages/api/open.ts'));
  const { token } = await createToken({ ...base, maxViews: 1, requireEmail: true, recipientEmail: 'right@agency.com' });

  const response = await POST({
    request: new Request('https://x/api/open', { method: 'POST', body: new URLSearchParams({ link: token }) }),
  });
  assert.equal(response.headers.get('set-cookie'), null, 'forwarding the link must not be enough');
  assert.equal(response.headers.get('location'), `/r/${token}`);
  assert.equal((await checkToken(token)).token.views, 0, 'a refusal spends no view');
  assert.equal((await consumeToken(token)).status, 'unverified');
  assert.equal((await consumeToken(token, { emailVerified: true })).status, 'granted');
}

/* --- simultaneous redemption must not overspend a view ------------------- */
{
  // The failure this covers: check-then-write. Both requests read "0 of 1 used"
  // before either writes, both consider themselves the first, and a one-view
  // link opens twice. The view has to be spent by the increment itself.
  const { token } = await createToken({ ...base, maxViews: 1 });

  const results = await Promise.all([consumeToken(token), consumeToken(token)]);
  const granted = results.filter((r) => r.status === 'granted');

  assert.equal(granted.length, 1, 'exactly one of two simultaneous redemptions may be granted');
  assert.equal(granted[0].token.views, 1);
  assert.equal(
    results.find((r) => r.status !== 'granted').status,
    'exhausted',
    'the loser of the race must be told the link is spent, not given an error',
  );

  // And the link stays shut afterwards.
  assert.equal((await checkToken(token)).status, 'exhausted');
}

/* --- a link issued before views moved to their own counter --------------- */
{
  const { token, record } = await createToken({ ...base, maxViews: 2 });

  // Rewrite the record the way the old code left it — count on the record, no
  // counter key — and check the next spend continues from there.
  const store = getStore();
  await store.set(KEYS.token(record.hash), { ...record, views: 1 });
  await store.del(KEYS.tokenViews(record.hash));

  assert.equal((await checkToken(token)).token.views, 1, 'a missing counter must fall back to the record');
  assert.equal((await consumeToken(token)).token.views, 2, 'the counter must be seeded, not restarted');
  assert.equal((await consumeToken(token)).status, 'exhausted');
}

/* --- verification attempts are counted, not overwritten ------------------ */
{
  const { record } = await createToken({ ...base, requireEmail: true, recipientEmail: 'a@b.com' });
  await issueCode(record.id);

  // Five wrong guesses at once. Under read-modify-write these would each read
  // "0 attempts" and write "1", leaving the allowance untouched.
  const wrong = await Promise.all(
    ['000001', '000002', '000003', '000004', '000005'].map((guess) => checkCode(record.id, guess)),
  );
  assert.deepEqual(new Set(wrong), new Set(['invalid']), 'five wrong guesses must all be rejected');

  assert.equal(await checkCode(record.id, '000006'), 'exhausted', 'the sixth attempt must be refused');
}

/* --- the access log keeps every concurrent entry -------------------------- */
{
  const entry = (id) => ({
    at: new Date().toISOString(),
    tokenId: id,
    label: id,
    outcome: 'granted',
    agent: '',
    country: '',
  });

  // Earlier blocks in this file went through the verify route, which logs.
  await getStore().del(KEYS.accessLogList);

  await Promise.all([1, 2, 3, 4, 5].map((n) => appendAccessLog(entry(`t${n}`))));

  const log = await readAccessLog();
  assert.equal(log.length, 5, 'concurrent appends must not overwrite each other');
  assert.deepEqual(
    new Set(log.map((e) => e.tokenId)),
    new Set(['t1', 't2', 't3', 't4', 't5']),
    'every entry must survive',
  );
}

/* --- a log written by the previous build is carried across ---------------- */
{
  const store = getStore();
  await store.del(KEYS.accessLogList);

  // The shape the old code wrote: one JSON array under a plain key.
  await store.set(KEYS.accessLogLegacy, [
    { at: '2026-01-02T00:00:00.000Z', tokenId: 'new', label: 'newer', outcome: 'granted', agent: '', country: '' },
    { at: '2026-01-01T00:00:00.000Z', tokenId: 'old', label: 'older', outcome: 'revoked', agent: '', country: '' },
  ]);

  const log = await readAccessLog();
  assert.equal(log.length, 2, 'an existing log must not be dropped by the move to a list');
  assert.equal(log[0].tokenId, 'new', 'newest first must survive the migration');
  assert.equal(await store.get(KEYS.accessLogLegacy), null, 'the legacy key must be cleared once carried across');
}

/* --- the two cookies are signed with one key and must not be swappable ---- */
{
  const { token } = await createToken(base);
  const hash = await sha256Hex(token);
  const grantSetCookie = await createGrantCookie(hash, null);
  const grantValue = grantSetCookie.split(';')[0].slice(`${GRANT_COOKIE}=`.length);

  const { cookie: sessionSetCookie } = await createSession();
  const sessionValue = sessionSetCookie.split(';')[0].slice(`${SESSION_COOKIE}=`.length);

  const as = (name, value) => new Request('https://x/', { headers: { cookie: `${name}=${value}` } });

  // What a recipient can actually do: read their own grant cookie out of
  // devtools and hand it back under the dashboard's cookie name. The signature
  // is genuine, so only the payload's type tag can reject it.
  assert.equal(
    await getSession(as(SESSION_COOKIE, grantValue)),
    null,
    'a grant cookie must never authenticate as an admin session',
  );
  assert.equal(
    await readGrantCookie(as(GRANT_COOKIE, sessionValue)),
    null,
    'a session cookie must never read as a grant',
  );

  // …and each must still work under its own name.
  assert.equal(await readGrantCookie(withCookie(grantSetCookie)), hash, 'a real grant must still verify');
  assert.equal((await getSession(withCookie(sessionSetCookie)))?.sub, 'admin', 'a real session must still verify');
}

/* --- a malformed cookie must not crash the request ------------------------ */
{
  const bad = new Request('https://x/', { headers: { cookie: `${SESSION_COOKIE}=%zz` } });
  assert.equal(readCookie(bad, SESSION_COOKIE), '%zz', 'unparsable percent-encoding must fall back, not throw');
  assert.equal(await getSession(bad), null, 'a garbage cookie must be rejected, not crash the route');
}

/* --- an oversized body is rejected without buffering the whole thing ------ */
{
  const big = new Request('https://x/', { method: 'POST', body: JSON.stringify({ pad: 'x'.repeat(1000) }) });
  assert.equal(await readJsonBody(big, 100), null, 'a body over the cap must be rejected');

  const ok = new Request('https://x/', { method: 'POST', body: JSON.stringify({ hi: 'there' }) });
  assert.deepEqual(await readJsonBody(ok, 1024), { hi: 'there' }, 'a body under the cap must still parse');
}

/* --- scope projection, including the wildcard ----------------------------- */
{
  const { projectScopes, expandScopes, ALL_SCOPES } = await import(url('../src/lib/private-data.ts'));
  const { SCOPES } = await import('@profile/data/private-default');

  const ids = SCOPES.map((s) => s.id);
  // A record with a marker in every slice the profile declares, so a leak is
  // visible whatever the profile happens to call its sections.
  const data = Object.fromEntries([...ids.map((id) => [id, `secret-${id}`]), ['accessNote', 'note']]);

  const one = projectScopes(data, [ids[0]]);
  assert.equal(one[ids[0]], `secret-${ids[0]}`, 'a held scope is released');
  for (const id of ids.slice(1)) {
    assert.equal(one[id], undefined, `${id} must not leak to a link that was not given it`);
  }

  assert.deepEqual(projectScopes(data, []), { accessNote: 'note', updatedAt: undefined }, 'no scopes releases nothing');
  assert.deepEqual(projectScopes(data, ['invented']), { accessNote: 'note', updatedAt: undefined }, 'an invented scope releases nothing');

  /* The wildcard releases every declared slice — and, because it is stored as
     `*` rather than as the ids above, it will release a slice the profile adds
     next year without the link being reissued. That is the whole reason it is
     not expanded at issue time. */
  const all = projectScopes(data, [ALL_SCOPES]);
  for (const id of ids) {
    assert.equal(all[id], `secret-${id}`, `the wildcard releases ${id}`);
  }
  assert.deepEqual(expandScopes([ALL_SCOPES]), ids, 'the wildcard expands to every declared scope, for display');
  assert.deepEqual(expandScopes(['invented']), [], 'expansion drops anything the profile does not declare');
}

process.chdir(cwd);
await rm(scratch, { recursive: true, force: true });
console.log('access checks passed');
