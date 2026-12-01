/**
 * The two decisions the panel makes before it touches anything: which scraper
 * a page gets, and whether a server URL is safe to send a key to.
 *
 * Split out of the panel only so `test-match.mjs` can run them under plain node
 * — nothing here touches `chrome.*` or the DOM.
 */

/**
 * Which scraper handles which page. A new site is a file plus a line here.
 * `match` is a host suffix, so `www.` and country subdomains work. `path` is an
 * optional regex the pathname must satisfy as well.
 *
 * `path` is not decoration. Without it the LinkedIn profile reader claimed
 * every page on the domain — feed, search, jobs, messaging — and on all of them
 * returned a structured result with every field empty, labelled `linkedin` as
 * though a profile had been read. Worse, `rawText` on the feed is thousands of
 * characters of OTHER PEOPLE'S posts, names and comments, which have no
 * business being relayed into somebody's portfolio record.
 *
 * A reader now claims only the pages it can actually read. Everything else
 * falls through to the generic one, where the panel says plainly that it is
 * about to send page text rather than a profile.
 */
export const SCRAPERS = [
  {
    match: 'linkedin.com',
    path: /^\/in\//,
    source: 'linkedin',
    file: 'scrapers/linkedin.js',
    label: 'a LinkedIn profile',
  },
  /* Covers both `/jobs/view/<id>` and `/jobs/search-results/?currentJobId=…`,
     which render the same advert in different furniture. Bare `/jobs/` is
     excluded by the `.+` — it is a landing page with no advert on it. */
  {
    match: 'linkedin.com',
    path: /^\/jobs\/.+/,
    source: 'linkedin-job',
    file: 'scrapers/linkedin-job.js',
    label: 'a job advert',
  },
  /* `indeed.com` is a host suffix, so `uk.`, `www.` and every other country
     subdomain land here. `/viewjob` is the permalink; `/jobs` is the search
     page, which renders the advert in a right-hand pane and is where the
     generic reader would otherwise sweep in every listing beside it. A `/jobs`
     page with no advert selected still reaches this scraper and comes back with
     an empty title and no description, which `coerceJob` refuses. */
  {
    match: 'indeed.com',
    path: /^\/(viewjob|jobs)\b/,
    source: 'indeed-job',
    file: 'scrapers/indeed-job.js',
    label: 'a job advert',
  },
];

/** Used for any host with no entry above. */
export const FALLBACK = { source: 'page', file: 'scrapers/page.js', label: 'the page text' };

/**
 * The scraper for a URL, or null when the page cannot be read at all.
 *
 * `chrome://`, `about:` and the Web Store are refused by the browser itself —
 * an injection there fails with an opaque error, so they are ruled out here
 * where the panel can say something useful instead.
 */
export function scraperFor(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.hostname === 'chromewebstore.google.com' || url.hostname === 'chrome.google.com') {
    return null;
  }

  const host = url.hostname;
  const matched = SCRAPERS.find(
    (entry) =>
      (host === entry.match || host.endsWith(`.${entry.match}`)) &&
      (!entry.path || entry.path.test(url.pathname)),
  );
  return matched ?? FALLBACK;
}

/**
 * The server origin, or null when it is not one we will send a key to.
 *
 * Plain http is refused except on localhost: the ingest key travels in an
 * Authorization header, and sending it in clear over the network would hand it
 * to anything on the path. Localhost never leaves the machine.
 */
export function normaliseServer(value) {
  let url;
  try {
    url = new URL(String(value ?? '').trim());
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  return url.origin;
}
