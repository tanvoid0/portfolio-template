/**
 * Self-check for the shadcn-style primitives in `src/ui/`: `variants()` honours
 * its defaults, every `button()` variant and size gives a class string of its
 * own (so one that stopped doing anything is caught here and not on a page
 * nobody has opened), a credential's status picks the badge tone it should,
 * and every token alias in `chrome.css` points at a colour this site's own
 * `@theme` defines.
 *
 * No DOM, no network. Run from a site root, like the other checks.
 *
 *   node node_modules/@portfolio/core/scripts/checks/ui.mjs
 */

import '../use-fixture.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { register } from 'node:module';
import { resolve } from 'node:path';

register('../ts-resolve.mjs', import.meta.url);

const load = (file) => import(new URL(`../../src/ui/${file}`, import.meta.url).href);
const { variants, cx } = await load('variants.ts');
const { button } = await load('button.ts');
const { badge } = await load('badge.ts');
const { alert } = await load('alert.ts');
const { input } = await load('field.ts');
const { tokenStatus } = await import(new URL('../../src/scripts/dashboard/token-shared.ts', import.meta.url).href);

/* --- variants() ----------------------------------------------------------- */

const demo = variants({
  base: 'b',
  variants: { tone: { a: 'tone-a', b: 'tone-b' }, wide: { true: 'wide' } },
  defaultVariants: { tone: 'a' },
});
assert.equal(demo(), 'b tone-a', 'defaults apply with no props');
assert.equal(demo({ tone: undefined }), 'b tone-a', 'undefined falls back to the default');
assert.equal(demo({ tone: 'b' }), 'b tone-b', 'a prop beats the default');
assert.equal(demo({ wide: true }), 'b tone-a wide', 'a boolean group');
assert.equal(demo({ wide: false }), 'b tone-a', 'false with no false entry adds nothing');
assert.equal(demo({ class: 'x' }), 'b tone-a x', 'class is appended');
assert.equal(demo({ class: null }), 'b tone-a', 'a null class is ignored');
assert.equal(cx('a', false, null, undefined, '', 'b'), 'a b');

/* --- button() ------------------------------------------------------------- */

const seen = new Map();
for (const variant of ['primary', 'secondary', 'ghost', 'danger']) {
  for (const size of ['sm', 'md', 'icon']) {
    const cls = button({ variant, size });
    assert.ok(cls.split(' ').includes('btn'), `${variant}/${size} keeps the profile's btn class`);
    assert.ok(!seen.has(cls), `${variant}/${size} is the same as ${seen.get(cls)}`);
    seen.set(cls, `${variant}/${size}`);
  }
}
assert.equal(button(), 'btn', 'the default is the plain secondary md button');
assert.equal(button(), button({ variant: 'secondary', size: 'md', busy: false }));
assert.ok(button({ variant: 'primary' }).includes('btn-primary'));
assert.ok(button({ variant: 'danger' }).includes('hover:!text-caution'));
assert.notEqual(button({ busy: true }), button(), 'busy is a variant of its own');
assert.ok(button({ size: 'sm', class: 'mt-2 w-full' }).endsWith(' mt-2 w-full'));

/* --- the other helpers ---------------------------------------------------- */

assert.equal(badge(), 'annunciator');
assert.equal(badge({ tone: 'ok' }), 'annunciator annunciator-ok');
assert.notEqual(badge({ tone: 'danger' }), badge({ tone: 'idle' }));
assert.ok(alert().includes('text-caution'), 'an alert is an error unless it says otherwise');
assert.ok(alert({ tone: 'notice' }).includes('text-amber'));
assert.notEqual(alert({ size: 'md' }), alert());
assert.equal(input(), 'field', 'a control is the profile\'s own field look');
assert.equal(input({ row: true }), 'field !mt-0', 'in a row the gap a stacked form leaves is dropped');
assert.equal(input({ row: false }), input());
assert.ok(input({ row: true, class: 'w-auto' }).endsWith(' w-auto'), 'class is appended to a row control');

/* A credential's status is shown as a badge, and each state picks its own tone. */
const day = 864e5;
const [past, future] = [new Date(Date.now() - day).toISOString(), new Date(Date.now() + day).toISOString()];
const status = (token) => tokenStatus({ revokedAt: null, expiresAt: future, ...token });
assert.deepEqual(status({ revokedAt: past }), { label: 'Revoked', cls: badge({ tone: 'danger' }) });
assert.deepEqual(status({ expiresAt: past }), { label: 'Expired', cls: badge({ tone: 'idle' }) });
assert.deepEqual(status({ maxViews: 2, views: 2 }), { label: 'Exhausted', cls: badge({ tone: 'idle' }) });
assert.deepEqual(status({}), { label: 'Active', cls: badge({ tone: 'ok' }) });
assert.equal(status({ expiresAt: null }).label, 'Active', 'a link with no expiry does not expire');

/* --- token aliases -------------------------------------------------------- */

const chrome = await readFile(new URL('../../src/styles/chrome.css', import.meta.url), 'utf8');
for (const name of [
  'background', 'foreground', 'card', 'popover', 'primary', 'primary-foreground', 'secondary',
  'muted', 'muted-foreground', 'destructive', 'border', 'input', 'ring', 'radius',
]) {
  assert.ok(chrome.includes(`--${name}:`), `chrome.css is missing the --${name} alias`);
}

// Only when run from a site root, where the profile's own theme can be read.
const themePath = resolve(process.cwd(), 'src/profile/styles/global.css');
if (existsSync(themePath)) {
  const css = await readFile(themePath, 'utf8');
  const open = css.indexOf('@theme');
  const theme = css.slice(css.indexOf('{', open) + 1, css.indexOf('\n}', open));
  const defined = new Set([...theme.matchAll(/(--color-[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  for (const [, alias, target] of chrome.matchAll(/^\s+--([a-z-]+):\s*var\((--color-[a-z0-9-]+)\);/gm)) {
    assert.ok(defined.has(target), `--${alias} points at ${target}, which this profile's @theme does not define`);
  }
}

console.log('ui: all checks passed');
