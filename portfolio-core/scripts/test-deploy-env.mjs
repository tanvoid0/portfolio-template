/** What `deploy:env` would send, and that no value reaches its output. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addCommand, plan, readEnv, redact } from './deploy-env.mjs';

const env = [
  '# a comment',
  'SESSION_SECRET="s3cret-session-value-0000000000000000"',
  'PRODUCTION_SESSION_SECRET=s3cret-live-value-000000000000000000 # a comment',
  "DATABASE_URI='mongodb+srv://example.invalid/site'",
  'GEMINI_API_KEY=""',
  'LLM_BASE_URL="http://127.0.0.1:11434/v1"',
  'VERCEL_DEPLOY_HOOK_URL="http://localhost:5678/hook"',
].join('\n');

const { send, kept } = plan(readEnv(env));
assert.deepEqual(send.map(([name]) => name).sort(), ['DATABASE_URI', 'ENABLE_EXPERIMENTAL_COREPACK', 'SESSION_SECRET'], 'empty and local-only stay behind');
const sent = Object.fromEntries(send);
assert.equal(addCommand('A', '48.7.1'), 'vercel env add A production --force');
assert.equal(addCommand('A', '64.6.0'), 'vercel env add A --environment production --force');
assert.equal(addCommand('A', '70.0.1'), 'vercel env add A --environment production --force');
assert.equal(sent.SESSION_SECRET, 's3cret-live-value-000000000000000000', 'the live secret, without its comment');
assert.equal(sent.DATABASE_URI, 'mongodb+srv://example.invalid/site', 'quotes are not part of a value');
assert.deepEqual(kept.map(([name]) => name).sort(), ['LLM_BASE_URL', 'SESSION_SECRET', 'VERCEL_DEPLOY_HOOK_URL']);
assert.equal(redact('failed on s3cret-session-value-0000000000000000!', ['s3cret-session-value-0000000000000000']), 'failed on ***!');

const scratch = mkdtempSync(join(tmpdir(), 'deploy-env-'));
try {
  writeFileSync(join(scratch, '.env'), env);
  const script = fileURLToPath(new URL('./deploy-env.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, '--dry-run'], { cwd: scratch, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /would send: SESSION_SECRET/);
  const linked = spawnSync(process.execPath, [join(process.cwd(), 'node_modules/@portfolio/core/scripts/deploy-env.mjs'), '--dry-run'], { cwd: scratch, encoding: 'utf8' });
  assert.match(linked.stdout, /would send: SESSION_SECRET/, 'and it runs through the linked package folder too');
  assert.ok(!`${run.stdout}${run.stderr}`.includes('s3cret'), 'a dry run prints names only');

  /* With no live secret yet, one is planned, and a dry run writes nothing. */
  const first = 'SESSION_SECRET="s3cret-session-value-0000000000000000"\n';
  writeFileSync(join(scratch, '.env'), first);
  const fresh = spawnSync(process.execPath, [script, '--dry-run'], { cwd: scratch, encoding: 'utf8' });
  assert.match(fresh.stdout, /would send: SESSION_SECRET/);
  assert.equal(readFileSync(join(scratch, '.env'), 'utf8'), first);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

/* A deploy straight from this computer must never upload what stays on it. */
const ignored = readFileSync(new URL('../../.vercelignore', import.meta.url), 'utf8').split(/\r?\n/);
for (const rule of ['**/.env', '**/.env.*', '**/.data', 'instance/private', '**/JOB', '**/portfolio-backup*.json', '**/cv.pdf']) {
  assert.ok(ignored.includes(rule), `.vercelignore has ${rule}`);
}

/* Building on Vercel after a command line deploy, vercel.json carries two keys
   Vercel added. The pre-build check must accept them and still catch drift. */
const built = mkdtempSync(join(tmpdir(), 'vercel-config-'));
try {
  mkdirSync(join(built, 'site'));
  const canonical = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const check = fileURLToPath(new URL('./check-vercel-config.mjs', import.meta.url));
  const runWith = (extra) => {
    for (const file of ['vercel.json', 'site/vercel.json']) writeFileSync(join(built, file), JSON.stringify({ ...canonical, ...extra }));
    return spawnSync(process.execPath, [check], { cwd: join(built, 'site'), encoding: 'utf8' });
  };
  const deployed = runWith({ name: 'my-portfolio', version: 2 });
  assert.equal(deployed.status, 0, deployed.stderr);
  assert.equal(runWith({ headers: [] }).status, 1, 'a changed header is still drift');
} finally {
  rmSync(built, { recursive: true, force: true });
}

/* Vercel takes the newest Node the range allows, and its functions stop at 24. */
const rootRange = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).engines.node;
assert.match(rootRange, /<25$/, 'a new Node major is not picked up unasked');

console.log('test-deploy-env: ok');
