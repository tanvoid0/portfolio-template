#!/usr/bin/env node
/**
 * Turns a password into the PBKDF2 verifier stored in ADMIN_PASSWORD_HASH.
 *
 *   pnpm hash-password "your-strong-password"   # print the line, paste it yourself
 *   pnpm password "your-strong-password"        # print it and push it to Vercel
 *
 * The plaintext is never written to disk, and with `--push` the hash never
 * passes through a shell argument either — it goes to `vercel env add` on
 * stdin, which is what avoids the quoting mistakes `test-env.mjs` exists to
 * catch.
 */
import { webcrypto as crypto } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

const ITERATIONS = 310_000;
const VAR = 'ADMIN_PASSWORD_HASH';
const TARGET = 'production';

const args = process.argv.slice(2);
const push = args.includes('--push');
const assumeYes = args.includes('--yes');
const password = args.find((a) => !a.startsWith('--'));

if (!password) {
  console.error('Usage: pnpm hash-password "your-password"   (add --push to write it to Vercel)');
  process.exit(1);
}

if (password.length < 8) {
  console.error('Refusing: use at least 8 characters. This single password guards your private record.');
  process.exit(1);
}

const b64url = (bytes) =>
  Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const salt = crypto.getRandomValues(new Uint8Array(16));
const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
  'deriveBits',
]);
const bits = await crypto.subtle.deriveBits(
  { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
  key,
  256,
);

const hash = `pbkdf2.${ITERATIONS}.${b64url(salt)}.${b64url(new Uint8Array(bits))}`;

if (!push) {
  // Dot-separated: `$` would be eaten by dotenv's variable expansion in .env.
  console.log('\nAdd this to your environment variables:\n');
  console.log(`${VAR}="${hash}"\n`);
  process.exit(0);
}

/* -------------------------------------------------------------------------- */
/* --push: write it to the Vercel project this directory is linked to           */
/* -------------------------------------------------------------------------- */

// On Windows `vercel` is a .cmd shim, and since the fix for CVE-2024-27980 Node
// refuses to spawn .cmd without a shell (EINVAL) — while the extensionless sh
// script beside it is not executable there either (ENOENT). Going through
// `cmd.exe /c` keeps the arguments a real argv rather than a concatenated
// string, which `shell: true` would give us along with a deprecation warning.
const [bin, prefix] =
  process.platform === 'win32' ? [process.env.ComSpec || 'cmd.exe', ['/c', 'vercel']] : ['vercel', []];

const run = (argv, input) =>
  execFileSync(bin, [...prefix, ...argv], { input, stdio: ['pipe', 'pipe', 'inherit'], encoding: 'utf8' });

// Read the link file directly — it is the same file the CLI resolves, and it
// names the project we are about to change.
const { readFileSync } = await import('node:fs');
let linked;
try {
  linked = JSON.parse(readFileSync('.vercel/project.json', 'utf8')).projectName;
} catch {
  console.error('\nThis directory is not linked to a Vercel project. Run `vercel link` first.\n');
  console.error(`Nothing was changed. Your hash, if you want to set it by hand:\n\n${hash}\n`);
  process.exit(1);
}

// Preflight. Without this a broken or missing CLI surfaces as a failed `env rm`,
// which the catch below reports as "no existing variable" — the one wrong answer
// that looks like a normal outcome.
try {
  run(['--version']);
} catch {
  console.error('\nCould not run the Vercel CLI. Install it with `npm i -g vercel`, then log in.\n');
  console.error(`Nothing was changed. Your hash, if you want to set it by hand:\n\n${hash}\n`);
  process.exit(1);
}

console.log(`\nAbout to replace ${VAR} (${TARGET}) on Vercel project: ${linked}`);
console.log('The running deployment is unaffected until you redeploy.\n');

if (!assumeYes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Type the project name to confirm: ');
  rl.close();
  if (answer.trim() !== linked) {
    console.error('\nName did not match. Nothing changed.');
    process.exit(1);
  }
}

// ponytail: remove-then-add, because `vercel env add` refuses to overwrite. If
// the add fails the variable is briefly absent — harmless for the live
// deployment, which holds its own copy, but the hash is reprinted below so a
// failed run is never a lost password.
try {
  run(['env', 'rm', VAR, TARGET, '--yes']);
} catch {
  console.log(`No existing ${VAR} in ${TARGET} — adding it fresh.`);
}

try {
  run(['env', 'add', VAR, TARGET], hash);
} catch {
  console.error(`\nFailed to write ${VAR}. Set it by hand — the value is:\n`);
  console.error(`${hash}\n`);
  process.exit(1);
}

console.log(`\n${VAR} updated on ${linked} (${TARGET}).`);
console.log('Two things left, neither of them automatic:');
console.log('  1. Save the password in your password manager.');
console.log('  2. Redeploy — env changes do not reach the running deployment.');
console.log('\nOpen sessions survive this. To end them too, replace SESSION_SECRET (pnpm gen-secret). For the live site, empty PRODUCTION_SESSION_SECRET and run pnpm deploy:env.\n');
