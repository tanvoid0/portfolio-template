/**
 * Scrapes a LinkedIn profile page.
 *
 * Injected by the panel with chrome.scripting.executeScript, which hands back
 * the value of the last expression — so this file is one IIFE that returns the
 * capture, and there is no message passing anywhere in this extension.
 *
 * ponytail: LinkedIn's markup is generated and its class names are hashed, so
 * every structured selector below is best-effort and WILL rot on a redesign.
 * That is why `rawText` exists: the visible text of the page, captured whole.
 * When the selectors miss, the capture is still complete enough for the model
 * to read, and the fix is to improve the selectors at leisure rather than
 * urgently. If LinkedIn breaks this beyond repair, the upgrade path is their
 * own data export (Settings > Data privacy > Get a copy of your data), pasted
 * into the dashboard.
 */

(() => {
  /**
   * LinkedIn renders most text twice: once visible under `aria-hidden="true"`
   * and once for screen readers under `.visually-hidden`. Reading `innerText`
   * of the container therefore doubles everything. Prefer the visible copy.
   */
  const visibleText = (element) => {
    if (!element) return '';
    const preferred = element.querySelector('[aria-hidden="true"]');
    const text = (preferred ?? element).innerText ?? '';
    return text.replace(/\s+/g, ' ').trim();
  };

  const clean = (value) => (value ?? '').replace(/\s+/g, ' ').trim();

  /**
   * The `<section>` wrapping a profile block.
   *
   * The anchor is a `<div id="about">`-style marker LinkedIn keeps for its own
   * in-page navigation. It has outlived several redesigns of the class names
   * around it, which is why the lookup starts there and climbs.
   */
  const section = (id) => document.getElementById(id)?.closest('section') ?? null;

  /** The entries of a profile block, as flat records. */
  const entries = (id) => {
    const host = section(id);
    if (!host) return [];

    // The list of entries, not the section's own heading list.
    const items = host.querySelectorAll(':scope li');
    return [...items]
      .map((item) => {
        // Each entry is a stack of lines: title, then subtitle, then dates and
        // location, then any description. Reading them positionally is what
        // survives the class names changing.
        const lines = [...item.querySelectorAll('span[aria-hidden="true"], .t-bold, .t-normal')]
          .map((node) => clean(node.innerText))
          .filter(Boolean);

        // Adjacent duplicates are common where a bold span sits inside another
        // matched node.
        const unique = lines.filter((line, i) => line !== lines[i - 1]);
        if (!unique.length) return null;

        return {
          title: unique[0] ?? '',
          subtitle: unique[1] ?? '',
          meta: unique.slice(2, 4).join(' · '),
          detail: unique.slice(4).join(' '),
        };
      })
      .filter((entry) => entry && entry.title);
  };

  const top = document.querySelector('main') ?? document.body;

  return {
    name: clean(document.querySelector('h1')?.innerText),
    headline: visibleText(top.querySelector('.text-body-medium')),
    location: visibleText(top.querySelector('.text-body-small:not(.inline)')),
    about: visibleText(section('about')?.querySelector('.display-flex.full-width')) || visibleText(section('about')),
    experience: entries('experience'),
    education: entries('education'),
    skills: entries('skills').map((entry) => entry.title),
    certifications: entries('licenses_and_certifications'),

    /**
     * The safety net. Everything above can silently return empty after a
     * redesign; this cannot, short of the page not rendering at all. Capped
     * well under the route's 256KB body limit, with room for the rest.
     */
    rawText: clean(top.innerText).slice(0, 100_000),
    pageTitle: clean(document.title),
  };
})();
