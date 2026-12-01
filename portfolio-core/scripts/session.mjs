#!/usr/bin/env node
/**
 * Signs in to a running server and prints the session cookie.
 *
 *   pnpm session                              # the local dev server
 *   pnpm session --url https://example.com    # somewhere else
 *   pnpm agent-token                          # make sure .env holds a working agent token
 *   pnpm agent-token --scopes content:read,content:write,publish --label claude --days 30
 *
 * ## --agent-token
 *
 * Minting an agent token is password-only (`/api/admin/agents` refuses every
 * agent token, on purpose), so an agent cannot renew the token it works with.
 * This mode is the renewal, and it is meant to be a one-time step. It first asks
 * the token already in `./.env` what it is (`/api/admin/whoami`, no password),
 * and when that token is live, holds every scope asked for, and is standing or
 * has a month left, it says `already set up` and stops. Otherwise the owner
 * types the password and the script signs in, then either adds the missing
 * scopes to the token in place (same secret) or issues a standing token, revokes
 * the one it replaces (never another that merely shares its label, which may be
 * another checkout's or a machine's), and writes the new one into the
 * `PORTFOLIO_TOKEN` line of `./.env`. The secret is never printed, so a terminal
 * an agent may be reading never holds it, and neither is the session cookie,
 * which was only the means.
 *
 *   --scopes       default: the `copy-edit` and `job-hunt` presets together
 *   --label        default: `claude`
 *   --days         default: 90. Days a token stays valid after its last use
 *   --no-standing  keep the 180 day ceiling and the week of grace
 *   --force        replace the token even when it already passes
 *
 * `lib/ensure-agent.mjs` holds the decision.
 *
 * ## Why this exists
 *
 * An agent token is the right credential for almost everything and needs none
 * of this — one `Authorization` header, no CSRF, revocable, scoped, and logged
 * under its own label. Reach for that first; `docs/admin-api.md` has the table.
 *
 * Two routes take no agent token at any scope, deliberately: `/api/admin/chat`
 * and `/api/admin/commands`. Whoever fills the command queue can point an
 * authenticated browser at a URL and read back what it sees, which is a path
 * from a limited credential to an unlimited one, so it stays behind the
 * password. Driving the browser extension end to end therefore means a session,
 * and a session meant a curl incantation with the password inline in it.
 *
 * ## What it does not do
 *
 * The password is read from the terminal with the echo off, so it reaches
 * neither `argv` nor shell history. The cookie is printed and never written to
 * a file: it is worth the password for the next eight hours and `.env` is not
 * the place for it. Nothing here signs a session itself — it asks the server
 * to, which is the difference between logging in and forging a credential.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { defaultScopes, ensureAgent } from './lib/ensure-agent.mjs';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
/* Each site runs on its own port, so the site's `.env` names its URL once
   (`PORTFOLIO_URL=http://localhost:4333`) and nobody types it again. */
const envUrl = (() => {
  try {
    return readFileSync(resolve(process.cwd(), '.env'), 'utf8').match(/^PORTFOLIO_URL=["']?([^"'\r\n]+)/m)?.[1];
  } catch {
    return undefined;
  }
})();
const base = flag('--url') || process.env.PORTFOLIO_URL || envUrl || 'http://localhost:4333';
const mint = args.includes('--agent-token');

/* What `pnpm agent-token` is asked for, read once: the check below runs before
   any password is asked, and `mintAgentToken` needs the same answers after. */
const label = flag('--label') || 'claude';
const days = Number(flag('--days')) || 90;
const standing = !args.includes('--no-standing');
const given = (flag('--scopes') || '').split(',').map((x) => x.trim()).filter(Boolean);
const wantScopes = mint ? (given.length ? given : await defaultScopes()) : [];

/* Ask the token already in .env what it is before asking anybody for a
   password. An agent cannot type one, and nobody should have to for a token
   that works. */
const ensured = mint ? await ensureAgent({ base, wantScopes, force: args.includes('--force') }) : null;
/* Only a 401 says the token is dead. A server that is down, busy or broken says
   nothing about it, and replacing a token on that evidence would revoke a good one. */
if (ensured?.me?.ok === false && ensured.me.http !== 401) {
  console.error(`\nCould not check the token${ensured.me.http ? ` (${ensured.me.http})` : ''}: ${ensured.me.error}\n`);
  process.exit(1);
}
if (ensured?.decision === 'ok') {
  console.log(`already set up: ${ensured.me.label}, ${ensured.me.daysLeft} days left`);
  process.exit(0);
}
/* The prompt below needs a terminal and an agent has none. Say why one is needed
   first, so the last thing an agent reads before the prompt fails is the reason. */
if (ensured) {
  console.log(
    `${ensured.decision === 'widen' ? `"${ensured.me.label}" works but is short of scopes, so it will be widened` : 'There is no working token to keep, so a new one will be issued'}. ` +
      'This needs the dashboard password, typed at a terminal.',
  );
}

/* Echo off for the prompt: the readline interface still needs a real terminal
   to read a line, so the muting goes on the output side. */
let muted = false;
const out = new Writable({
  write(chunk, encoding, done) {
    if (!muted) process.stdout.write(chunk, encoding);
    done();
  },
});

const rl = createInterface({ input: process.stdin, output: out, terminal: true });
const answer = rl.question(`Password for ${base}: `);
muted = true;
const password = (await answer).trim();
muted = false;
rl.close();
process.stdout.write('\n');

if (!password) {
  console.error('No password given.');
  process.exit(1);
}

let res;
try {
  res = await fetch(new URL('/api/auth/login', base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
} catch (error) {
  console.error(`\nCould not reach ${base} — is the dev server running?\n${error.message}\n`);
  process.exit(1);
}

if (!res.ok) {
  console.error(`\n${res.status} ${(await res.text()).slice(0, 300)}\n`);
  process.exit(1);
}

const { csrf } = await res.json();
const cookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-pf_session='))?.split(';')[0];

if (!cookie) {
  console.error('\nSigned in, but the response carried no session cookie. Nothing to hand over.\n');
  process.exit(1);
}

/* Prove it before printing it. A cookie that reads back as a live session is
   worth handing over; one that does not would be found out three calls later,
   somewhere that reports it as a different problem. */
const check = await fetch(new URL('/api/auth/session', base), { headers: { Cookie: cookie } });
if (!check.ok) {
  console.error(`\nThe cookie did not verify (${check.status}). Nothing to hand over.\n`);
  process.exit(1);
}

const { expiresAt } = await check.json();

if (mint) {
  await mintAgentToken();
  process.exit(0);
}

console.log(`\nSigned in to ${base}. Expires ${new Date((expiresAt ?? 0) * 1000).toLocaleString()}.\n`);
console.log(`${cookie}\n`);
console.log(`CSRF (needed on every verb except GET and HEAD): ${csrf}\n`);
console.log('PowerShell:');
console.log(`  $env:COOKIE = '${cookie}'; $env:CSRF = '${csrf}'\n`);
console.log('bash:');
console.log(`  export COOKIE='${cookie}' CSRF='${csrf}'\n`);

/**
 * Gets a working agent token into ./.env, unprinted. `ensured.decision` says how:
 * add the missing scopes to the token already there (same secret), or issue a
 * standing one and revoke the one it replaces.
 */
async function mintAgentToken() {
  const headers = { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf, Origin: new URL(base).origin };
  const agents = new URL('/api/admin/agents', base);
  let record;

  if (ensured.decision === 'widen') {
    const { me } = ensured;
    // What it holds stays: this adds to the token and never takes anything away.
    const scopes = [...new Set([...me.scopes, ...wantScopes])];
    const edited = await fetch(agents, { method: 'PATCH', headers, body: JSON.stringify({ id: me.id, action: 'scopes', scopes }) });
    const body = await edited.json().catch(() => ({}));
    if (!edited.ok) {
      console.error(`\nCould not widen "${me.label}": ${edited.status} ${body.error ?? ''}\n`);
      process.exit(1);
    }
    record = body.record ?? {};
    console.log(`\nWidened "${me.label}" to ${(record.scopes ?? scopes).join(', ')}. The secret is unchanged, so there is nothing to paste.\n`);
  } else {
    const issued = await fetch(agents, {
      method: 'POST',
      headers,
      body: JSON.stringify({ label, scopes: wantScopes, expiresInDays: days, standing, replaceId: ensured.me?.id }),
    });
    const body = await issued.json().catch(() => ({}));
    if (!issued.ok || !body.token) {
      console.error(`\nCould not mint a token: ${issued.status} ${body.error ?? ''}\n`);
      process.exit(1);
    }

    /* Replace the line in place so the file keeps its order and its other keys;
       append when there is none. */
    const envPath = resolve(process.cwd(), '.env');
    const text = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const line = `PORTFOLIO_TOKEN="${body.token}"`;
    const next = /^PORTFOLIO_TOKEN=.*$/m.test(text)
      ? text.replace(/^PORTFOLIO_TOKEN=.*$/m, line)
      : `${text}${text && !text.endsWith(eol) ? eol : ''}${line}${eol}`;
    writeFileSync(envPath, next);

    record = body.record ?? {};
    console.log(`\nMinted "${record.label ?? label}"${record.standing ? ' (standing)' : ''} with ${(record.scopes ?? wantScopes).join(', ')}.`);
    if (body.replaced) console.log('Revoked the token it replaces.');
    console.log(`Expires ${record.expiresAt ? new Date(record.expiresAt).toLocaleString() : 'per the server default'}${record.standing ? ', and renews on every use' : ''}${body.clamped ? ' (clamped to the maximum)' : ''}.`);
    console.log(`Written to ${envPath} as PORTFOLIO_TOKEN, not printed. Revoke it from Dashboard, Agent tokens.\n`);
  }

  /* The server drops a scope id it does not know without a word, and the next
     run would find the token short of it for good. Say so now. */
  const held = record.scopes;
  const dropped = !held || held.includes('*') ? [] : wantScopes.filter((scope) => !held.includes(scope));
  if (dropped.length) console.error(`Not granted, the server has no such scope: ${dropped.join(', ')}\n`);
}
