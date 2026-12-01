#!/usr/bin/env node
/**
 * Checks a profile's palette contract.
 *
 *   pnpm test:palette
 *
 * A colour has to exist twice: once in `src/profile/palette.ts`, which the
 * social cards, the email, the favicon and the theme-colour meta import, and
 * once in the `@theme` block of `src/profile/styles/global.css`, which is what
 * Tailwind compiles its utilities from. Tailwind cannot import TypeScript and
 * TypeScript cannot be read by the browser, so neither copy can be removed.
 *
 * This makes the duplication safe rather than pretending it is not there:
 *
 *   1. Every one of the fifteen contract tokens exists. The shared dashboard,
 *      access and error pages are written against those names for every
 *      profile, so a missing one is an unstyled shared page.
 *   2. Every `--color-*` in `@theme` matches the palette entry it names.
 *      `--color-line-bright` ⇄ `lineBright`, `--color-hull-2` ⇄ `hull2`.
 *   3. Nothing in `@theme` names a colour the palette has never heard of.
 *
 * The reverse is allowed: the palette may carry colours that no Tailwind
 * utility needs — an email background, a gradient stop inside one SVG.
 */

import './use-fixture.mjs';
import { register } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

register('./ts-resolve.mjs', import.meta.url);

/** The names every profile must define. See PALETTE.md. */
const CONTRACT = [
  'void',
  'hull',
  'hull2',
  'hull3',
  'line',
  'lineBright',
  'ink',
  'inkDim',
  'inkFaint',
  'amber',
  'amberDim',
  'signal',
  'signalDim',
  'caution',
  'data',
];

/** `--color-line-bright` → `lineBright`, `--color-hull-2` → `hull2`. */
export const toKey = (cssName) =>
  cssName.replace(/^--color-/, '').replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());

/**
 * The `--color-*` declarations of the first `@theme` block.
 *
 * Deliberately not a CSS parser: the block is a flat list of `--name: value;`
 * lines by construction, and a real parser would be a dependency for the sake
 * of a file this script also fails on if it ever stops being flat.
 */
export function themeColors(css) {
  const open = css.indexOf('@theme');
  if (open === -1) throw new Error('no @theme block in global.css');
  const body = css.slice(css.indexOf('{', open) + 1, css.indexOf('\n}', open));
  const out = {};
  for (const [, name, value] of body.matchAll(/(--color-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    out[name] = value.trim().replace(/\s*\/\*.*$/, '').toLowerCase();
  }
  return out;
}

/* -------------------------------------------------------------------------- */

// cwd, not import.meta.url: pnpm links this package in as a symlink under
// .pnpm and the site cannot be walked back up to. Every check runs from the
// site root through `pnpm run`.
const root = process.cwd();
const { palette } = await import('@profile/palette');
const css = await readFile(resolve(root, 'src/profile/styles/global.css'), 'utf8');
const theme = themeColors(css);

const problems = [];

for (const key of CONTRACT) {
  if (!(key in palette)) problems.push(`palette.ts is missing the contract token \`${key}\``);
  if (!(`--color-${key.replace(/[A-Z0-9]/g, (c) => `-${c.toLowerCase()}`)}` in theme)) {
    problems.push(`global.css @theme is missing --color-${key} (the shared pages use it)`);
  }
}

for (const [cssName, cssValue] of Object.entries(theme)) {
  const key = toKey(cssName);
  const value = palette[key];
  if (value === undefined) {
    problems.push(`${cssName} has no \`${key}\` in palette.ts — add it there, or drop the token`);
  } else if (value.toLowerCase() !== cssValue) {
    problems.push(`${cssName} is ${cssValue} but palette.${key} is ${value}`);
  }
}

if (problems.length) {
  console.error('palette contract broken:\n');
  for (const p of problems) console.error(`  ✗ ${p}`);
  console.error('\nEdit src/profile/palette.ts and mirror it into the @theme block.');
  process.exit(1);
}

const extras = Object.keys(palette).length - Object.keys(theme).length;
console.log(
  `ok — ${Object.keys(theme).length} tokens agree between palette.ts and @theme` +
    (extras > 0 ? `, ${extras} palette-only` : ''),
);

/* Self-check of the two pure functions: `node check-palette.mjs --self-test` */
if (process.argv.includes('--self-test')) {
  const { strictEqual, deepStrictEqual } = await import('node:assert/strict');
  strictEqual(toKey('--color-line-bright'), 'lineBright');
  strictEqual(toKey('--color-hull-2'), 'hull2');
  strictEqual(toKey('--color-void'), 'void');
  deepStrictEqual(themeColors('@theme {\n  --color-void: #FFF; /* note */\n  --font-x: y;\n}\n'), {
    '--color-void': '#fff',
  });
  console.log('ok — self-test');
}
