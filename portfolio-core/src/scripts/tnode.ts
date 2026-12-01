/**
 * `<T>` for code that runs in the browser.
 *
 * The access page and the token-gated record are built with DOM APIs rather
 * than markup, and they still have to say the same thing in every language the
 * site declares. These return a fragment holding one `[data-l]` span per
 * locale, which the same CSS rule then filters — so client-rendered text and
 * server-rendered text behave identically and neither knows which language is
 * being displayed.
 *
 * Text is set with `textContent`, never `innerHTML`: values reaching these
 * helpers include content from the store.
 */

import { variants, type L10n, type LocaleSpec } from '../lib/i18n';

/** One node per language, or a bare text node for an untranslated value. */
export function tnode(value: L10n | undefined, locales: readonly LocaleSpec[]): Node {
  const parts = variants(value, locales);
  const fragment = document.createDocumentFragment();

  if (parts.length === 1 && parts[0]!.locale === null) {
    fragment.append(document.createTextNode(parts[0]!.value));
    return fragment;
  }

  for (const { locale, value: text } of parts) {
    const span = document.createElement('span');
    if (locale) {
      span.dataset.l = locale.code;
      span.lang = locale.html;
    }
    span.textContent = text;
    fragment.append(span);
  }
  return fragment;
}

/**
 * The same, for a value computed per language — a formatted date, a count.
 * `build` receives the locale code and its BCP-47 tag.
 */
export function tnodeEach(
  locales: readonly LocaleSpec[],
  build: (code: string, tag: string) => string,
): Node {
  const fragment = document.createDocumentFragment();
  for (const locale of locales) {
    const span = document.createElement('span');
    if (locales.length > 1) {
      span.dataset.l = locale.code;
      span.lang = locale.html;
    }
    span.textContent = build(locale.code, locale.html);
    fragment.append(span);
  }
  return fragment;
}

/** Replaces an element's contents with a localised value. */
export function setText(el: HTMLElement | null, value: L10n | undefined, locales: readonly LocaleSpec[]): void {
  el?.replaceChildren(tnode(value, locales));
}
