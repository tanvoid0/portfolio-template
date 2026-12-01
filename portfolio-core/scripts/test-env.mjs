/**
 * Sanity-checks the site's own `.env`, the one file every other self-check
 * skips because it runs outside Astro and never reads it.
 *
 * This exists because one stray trailing quote,
 * `ADMIN_PASSWORD_HASH="<hash>""`, copy-pasted in by hand, silently corrupts the
 * stored hash and locks the real password out of the dashboard with no error
 * anywhere. Nothing else in this repo would have caught that.
 *
 *   node scripts/test-env.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/* -------------------------------------------------------------------------- */
/* the template                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Does `.env.example` still document every variable the schema declares?
 *
 * This half runs first, and unconditionally, because it is the half that can
 * run in CI: `.env` is a secret and is never checked out, so everything below
 * this point exits early on a clean clone and checks nothing at all.
 *
 * It exists for the same reason `check-wiring.mjs` does. An example file kept
 * by hand drifts, and a missing line such as INGEST_API_KEY or COMMAND_API_KEY
 * leaves a deployed route that nobody knows how to configure.
 */
const schema = [
  ...new Set(
    [
      ...(await readFile(new URL('../config.mjs', import.meta.url), 'utf8')).matchAll(
        /([A-Z][A-Z0-9_]{3,}):\s*envField/g,
      ),
    ].map((m) => m[1]),
  ),
];

let example;
try {
  example = await readFile(resolve(process.cwd(), '.env.example'), 'utf8');
} catch {
  assert.fail('.env.example is missing. It is the only record of what this site needs configured.');
}

const documented = new Set([...example.matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
/* A site without a blog has no reason to document the blog's variables. */
const BLOG_ONLY = ['BLOG_REVALIDATE_TOKEN', 'GEMINI_IMAGE_MODEL', 'IMAGE_BASE_URL', 'IMAGE_MODEL'];
const { blog } = await import(pathToFileURL(resolve(process.cwd(), 'src/profile/profile.config.mjs')).href);
const undocumented = schema.filter((name) => !documented.has(name) && (blog || !BLOG_ONLY.includes(name)));

assert.deepEqual(
  undocumented,
  [],
  `.env.example does not mention ${undocumented.join(', ')}, which the env schema declares. ` +
    `Anyone deploying this site from its template would never learn ${undocumented.length > 1 ? 'they exist' : 'it exists'}.`,
);

/* Read by a script on this computer, never by the app. */
const SCRIPT_ONLY = ['PRODUCTION_SESSION_SECRET'];
const unknown = [...documented].filter(
  (name) => !schema.includes(name) && !name.startsWith('PUBLIC_') && !SCRIPT_ONLY.includes(name),
);
if (unknown.length) {
  console.log(`env: warning — .env.example documents ${unknown.join(', ')}, which the schema no longer declares`);
}

console.log(`env: template documents all ${schema.length} declared variables`);

/**
 * And does the shim still export every one of them?
 *
 * `astro-env-shim.mjs` stands in for `astro:env/server` when a self-check
 * imports a route under plain node, and its own header asks to be kept in sync
 * by hand. Nothing was checking. A name declared in the schema and missing from
 * the shim is a `SyntaxError` in whichever self-check imports that route first,
 * naming a variable the person adding it has just finished adding correctly
 * everywhere a person would look. Cheaper to say so here.
 */
const shim = await readFile(new URL('./astro-env-shim.mjs', import.meta.url), 'utf8');
const shimmed = new Set([...shim.matchAll(/^export let ([A-Z][A-Z0-9_]+)/gm)].map((m) => m[1]));
const missing = schema.filter((name) => !shimmed.has(name));

assert.deepEqual(
  missing,
  [],
  `astro-env-shim.mjs does not export ${missing.join(', ')}, which the env schema declares. ` +
    `Any self-check importing a route that reads ${missing.length > 1 ? 'them' : 'it'} fails to load.`,
);

/* -------------------------------------------------------------------------- */
/* the real .env                                                               */
/* -------------------------------------------------------------------------- */

// `pnpm run` always sets cwd to the site's own package.json directory — the
// same directory `.env` and `.data/store.json` live in (see src/lib/store.ts).
const path = resolve(process.cwd(), '.env');

let raw;
try {
  raw = await readFile(path, 'utf8');
} catch {
  console.log('env: no .env file — nothing to check (fine for a site not yet configured locally)');
  process.exit(0);
}

const lines = raw.split(/\r?\n/).filter((line) => line && !line.trimStart().startsWith('#'));
const values = {};

for (const line of lines) {
  const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
  if (!match) continue;
  const [, key, rest] = match;

  // A value that opens with a quote must close with exactly one, and carry no
  // bare quote in between — that shape is always a copy-paste artifact, never
  // a real secret, none of which legitimately contain a `"` character.
  if (rest.startsWith('"')) {
    const inner = rest.slice(1, -1);
    assert.ok(
      rest.endsWith('"') && !inner.includes('"'),
      `${key}: malformed quoting (${JSON.stringify(rest)}) — a stray quote will end up inside the value`,
    );
    values[key] = inner;
  } else {
    values[key] = rest;
  }
}

if (values.ADMIN_PASSWORD_HASH) {
  assert.match(
    values.ADMIN_PASSWORD_HASH,
    /^pbkdf2\.\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
    `ADMIN_PASSWORD_HASH does not look like output from 'pnpm hash-password' — got ${JSON.stringify(values.ADMIN_PASSWORD_HASH)}`,
  );
}

if (values.SESSION_SECRET) {
  assert.ok(values.SESSION_SECRET.length >= 32, 'SESSION_SECRET is shorter than pnpm gen-secret would produce');
}

// The ingest route refuses anything shorter outright, and it says so with a 503
// that looks exactly like "not configured yet" from the extension's end. Catch
// it here instead, where the message can name the cause.
if (values.INGEST_API_KEY) {
  assert.ok(
    values.INGEST_API_KEY.length >= 32,
    'INGEST_API_KEY is shorter than 32 characters, which /api/admin/ingest refuses — regenerate it with pnpm gen-secret',
  );
}

// Vercel refuses a shorter ISR bypass token at deploy time.
if (values.BLOG_REVALIDATE_TOKEN) {
  assert.ok(values.BLOG_REVALIDATE_TOKEN.length >= 32, 'BLOG_REVALIDATE_TOKEN is shorter than 32 characters');
}

if (values.GEMINI_API_KEY && !values.GEMINI_MODEL) {
  console.log('env: warning — GEMINI_API_KEY is set but GEMINI_MODEL is not; tailoring silently falls back to untailored');
}
if (values.LLM_BASE_URL && !values.LLM_MODEL) {
  console.log('env: warning — LLM_BASE_URL is set but LLM_MODEL is not; the app falls back to Gemini, or to untailored');
}
if (values.LLM_BASE_URL && values.LLM_MODEL && values.GEMINI_API_KEY) {
  console.log(`env: note — LLM_BASE_URL takes precedence, so model calls go to ${values.LLM_MODEL}, not Gemini`);
}

console.log('env: ok');
