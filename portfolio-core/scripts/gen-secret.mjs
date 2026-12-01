#!/usr/bin/env node
/**
 * Generates one of the two random secrets this app needs, already labelled with
 * the variable it belongs to — so the output is a line you paste, not a value
 * you have to relabel by hand.
 *
 *   pnpm gen-secret                 → SESSION_SECRET
 *   pnpm gen-secret CRON_SECRET     → CRON_SECRET
 *   pnpm gen-secret INGEST_API_KEY  → INGEST_API_KEY
 *
 * They are separate variables and none substitutes for another. Only these
 * three are generated here; ADMIN_PASSWORD_HASH comes from
 * `pnpm hash-password`, and everything else is issued by Google or Vercel.
 */
import { webcrypto as crypto } from 'node:crypto';

const TARGETS = {
  SESSION_SECRET:
    'Signs your dashboard session cookie, its CSRF token, and the grant cookie a\n  recipient gets. Rotating it signs you out and ends every open record session.\n  It does NOT invalidate issued access links.',
  CRON_SECRET:
    'The bearer token Vercel Cron presents to /api/cron/backup. Vercel looks for\n  this exact variable name and sends it as `Authorization: Bearer <value>`, so\n  it cannot be called anything else. Unset means that route refuses every\n  request.',
  INGEST_API_KEY:
    'The bearer token the browser extension presents to /api/admin/ingest. That route has no'
    + ' session cookie in front of it, so this key is the whole guard, and it is refused under'
    + ' 32 characters. It grants WRITE only: a leaked key adds junk captures rather than reading'
    + ' your record. Unset means captures are refused.',
};

const name = (process.argv[2] || 'SESSION_SECRET').toUpperCase();

if (!(name in TARGETS)) {
  console.error(`\nUnknown secret: ${name}`);
  console.error(`Expected one of: ${Object.keys(TARGETS).join(', ')}\n`);
  process.exit(1);
}

const bytes = crypto.getRandomValues(new Uint8Array(48));
const secret = Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

console.log(`\n  ${TARGETS[name]}\n`);
console.log('Add this to your environment variables:\n');
console.log(`${name}="${secret}"\n`);
