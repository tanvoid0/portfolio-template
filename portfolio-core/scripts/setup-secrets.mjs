/**
 * Gives the dashboard its sign-in: asks for a password without echoing it and
 * writes ADMIN_PASSWORD_HASH and SESSION_SECRET into the site's `.env`.
 *
 *   pnpm setup:secrets        run it yourself, in your own terminal
 *
 * It refuses to run without a real terminal, so a password never passes through
 * a chat, a script argument or your shell history.
 */

import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { runDirectly } from './lib/run-directly.mjs';

/* The format `src/lib/crypto.ts` verifies. Dots, because dotenv expands `$`. */
const ITERATIONS = 310_000;
export function hashOf(password, salt = randomBytes(16)) {
  const hash = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');
  return `pbkdf2.${ITERATIONS}.${salt.toString('base64url')}.${hash.toString('base64url')}`;
}

const lineFor = (name) => new RegExp(`^${name}=.*$`, 'm');
const valueIn = (env, name) => env.match(lineFor(name))?.[0].slice(name.length + 1).replace(/^["']|["']$/g, '') ?? '';

/** `env` with `name` set, replacing its line or adding one. Other lines are kept. */
export function withValue(env, name, value) {
  const line = `${name}="${value}"`;
  if (lineFor(name).test(env)) return env.replace(lineFor(name), () => line);
  return `${env}${env && !env.endsWith('\n') ? '\n' : ''}${line}\n`;
}

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    rl._writeToOutput = (text) => {
      if (!muted) rl.output.write(text);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

async function main() {
  if (!process.stdin.isTTY) {
    console.error('Run this yourself in a terminal: it asks for a password and will not read one from anywhere else.');
    process.exit(1);
  }
  const password = await askHidden('Dashboard password (12 characters or more): ');
  if (password.length < 12) {
    console.error('Too short. This one password guards your private record. Nothing changed.');
    process.exit(1);
  }
  if ((await askHidden('Again: ')) !== password) {
    console.error('They did not match. Nothing changed.');
    process.exit(1);
  }

  let env = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
  env = withValue(env, 'ADMIN_PASSWORD_HASH', hashOf(password));
  /* Kept when present: a new one would sign every session out. */
  if ((valueIn(env, 'SESSION_SECRET') || '').length < 32) env = withValue(env, 'SESSION_SECRET', randomBytes(32).toString('base64url'));
  writeFileSync('.env', env);
  console.log('Written to .env (never committed). Restart the dev server, then sign in at /dashboard.');
}

if (runDirectly(import.meta.url)) await main();
