import type { APIRoute } from 'astro';
import { fail, json, sameOriginOk } from '../../lib/http';
import { getStore, isMissingStoreOnVercel } from '../../lib/store';
import { countUnique, PV_COUNT, TOTAL } from '../../lib/count';
import { publicPath } from '../../lib/downloads';

export const prerender = false;

/**
 * Counts one view of a public page and answers with the site's two public
 * totals, plus the page's own count where it is a blog post.
 */
export const POST: APIRoute = async ({ request, url }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');
  /* Nowhere to keep a count: say none, and the footer shows nothing. */
  if (isMissingStoreOnVercel()) return json({ ok: true, views: 0, downloads: 0 });

  // ponytail: any well-formed path is counted, so a script can invent pages up
  // to the rate limit. Check against the sitemap if the list ever fills with junk.
  const path = publicPath(url.searchParams.get('path') ?? '');
  if (path) await countUnique(request, path, [`${PV_COUNT}${path}`, TOTAL.views]);

  const store = getStore();
  const read = async (key: string) => Number(await store.get<number>(key).catch(() => 0)) || 0;
  const [views, downloads] = await Promise.all([TOTAL.views, TOTAL.downloads].map(read));
  const page = path?.startsWith('/blog/') ? await read(`${PV_COUNT}${path}`) : undefined;
  return json({ ok: true, views, downloads, page });
};
