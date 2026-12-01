/**
 * Self-check for `src/lib/downloads.ts`: `/api/dl` must redirect only to
 * release assets of repositories the record links.
 *
 *   node node_modules/@portfolio/core/scripts/checks/downloads.mjs
 */

import '../use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('../ts-resolve.mjs', import.meta.url);

const { countedHref, isBot, publicPath, releaseAsset } = await import('../../src/lib/downloads.ts');

const record = JSON.stringify({
  projects: [{ repoUrl: 'https://github.com/me/app' }, { repoUrl: 'https://github.com/me/tool.git' }],
});
const dl = (repo) => `https://github.com/${repo}/releases/download/v1/setup.exe`;

assert.equal(releaseAsset(dl('me/app'), record), 'me/app/v1/setup.exe');
assert.equal(releaseAsset(dl('me/tool'), record), 'me/tool/v1/setup.exe');
for (const bad of [
  dl('evil/app'),
  dl('me/ap'),
  dl('me/app.js'),
  dl('m./app'),
  'https://github.com.evil.com/me/app/releases/download/v1/setup.exe',
  'https://x@github.com/me/app/releases/download/v1/setup.exe',
  'http://github.com/me/app/releases/download/v1/setup.exe',
  `${dl('me/app')}/../../../../../../evil/app`,
  'https://github.com/me/app',
  '/dashboard',
  '',
]) {
  assert.equal(releaseAsset(bad, record), null, bad);
}

assert.ok(isBot('Googlebot/2.1') && isBot('') && !isBot('Mozilla/5.0 (Windows NT 10.0) Firefox/130.0'));
assert.equal(countedHref(dl('me/app')), `/api/dl?url=${encodeURIComponent(dl('me/app'))}`);
assert.equal(countedHref('https://example.com/a.zip'), 'https://example.com/a.zip');

assert.equal(publicPath('/projects/shelf-finder'), '/projects/shelf-finder');
assert.equal(publicPath('/'), '/');
assert.equal(publicPath('/reading'), '/reading');
assert.equal(publicPath('/blog/a-post/'), '/blog/a-post');
assert.equal(publicPath(`/blog/${'a'.repeat(80)}`), `/blog/${'a'.repeat(80)}`, 'the longest slug is counted');
for (const bad of ['', '/dashboard', '/dashboard/content', '/access', '/r/abc', '/api/dl', '/a b', `/${'x'.repeat(101)}`]) {
  assert.equal(publicPath(bad), null, bad);
}

console.log('ok: downloads');
