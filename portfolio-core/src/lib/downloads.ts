/**
 * What `/api/dl` will redirect to and count. No imports, so
 * `scripts/checks/downloads.mjs` can run it under plain node.
 */

/** Keys under this prefix hold one counter per release asset, kept for good. */
export const DL_COUNT = 'dl:count:';

/** Link crawlers and scripts follow the link without anyone downloading. */
export const isBot = (userAgent: string): boolean =>
  !userAgent || /bot|crawl|spider|preview|slurp|curl|wget|headless|facebookexternalhit/i.test(userAgent);

/**
 * `owner/repo/tag/file` for a GitHub release asset of a repository the record
 * links, otherwise null. The record check is what stops this being an open
 * redirect: anybody can publish a release on GitHub, and a link on this domain
 * must not hand it out.
 */
export function releaseAsset(url: string, recordJson: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== 'https://github.com' || parsed.username || parsed.password) return null;

  // Lengths are bounded because each distinct name becomes a stored counter, and anyone can invent names.
  const match = /^\/([\w.-]{1,40}\/[\w.-]{1,100})\/releases\/download\/([^/]{1,100})\/([^/]{1,150})$/.exec(parsed.pathname);
  if (!match) return null;
  const [, repo, tag, file] = match;

  const linked = new RegExp(`github\\.com/${repo.replace(/\./g, '\\.')}(?![\\w-]|\\.(?!git\\b)\\w)`, 'i');
  return linked.test(recordJson) ? `${repo}/${tag}/${file}` : null;
}

/**
 * A public page's path as it is counted, or null for anything private or odd.
 * A trailing slash is dropped, so one page keeps one number.
 */
export const publicPath = (path: string): string | null => {
  const page = path.replace(/(.)\/$/, '$1');
  return /^\/[a-z0-9\/_-]{0,100}$/i.test(page) && !/^\/(api|dashboard|access|r)(\/|$)/i.test(page) ? page : null;
};

/** The route a public page links to instead of GitHub. Other hosts pass through. */
export const countedHref = (url: string): string =>
  url.startsWith('https://github.com/') ? `/api/dl?url=${encodeURIComponent(url)}` : url;
