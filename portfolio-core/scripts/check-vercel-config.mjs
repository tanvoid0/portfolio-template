#!/usr/bin/env node
/**
 * Checks a profile's `vercel.json` against the shared canonical config.
 *
 *   pnpm test:vercel
 *
 * Vercel has no include/extends for `vercel.json`, so every site keeps a
 * literal copy of the same headers/cron/rewrites. See `vercel-config.mjs`
 * for why the duplication exists and why this check makes it safe.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deepStrictEqual } from 'node:assert/strict';
import { buildVercelConfig } from '../vercel-config.mjs';

const root = process.cwd();
/* Both copies: the one beside the site, and the repository root's, which is the
   one that deploys when Vercel's root directory is the repository. */
const files = [resolve(root, 'vercel.json'), resolve(root, '..', 'vercel.json')];
/* A deploy from the command line writes the project's `name` and `version` into
   vercel.json before building. They are Vercel's, not drift: refusing them failed
   every such deploy. */
const ADDED_BY_VERCEL = ['name', 'version'];
const ownKeys = (config) =>
  config && Object.fromEntries(Object.entries(config).filter(([key]) => !ADDED_BY_VERCEL.includes(key)));
const configs = await Promise.all(
  files.map(async (file) => ({ file, actual: ownKeys(await readFile(file, 'utf8').then(JSON.parse, () => null)) })),
);

/* A site opts into Google Analytics (and so into Google's CSP hosts) by
   exporting `analytics: true` from its profile.config.mjs. Every other site
   omits it, matches the default config, and is unaffected by this check. */
let analytics = false;
try {
  const config = await import(pathToFileURL(resolve(root, 'src/profile/profile.config.mjs')).href);
  analytics = Boolean(config.analytics);
} catch {
  /* no per-site config: the default (no analytics) is correct */
}

const expected = buildVercelConfig({ analytics });

for (const { file, actual } of configs) {
  try {
    deepStrictEqual(actual, expected);
  } catch {
    console.error(`${file} has drifted from the shared config in portfolio-core/vercel-config.mjs\n`);
    console.error(`Expected (analytics: ${analytics}):`);
    console.error(JSON.stringify(expected, null, 2));
    console.error('\nGot:');
    console.error(JSON.stringify(actual, null, 2));
    process.exit(1);
  }
}

console.log('ok: both vercel.json files match the shared config');
