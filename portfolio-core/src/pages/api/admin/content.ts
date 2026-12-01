import type { APIRoute } from 'astro';
import { fail, ok, json, readJsonBody, sameOriginOk } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { clearPublicContent, readPublicContent, writePublicContent } from '../../../lib/records';
import { defaultContent, deployHook, markPublished, markSaved, readContentState, triggerRebuild } from '../../../lib/content';
import { contentProblems } from '@profile/data/schema';
import { getPath } from '../../../lib/chat';
import type { SiteContent } from '@profile/data/types';

export const prerender = false;

/**
 * Public content editing.
 *
 * Saving writes to the database; it does NOT change the live site on its own, because the
 * public pages are static HTML. `?publish=1` additionally pings the Vercel
 * deploy hook to rebuild, which is what makes the change visible (and
 * indexable).
 */

export const GET: APIRoute = async ({ request, url }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const stored = await readPublicContent<SiteContent>();

  /* `?path=profile.summary` answers with that sub-tree alone. It is the
     assistant's path grammar, so a position or a member's `id` both work, and a
     rewrite of one field no longer means reading the whole record to find it. */
  const path = url.searchParams.get('path');
  if (path) {
    let value: unknown;
    try {
      value = getPath(stored ?? defaultContent, path);
    } catch (error) {
      return fail(400, (error as Error).message);
    }
    return value === undefined ? fail(404, `No content at "${path}".`) : ok({ path, value });
  }

  return json({
    ok: true,
    content: stored ?? defaultContent,
    isOverride: stored !== null,
    deployHookConfigured: Boolean(deployHook()),
    state: await readContentState(),
  });
};

export const PUT: APIRoute = async ({ request, url }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ content?: SiteContent }>(request, 2 * 1024 * 1024);
  const content = body?.content;

  const problems = contentProblems(content);
  if (!content || problems.length) {
    // The first few paths are enough to fix; the rest repeat the same mistake.
    return fail(400, `Content does not match the schema: ${problems.slice(0, 5).join('; ')}`);
  }

  await writePublicContent(content);
  await markSaved();

  if (url.searchParams.get('publish') === '1') {
    const result = await triggerRebuild();
    // Only a build that actually started counts. A hook that is missing or
    // refused leaves the record unpublished, and the banner must keep saying so.
    if (result.published) await markPublished();
    return ok({ saved: true, ...result, state: await readContentState() });
  }

  return ok({ saved: true, published: false, state: await readContentState() });
};

/** Reverts to the content bundled in the repo. */
export const DELETE: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  await clearPublicContent();
  return ok({ reverted: true });
};
