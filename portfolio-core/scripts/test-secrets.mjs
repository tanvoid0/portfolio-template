/** setup-secrets: the hash signs in, other `.env` lines survive, no chat input. */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import { hashOf, withValue } from './setup-secrets.mjs';

register('./ts-resolve.mjs', import.meta.url);
const { verifyPassword } = await import('../src/lib/crypto.ts');

const made = hashOf('correct horse battery');
assert.equal(await verifyPassword('correct horse battery', made), true, 'the server accepts the hash it writes');
assert.equal(await verifyPassword('wrong', made), false);

assert.equal(withValue('', 'A', '1'), 'A="1"\n');
assert.equal(withValue('B="2"\nA="old"\n', 'A', 'new'), 'B="2"\nA="new"\n', 'only the named line changes');
assert.equal(withValue('B=2', 'A', '1'), 'B=2\nA="1"\n', 'a missing final newline is not glued to');

/* Piped input is exactly how a password would arrive from somewhere it should not. */
const script = fileURLToPath(new URL('./setup-secrets.mjs', import.meta.url));
const piped = spawnSync(process.execPath, [script], { input: 'a-long-enough-password\n', encoding: 'utf8' });
assert.equal(piped.status, 1, 'refused without a terminal');
assert.match(piped.stderr, /Run this yourself/);

/* The way `pnpm setup:secrets` starts it: through the linked package folder. */
const linked = spawnSync(process.execPath, ['node_modules/@portfolio/core/scripts/setup-secrets.mjs'], { input: '', encoding: 'utf8' });
assert.equal(linked.status, 1, 'run through the link it still speaks, rather than doing nothing');
assert.match(linked.stderr, /Run this yourself/);

console.log('test-secrets: ok');
