/**
 * Copies the settings in `site/.env` to the linked Vercel project, so nobody has
 * to open the file or paste a secret into a web page or a chat.
 *
 *   pnpm deploy:env --dry-run    names only, nothing sent
 *   pnpm deploy:env              send them to production
 *
 * Values travel on stdin to the Vercel CLI and are never printed. Run
 * `vercel link` at the repository root first.
 */

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { runDirectly } from './lib/run-directly.mjs';
import { withValue } from './setup-secrets.mjs';

/* What a deployed site reads. A name that is not here stays on this computer. */
export const DEPLOYABLE = [
  'DATABASE_URI',
  'MONGODB_URI',
  'MONGODB_DB',
  'ADMIN_PASSWORD_HASH',
  'SESSION_SECRET',
  'CRON_SECRET',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'GEMINI_IMAGE_MODEL',
  'GOOGLE_TRANSLATE_API_KEY',
  'GMAIL_USER',
  'GMAIL_APP_PASSWORD',
  'OWNER_EMAIL',
  'GITHUB_TOKEN',
  'INGEST_API_KEY',
  'COMMAND_API_KEY',
  'BLOG_REVALIDATE_TOKEN',
  'VERCEL_DEPLOY_HOOK_URL',
  'PUBLIC_SITE_URL',
  'PUBLIC_GA_MEASUREMENT_ID',
];

const LOCAL_ADDRESS = /(\/\/|@)(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i;

/** The settings as the app reads them: quotes and comments gone, blanks dropped. */
export function readEnv(text) {
  return new Map(Object.entries(parseEnv(text)).filter(([name, value]) => /^[A-Z][A-Z0-9_]*$/.test(name) && value));
}

/* Not a secret and not theirs to know about: it makes Vercel use the pnpm this
   project names. */
const ALWAYS = [['ENABLE_EXPERIMENTAL_COREPACK', '1']];

/** Vercel CLI 64.6 documents `--environment`; older ones take it as a word. */
export function addCommand(name, version) {
  const [major = 0, minor = 0] = String(version).match(/\d+/g)?.map(Number) ?? [];
  const where = major > 64 || (major === 64 && minor >= 6) ? '--environment production' : 'production';
  return `vercel env add ${name} ${where} --force`;
}

/** What would be sent, and what stays behind with the reason. */
export function plan(values) {
  const send = [...ALWAYS];
  const kept = [];
  for (const [name, value] of values) {
    /* A session signed on this computer must open nothing on the live site. */
    if (name === 'SESSION_SECRET') kept.push([name, 'the live site gets its own']);
    else if (name === 'PRODUCTION_SESSION_SECRET') send.push(['SESSION_SECRET', value]);
    else if (!DEPLOYABLE.includes(name)) kept.push([name, 'only used on this computer']);
    else if (LOCAL_ADDRESS.test(value)) kept.push([name, 'points at this computer']);
    else send.push([name, value]);
  }
  return { send, kept };
}

/** An error message with every secret value taken out of it. */
export const redact = (text, values) =>
  [...values].filter((value) => value.length > 3).reduce((out, value) => out.split(value).join('***'), text);

function main() {
  const dryRun = process.argv.includes('--dry-run');
  const root = dirname(process.cwd());
  let text = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
  if (readEnv(text).has('SESSION_SECRET') && !readEnv(text).has('PRODUCTION_SESSION_SECRET')) {
    text = withValue(text, 'PRODUCTION_SESSION_SECRET', randomBytes(32).toString('base64url'));
    if (!dryRun) writeFileSync('.env', text);
  }
  const values = readEnv(text);
  const { send, kept } = plan(values);

  for (const [name, why] of kept) console.log(`kept here: ${name} (${why})`);
  if (dryRun) {
    for (const [name] of send) console.log(`would send: ${name}`);
    return;
  }
  if (!existsSync(resolve(root, '.vercel', 'project.json'))) {
    console.error('This folder is not linked to a Vercel project yet. Run `vercel link` at the top of it first.');
    process.exit(1);
  }

  const found = spawnSync('vercel --version', { encoding: 'utf8', shell: true });
  if (found.status !== 0) {
    console.error('The Vercel tool is not installed. `npm install -g vercel@latest`, then `vercel login`.');
    process.exit(1);
  }
  const version = found.stdout.trim().split(/\r?\n/).at(-1);
  /* Names are the only arguments, and they come from the lists above, so the
     shell Windows needs for the `vercel` shim has nothing to misread. */
  const secrets = new Set(values.values());
  let failed = 0;
  for (const [name, value] of send) {
    const result = spawnSync(addCommand(name, version), {
      cwd: root,
      input: value,
      encoding: 'utf8',
      shell: true,
    });
    if (result.status === 0) console.log(`sent: ${name}`);
    else {
      failed += 1;
      console.error(`not sent: ${name}\n${redact(`${result.stderr || result.stdout || result.error?.message || ''}`.trim(), secrets)}`);
    }
  }
  console.log(failed ? `${failed} failed` : 'Done. Deploy again for the site to use them.');
  if (failed) process.exitCode = 1;
}

if (runDirectly(import.meta.url)) main();
