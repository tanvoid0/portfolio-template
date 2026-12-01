/**
 * Prints the public profile as JSON, run from a site's root by `config.mjs` at
 * the start of a build. It reads what the static pages read: the stored record
 * over `data/site.ts`, or `site.ts` alone when the database cannot be reached.
 */

import { existsSync } from 'node:fs';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);
if (existsSync('.env')) process.loadEnvFile('.env');

const { getSiteContent } = await import('../src/lib/content.ts');
const { profile } = await getSiteContent();
// Exits explicitly: an open database connection would keep the process alive.
process.stdout.write(JSON.stringify(profile), () => process.exit(0));
