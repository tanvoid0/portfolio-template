/**
 * Language support for the public pages.
 *
 * Every site declares its own locales in `@profile/data/locales`. A site with
 * one locale pays nothing: `t()` hands back the only value it has, `<T>`
 * renders one node with no wrapper, and the header never draws a switch.
 *
 * The model is "both languages in the document, CSS decides which is shown".
 * A crawler, a screen reader with JavaScript off and a reader who never finds
 * the toggle all get the full text. `scripts/lang.ts` sets `data-lang` on
 * `<html>` and the rule in each profile's `global.css` hides the halves that
 * do not match.
 *
 * Content is localised by *replacing a value with a map*, never by adding a
 * parallel `fooDe` field:
 *
 *   summary: 'Bread, baked daily.'                     // one language
 *   summary: { en: 'Bread, baked…', de: 'Brot, täglich…' }      // several
 *
 * Both are valid `L10n<string>`. That is what makes the language optional and
 * incremental — a field nobody has translated yet stays a plain string and
 * renders identically in every locale, and the dashboard's translation panel
 * is exactly the tool that turns the first form into the second.
 */

/** A value that may differ by locale. `T` is whatever the field held before. */
export type L10n<T = string> = T | Record<string, T>;

export interface LocaleSpec {
  /** Short key used in the data maps and in `data-lang`, e.g. `de`. */
  code: string;
  /** BCP-47 tag for `<html lang>` and `lang=` attributes, e.g. `de-DE`. */
  html: string;
  /** What the switch in the header says, e.g. `DE` or `中文`. */
  label: string;
  /** Open Graph form, e.g. `de_DE`. */
  ogLocale: string;
  /** Endonym, for `hreflang`-style labelling and the language list. */
  name: string;
}

/** True when the value carries per-locale variants rather than one string. */
export function isLocalised<T>(value: L10n<T> | undefined): value is Record<string, T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

/**
 * The value for one locale.
 *
 * Falls back to the first variant present rather than to a hard-coded base
 * locale: a field translated into German but not English should still render
 * something, and "something in the wrong language" beats an empty heading.
 */
export function t<T>(value: L10n<T> | undefined, locale: string): T | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isLocalised(value)) return value;
  return value[locale] ?? Object.values(value)[0];
}

/** `t()` with a guaranteed string result, for attributes and meta tags. */
export function ts(value: L10n<string> | undefined, locale: string, fallback = ''): string {
  return t(value, locale) ?? fallback;
}

/**
 * One entry per locale that has to be rendered separately.
 *
 * A plain (untranslated) value yields a single entry with `locale: null`,
 * which `<T>` renders without a `data-l` marker so it survives every switch.
 */
export function variants<T>(
  value: L10n<T> | undefined,
  locales: readonly LocaleSpec[],
): { locale: LocaleSpec | null; value: T }[] {
  if (value === undefined || value === null) return [];
  if (!isLocalised(value)) return [{ locale: null, value }];

  const out: { locale: LocaleSpec | null; value: T }[] = [];
  for (const spec of locales) {
    const variant = value[spec.code];
    if (variant !== undefined) out.push({ locale: spec, value: variant });
  }
  // A map whose keys are all unknown to this site would otherwise render as
  // nothing at all, which is worse than showing the one value it has.
  if (!out.length) out.push({ locale: null, value: Object.values(value)[0]! });
  return out;
}

/**
 * Builds a localisation map by running `fn` once per locale.
 *
 * For values that are computed rather than written: a formatted date, a
 * pluralised count, a duration. `eachLocale(spec => date.toLocaleDateString(
 * spec.html))` gives a map `<T>` can render like any other.
 */
export function eachLocale<T>(
  locales: readonly LocaleSpec[],
  fn: (locale: LocaleSpec) => T,
): Record<string, T> {
  return Object.fromEntries(locales.map((spec) => [spec.code, fn(spec)]));
}

/**
 * Rewrites a value so it carries `locale`, keeping whatever was there.
 *
 * Used by the translation route: it receives content where a field is either a
 * plain string or a partial map, and has to add one language without losing
 * the others.
 */
export function withLocale<T>(value: L10n<T> | undefined, locale: string, translated: T, base: string): L10n<T> {
  if (value === undefined || value === null) return { [locale]: translated } as Record<string, T>;
  if (!isLocalised(value)) return { [base]: value, [locale]: translated } as Record<string, T>;
  return { ...value, [locale]: translated };
}

/* -------------------------------------------------------------------------- */
/* coverage — what the dashboard's translation panel counts                    */
/* -------------------------------------------------------------------------- */

export interface Gap {
  /** Dotted path into the content object, e.g. `employment.0.summary`. */
  path: string;
  /** The text to translate, in the base locale. */
  source: string;
  /** True when the field is still a plain string, i.e. never localised. */
  plain: boolean;
}

/**
 * Fields that are deliberately never translated: identifiers, codes, dates,
 * URLs, proper names of things. Translating "HACCP" or an ISO month is a
 * bug, not a feature, so the walker refuses to see them.
 *
 * ponytail: a key-name deny-list rather than a schema. It is the whole reason
 * `L10n` is a value-shape and not a field-name convention — if a profile needs
 * a subtler rule, it makes the field a map by hand and the walker respects it.
 */
const NEVER_TRANSLATE = new Set([
  'id',
  'code',
  'countryCode',
  'country',
  'start',
  'end',
  'date',
  'taken',
  'year',
  'years',
  'period',
  'term',
  'email',
  'linkedin',
  'github',
  'scholar',
  'orcid',
  'url',
  'src',
  'link',
  'links',
  'bibtex',
  'swatch',
  'ratio',
  'exif',
  'name',
  'firstName',
  'lastName',
  'fullName',
  'authors',
  'venue',
  'venueFull',
  'designation',
  'family',
  'manufacturer',
  'variants',
  'company',
  'companyShort',
  'institution',
  'organisation',
  'tags',
  'keywords',
  'stack',
  'skills',
  'icon',
  'ornament',
  'teaser',
  'status',
  'kind',
  'depth',
  'scale',
  'category',
  'level',
  'rating',
  'value',
  'unit',
  'languagesSpoken',
]);

/**
 * The rule that decides which language is *displayed*.
 *
 * Every language is in the document; `scripts/lang.ts` sets `data-lang` on
 * `<html>` and this hides the halves that do not match. It used to be written
 * by hand in each profile's stylesheet, one selector pair per locale, which
 * made adding a language a two-file job where the second file failed silently:
 * forget it and the page renders every language at once, with nothing in the
 * console and every test still green.
 *
 * Generating it from `data/locales.ts` removes the failure mode rather than
 * documenting it. Emitted by each profile's `Base.astro` as an inline style —
 * it is four short rules, and a request for them would arrive after the text.
 */
export function langCss(locales: readonly LocaleSpec[]): string {
  if (locales.length < 2) {
    // One language: nothing to hide, and a rule that hides nothing is a rule
    // somebody will later have to read to find out that it does nothing.
    return '';
  }

  const selectors = locales
    .map((locale) => `html[data-lang='${locale.code}'] [data-l]:not([data-l='${locale.code}'])`)
    .join(',');

  return `${selectors}{display:none}`;
}

/** No profile-specific additions. Hoisted so recursion does not allocate one. */
const NO_EXTRA: ReadonlySet<string> = new Set();

/**
 * Walks any content object and reports every string that is missing `locale`.
 *
 * Both the API route and the dashboard use it, so "17 of 240 strings missing"
 * and the list the model is asked to fill can never disagree.
 *
 * `skip` is the profile's own additions to `NEVER_TRANSLATE`. The list above is
 * this package's, and it cannot know every key a profile invents.
 * A profile that has to edit shared code to stop its own nouns being offered
 * for translation is a profile the contract has failed, so it passes them in
 * instead: `theme.i18n.neverTranslateKeys`, threaded through by the caller.
 */
export function findGaps(
  node: unknown,
  locale: string,
  base: string,
  path = '',
  skip: ReadonlySet<string> = NO_EXTRA,
): Gap[] {
  if (typeof node === 'string') {
    // A plain string shows in every language, the base one included — so it is
    // only a gap when somebody is asking for a language it does not have.
    return locale !== base && node.trim() ? [{ path, source: node, plain: true }] : [];
  }

  if (Array.isArray(node)) {
    return node.flatMap((item, i) =>
      findGaps(item, locale, base, path ? `${path}.${i}` : String(i), skip),
    );
  }

  if (node === null || typeof node !== 'object') return [];

  const record = node as Record<string, unknown>;

  // A localisation map: the only question is whether this locale is present.
  if (looksLocalised(record, base)) {
    if (typeof record[locale] === 'string' && (record[locale] as string).trim()) return [];
    const source = (record[base] ?? Object.values(record)[0]) as string | undefined;
    return source?.trim() ? [{ path, source, plain: false }] : [];
  }

  return Object.entries(record).flatMap(([key, value]) =>
    NEVER_TRANSLATE.has(key) || skip.has(key)
      ? []
      : findGaps(value, locale, base, path ? `${path}.${key}` : key, skip),
  );
}

/**
 * A map is a localisation map when it holds the base locale and nothing but
 * short language keys. Content objects have `id`, `title`, `status` and so on,
 * so the two are not confusable in practice.
 */
function looksLocalised(record: Record<string, unknown>, base: string): boolean {
  const keys = Object.keys(record);
  return (
    keys.length > 0 &&
    keys.includes(base) &&
    keys.every((key) => key.length <= 7 && typeof record[key] === 'string')
  );
}

/** Reads a dotted path produced by `findGaps`. */
export function readPath(root: unknown, path: string): unknown {
  return path
    .split('.')
    .filter(Boolean)
    .reduce<unknown>((node, key) => (node as Record<string, unknown>)?.[key], root);
}

/**
 * Writes `translated` at a dotted path, turning the value into a map if it is
 * still a plain string. Mutates `root` — the callers own a fresh clone.
 */
export function writePath(root: unknown, path: string, locale: string, base: string, translated: string): void {
  const keys = path.split('.').filter(Boolean);
  const last = keys.pop();
  if (!last) return;

  const parent = keys.reduce<any>((node, key) => node?.[key], root);
  if (!parent) return;

  parent[last] = withLocale(parent[last] as L10n<string> | undefined, locale, translated, base);
}
