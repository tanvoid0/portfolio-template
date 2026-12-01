/**
 * The language switch.
 *
 * Every language is already in the document. All this does is decide which one
 * is shown, by setting `data-lang` on `<html>`, and remember the choice.
 *
 * `<html lang>` is rewritten to match, so assistive technology is told what it
 * is actually being read rather than what the file happens to contain. Each
 * half of a pair carries its own `lang` attribute regardless — see `T.astro`.
 *
 * A site with one locale gets nothing: no listener, no storage write, and the
 * header renders no button in the first place.
 */

import { locales } from '@profile/data/locales';

const STORE_KEY = 'lang';

export function initLang(): void {
  if (locales.length < 2) return;

  const root = document.documentElement;
  const codes = locales.map((l) => l.code);

  function setLang(code: string): void {
    const spec = locales.find((l) => l.code === code) ?? locales[0]!;
    root.dataset.lang = spec.code;
    root.lang = spec.html;
    document.querySelectorAll<HTMLElement>('[data-lang-toggle]').forEach((button) => {
      // The switch offers the language you are not reading.
      const next = nextLocale(spec.code);
      button.setAttribute('aria-label', `${next.name} — ${next.label}`);
      button.dataset.langNext = next.code;
    });
    try {
      localStorage.setItem(STORE_KEY, spec.code);
    } catch {
      // Private browsing. The switch still works for this page view.
    }
  }

  function nextLocale(current: string) {
    const index = codes.indexOf(current);
    return locales[(index + 1) % locales.length]!;
  }

  const stored = (() => {
    try {
      return localStorage.getItem(STORE_KEY);
    } catch {
      return null;
    }
  })();

  if (stored && codes.includes(stored)) {
    setLang(stored);
  } else {
    // Only a first guess, and only when the browser asks for a language this
    // site actually has. Once the switch is used, the choice wins for good.
    const preferred = navigator.languages?.find((tag) =>
      codes.some((code) => tag.toLowerCase().split('-')[0] === code),
    );
    setLang(preferred ? preferred.toLowerCase().split('-')[0]! : locales[0]!.code);
  }

  document.querySelectorAll<HTMLElement>('[data-lang-toggle]').forEach((button) =>
    button.addEventListener('click', () => setLang(nextLocale(root.dataset.lang ?? locales[0]!.code).code)),
  );
}
