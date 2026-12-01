import type { APIRoute } from 'astro';
import { fail } from '../../lib/http';
import { readPublicContent } from '../../lib/records';
import { countUnique, TOTAL } from '../../lib/count';
import { DL_COUNT, releaseAsset } from '../../lib/downloads';

export const prerender = false;

/** Count one download per visitor per day per file, then send them to GitHub. */
export const GET: APIRoute = async ({ request, url }) => {
  const target = url.searchParams.get('url') ?? '';
  const { defaultContent } = await import('../../lib/content');
  const content = (await readPublicContent().catch(() => null)) ?? defaultContent;
  const asset = releaseAsset(target, JSON.stringify(content));
  if (!asset) return fail(404, 'No such download.');

  await countUnique(request, asset, [`${DL_COUNT}${asset}`, TOTAL.downloads]);

  return new Response(null, {
    status: 302,
    headers: { Location: new URL(target).href, 'Cache-Control': 'no-store' },
  });
};
