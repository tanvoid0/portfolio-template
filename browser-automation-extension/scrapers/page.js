/**
 * The fallback scraper: any page at all.
 *
 * Used whenever no site-specific scraper matches, which makes the extension
 * useful beyond LinkedIn on day one — a job advert, a company's about page, a
 * conference bio. Structure is not worth guessing at on an arbitrary page, so
 * this takes the readable text and the metadata that is standardised, and stops
 * there.
 */

(() => {
  const clean = (value) => (value ?? '').replace(/\s+/g, ' ').trim();
  const meta = (name) =>
    clean(
      document.querySelector(`meta[property="${name}"]`)?.content ??
        document.querySelector(`meta[name="${name}"]`)?.content,
    );

  // `main` and `article` are the semantic containers; falling back to body
  // means a page that uses neither still captures, with more chrome in it.
  const root =
    document.querySelector('main') ?? document.querySelector('article') ?? document.body;

  return {
    pageTitle: clean(document.title),
    description: meta('og:description') || meta('description'),
    siteName: meta('og:site_name'),
    heading: clean(document.querySelector('h1')?.innerText),
    rawText: clean(root.innerText).slice(0, 100_000),
  };
})();
