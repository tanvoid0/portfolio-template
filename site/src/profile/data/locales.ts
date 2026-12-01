import { LOCALE } from '@lib/region';
import type { LocaleSpec } from '@lib/i18n';

/**
 * Languages this site is published in.
 *
 * One, for now. A single-locale site pays nothing for the machinery: `t()`
 * returns the only value it has, `<T>` renders one node with no wrapper, and
 * the header never draws a switch.
 *
 * ── Adding a second language ──────────────────────────────────────────────
 *
 * 1. Add its `LocaleSpec` below.
 * 2. Add its selector pair to the `html[data-lang=…]` block in
 *    `styles/global.css` — that rule is what hides the halves that do not
 *    match, and it fails *silently* (both languages render at once) if it is
 *    forgotten.
 * 3. Open the dashboard's translation panel. It walks the content, lists every
 *    field that is still a plain string, proposes a translation for each and
 *    saves nothing until it is accepted.
 *
 * Nothing in `data/` has to change first: every prose field is typed `L10n`
 * and holds a plain string, which renders in every locale until the day it
 * becomes a map. That is the whole reason this site can ship monolingual
 * without deciding it will stay that way.
 */
export const locales: readonly LocaleSpec[] = [
  { code: 'en', html: 'en', label: 'EN', ogLocale: LOCALE.replace('-', '_'), name: 'English' },
] as const;

/** The language everything falls back to. */
export const baseLocale = locales[0]!.code;

export type SiteLocale = (typeof locales)[number]['code'];
