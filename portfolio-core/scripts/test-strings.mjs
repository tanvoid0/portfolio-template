#!/usr/bin/env node
/**
 * Does the shared chrome speak every language this profile declares?
 *
 *   pnpm test:strings
 *
 * `src/lib/strings.ts` holds every word on the pages this package owns — the
 * access page, the token-gated record, the two error pages. It carries a fixed
 * set of languages, written by whoever needed them; a profile that declares a
 * locale this file has never heard of does not fail, it *degrades*: `t()` falls
 * back to the first variant present and the page renders in the wrong language,
 * quietly, on the one surface a recruiter is most likely to open.
 *
 * This turns that into a list. It is a report rather than a hard failure by
 * design — a new language is added to a profile first and translated after, and
 * a check that blocks the build in between only teaches people to skip checks.
 * It exits non-zero on one thing: a locale with NO shared strings at all, which
 * means every shared page is in the wrong language rather than patchy.
 */

import './use-fixture.mjs';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

const { strings } = await import('../src/lib/strings.ts');
const { locales, baseLocale } = await import('@profile/data/locales');

/**
 * Walks the strings tree and collects every leaf that is a locale map.
 *
 * A leaf is `{ en: '…', de: '…' }`. Anything else is a nesting level, which is
 * the same shape test-i18n's walker deals with — kept separate here because
 * this one reports per key rather than per gap.
 */
function leaves(node, path = '') {
  if (node === null || typeof node !== 'object') return [];

  const keys = Object.keys(node);
  const isLeaf = keys.length > 0 && keys.every((key) => typeof node[key] === 'string' && key.length <= 7);

  if (isLeaf) return [{ path, value: node }];

  return keys.flatMap((key) => leaves(node[key], path ? `${path}.${key}` : key));
}

const all = leaves(strings);
const problems = [];
let fatal = false;

for (const locale of locales) {
  const missing = all.filter(({ value }) => {
    const text = value[locale.code];
    return typeof text !== 'string' || !text.trim();
  });

  if (!missing.length) {
    console.log(`strings: ${locale.code} — all ${all.length} shared strings present`);
    continue;
  }

  if (missing.length === all.length) {
    fatal = true;
    problems.push(
      `${locale.code} (${locale.name}): NONE of the ${all.length} shared strings exist. ` +
        `Every page in @portfolio/core renders in ${baseLocale} for this locale.`,
    );
    continue;
  }

  problems.push(
    `${locale.code} (${locale.name}): ${missing.length} of ${all.length} missing — ` +
      missing
        .slice(0, 8)
        .map((entry) => entry.path)
        .join(', ') +
      (missing.length > 8 ? `, +${missing.length - 8} more` : ''),
  );
}

if (problems.length) {
  console.log('');
  for (const problem of problems) console.log(`  ${fatal ? '✗' : '!'} ${problem}`);
  console.log('\nAdd the variants to src/lib/strings.ts in @portfolio/core.');
}

if (fatal) process.exit(1);

console.log('strings: ok');
