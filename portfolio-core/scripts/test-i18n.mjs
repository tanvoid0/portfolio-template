/**
 * Self-check for the language layer.
 *
 * The properties that matter: an untranslated value must render unchanged in
 * every language, a gap must be *found* before it can be filled, and filling
 * one must never lose the language that was already there.
 *
 *   node scripts/test-i18n.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

const { t, ts, variants, isLocalised, eachLocale, withLocale, findGaps, readPath, writePath } =
  await import('../src/lib/i18n.ts');

const LOCALES = [
  { code: 'en', html: 'en-GB', label: 'EN', ogLocale: 'en_GB', name: 'English' },
  { code: 'de', html: 'de-DE', label: 'DE', ogLocale: 'de_DE', name: 'Deutsch' },
];

/* -- reading --------------------------------------------------------------- */

assert.equal(t('RM60', 'de'), 'RM60', 'a plain value is the same in every language');
assert.equal(t({ en: 'Overview', de: 'Übersicht' }, 'de'), 'Übersicht');
assert.equal(
  t({ en: 'Overview', de: 'Übersicht' }, 'zh'),
  'Overview',
  'an unknown language falls back to the first variant rather than to nothing',
);
assert.equal(ts(undefined, 'en'), '', 'a missing value is an empty string, never "undefined"');
assert.deepEqual(t({ en: ['a'], de: ['b'] }, 'de'), ['b'], 'lists localise like strings');
assert.deepEqual(t(['a', 'b'], 'de'), ['a', 'b'], 'a plain list is not mistaken for a map');

assert.equal(isLocalised({ en: 'x' }), true);
assert.equal(isLocalised('x'), false);
assert.equal(isLocalised(['x']), false, 'an array is a value, not a map');

/* -- rendering ------------------------------------------------------------- */

const plain = variants('RM60', LOCALES);
assert.equal(plain.length, 1, 'an untranslated value renders once');
assert.equal(plain[0].locale, null, 'and carries no marker, so no switch can hide it');

const pair = variants({ en: 'Sample', de: 'Muster' }, LOCALES);
assert.deepEqual(
  pair.map((p) => [p.locale.code, p.value]),
  [
    ['en', 'Sample'],
    ['de', 'Muster'],
  ],
  'variants come back in the order the site declares its languages',
);

assert.deepEqual(
  variants({ fr: 'Flotte' }, LOCALES).map((p) => p.value),
  ['Flotte'],
  'a map with no language this site knows still renders something',
);

assert.deepEqual(eachLocale(LOCALES, (l) => l.code.toUpperCase()), { en: 'EN', de: 'DE' });

/* -- writing --------------------------------------------------------------- */

assert.deepEqual(
  withLocale('Overview', 'de', 'Übersicht', 'en'),
  { en: 'Overview', de: 'Übersicht' },
  'translating a plain string keeps the original as the base language',
);
assert.deepEqual(
  withLocale({ en: 'Overview', zh: '概览' }, 'de', 'Übersicht', 'en'),
  { en: 'Overview', zh: '概览', de: 'Übersicht' },
  'and never drops a language that was already there',
);

/* -- gaps ------------------------------------------------------------------ */

const content = {
  profile: {
    name: 'Jordan Sample',
    headline: { en: 'Landscape Gardener', de: 'Landschaftsgärtner' },
    summary: 'Ten years of baking sourdough bread.',
    email: 'x@example.com',
    countryCode: 'DE',
  },
  employment: [
    {
      id: 'bakery',
      company: 'Bäckerei Beispiel GmbH',
      start: '2018-05',
      tags: ['Sourdough'],
      role: { en: 'Baker' },
      summary: { en: 'Baking.', de: 'Backen.' },
    },
  ],
};

const gaps = findGaps(content, 'de', 'en');
const paths = gaps.map((gap) => gap.path).sort();

assert.deepEqual(
  paths,
  ['employment.0.role', 'profile.summary'],
  'only the untranslated prose is reported',
);

const summaryGap = gaps.find((gap) => gap.path === 'profile.summary');
assert.equal(summaryGap.plain, true, 'a bare string is reported as never localised');
assert.equal(summaryGap.source, 'Ten years of baking sourdough bread.');
assert.equal(
  gaps.find((gap) => gap.path === 'employment.0.role').plain,
  false,
  'a map missing one language is a hole, not a fresh translation',
);

assert.equal(findGaps(content, 'en', 'en').length, 0, 'the base language is never missing');

/* Round trip: find a gap, fill it, and it stops being a gap. */
assert.equal(readPath(content, 'profile.summary'), 'Ten years of baking sourdough bread.');

const filled = structuredClone(content);
for (const gap of findGaps(filled, 'de', 'en')) {
  writePath(filled, gap.path, 'de', 'en', `[de] ${gap.source}`);
}

assert.equal(findGaps(filled, 'de', 'en').length, 0, 'filling every gap closes every gap');
assert.deepEqual(readPath(filled, 'profile.summary'), {
  en: 'Ten years of baking sourdough bread.',
  de: '[de] Ten years of baking sourdough bread.',
});
assert.deepEqual(readPath(filled, 'employment.0.role'), { en: 'Baker', de: '[de] Baker' });
assert.equal(
  readPath(filled, 'profile.name'),
  'Jordan Sample',
  'a name is left alone by the whole round trip',
);
assert.deepEqual(readPath(filled, 'employment.0.tags'), ['Sourdough'], 'and so are the tags');

console.log(`i18n: all checks passed (${gaps.length} gaps found and closed)`);
