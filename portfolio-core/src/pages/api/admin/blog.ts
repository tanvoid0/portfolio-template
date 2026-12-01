import type { APIRoute } from 'astro';
import { BLOG_REVALIDATE_TOKEN } from 'astro:env/server';
import { clientId, fail, ok, readJsonBody, sameOriginOk } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { LIMITS, rateLimit } from '../../../lib/rate-limit';
import { LLM_HINT, upstream } from '../../../lib/llm';
import { BadRequest, draft, plan, revise } from '../../../lib/blog/ai';
import { generateImage, imageSources } from '../../../lib/blog/images';
import {
  createPost,
  deletePost,
  getPost,
  listPosts,
  publishPost,
  savePost,
  unpublishPost,
  viewCount,
  type PostInput,
} from '../../../lib/blog/store';
import { getMedia, mediaPath } from '../../../lib/blog/media';
import { renderMarkdown } from '../../../lib/blog/render';

export const prerender = false;

/**
 * Blog posts for the owner.
 *
 *   GET                  rows
 *   GET    ?id=          one post, whole, and its cover's address
 *   GET    ?images=1     which image generators can be used, and why not
 *   POST                 `{ action: 'plan' | 'draft' | 'revise' | 'image' }`, the
 *                        models. Saves no draft and publishes nothing.
 *   PUT                  `{ slug, draft }` creates, `{ id, ... }` saves the draft
 *   PUT    ?publish=1    `{ id, ... }` saves, then publishes
 *   PUT    ?publish=1    `{ id, unpublish: true }` takes it down
 *   PUT    ?preview=1    `{ markdown }` rendered as publishing would, storing nothing
 *   DELETE ?id=
 *
 * Unlike the rest of the site, publishing needs no rebuild: the blog is
 * rendered on demand and this refreshes its cached pages.
 */

/**
 * Asks Vercel to regenerate the cached pages a change to `slug` shows on.
 * `revalidated` is true only if the edge confirmed every one. Other listings
 * catch up when their hour runs out.
 */
async function revalidate(slug: string): Promise<{ revalidated: boolean; failed?: string[] }> {
  const site = import.meta.env?.SITE;
  const token = BLOG_REVALIDATE_TOKEN;
  if (!token || !site) return { revalidated: false };
  const failed: string[] = [];
  await Promise.all(
    ['/blog', `/blog/${slug}`, '/rss.xml', '/sitemap-blog.xml'].map(async (path) => {
      const done = await fetch(new URL(path, site), {
        method: 'HEAD',
        headers: { 'x-prerender-revalidate': token },
        signal: AbortSignal.timeout(8_000),
      }).then(
        // A wrong token still answers 200, from the cache. Only this says it worked.
        (response) => response.headers.get('x-vercel-cache') === 'REVALIDATED',
        () => false,
      );
      if (!done) failed.push(path);
    }),
  );
  return failed.length ? { revalidated: false, failed } : { revalidated: true };
}

export const GET: APIRoute = async ({ request, url }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  if (url.searchParams.get('images') === '1') return ok({ sources: imageSources() });

  const id = url.searchParams.get('id');
  if (id) {
    const post = await getPost(id);
    if (!post) return fail(404, 'No such post.');
    const cover = post.draft.cover && (await getMedia(post.draft.cover.mediaId));
    return ok({ post, views: await viewCount(post.slug), ...(cover ? { coverUrl: mediaPath(cover) } : {}) });
  }

  const posts = await Promise.all(
    (await listPosts()).map(async ({ id, slug, draft, published, createdAt, updatedAt, firstPublishedAt }) => ({
      id,
      slug,
      title: draft.title,
      category: draft.category,
      tags: draft.tags,
      createdAt,
      updatedAt,
      firstPublishedAt,
      live: Boolean(published),
      /** Saved since it was last published. */
      pending: Boolean(published) && updatedAt !== published?.updatedAt,
      views: await viewCount(slug),
    })),
  );
  return ok({ posts: posts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) });
};

export const PUT: APIRoute = async ({ request, url }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<PostInput & { id?: string; unpublish?: boolean }>(request);
  if (!body) return fail(400, 'Send a JSON post.');
  if (url.searchParams.get('preview') === '1') {
    const { markdown } = body as { markdown?: unknown };
    return ok({ html: (await renderMarkdown(typeof markdown === 'string' ? markdown : '')).html });
  }
  const { id, unpublish, ...input } = body;
  // The same test `scopeFor` adds the publish scope on, so nothing goes live without it.
  const publish = url.searchParams.get('publish') === '1';
  if ((publish && !id) || (unpublish && !publish)) {
    return fail(400, 'Publishing and unpublishing take ?publish=1 and the id of a saved post.');
  }

  try {
    if (!id) return ok({ post: await createPost({ ...input, slug: input.slug ?? '' }) });
    if (unpublish) {
      const post = await unpublishPost(id);
      return ok({ post, ...(await revalidate(post.slug)) });
    }
    const saved = await savePost(id, input);
    if (!publish) return ok({ post: saved });
    const post = await publishPost(id);
    return ok({ post, ...(await revalidate(post.slug)) });
  } catch (error) {
    const { message } = error as Error;
    return fail(message === 'No such post.' ? 404 : 400, message);
  }
};

const WRITERS = { plan, draft, revise };

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('generate', clientId(request), LIMITS.generate);
  if (!limit.allowed) return fail(429, `Too many generations. Try again in ${limit.retryAfter} seconds.`);

  const body = await readJsonBody<Record<string, unknown>>(request, 256 * 1024);
  if (!body) return fail(400, 'Send a JSON request.');
  const action = String(body.action);

  try {
    if (action === 'image') {
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 2_000) : '';
      if (!prompt) return fail(400, 'Describe the picture.');
      return ok({ dataUrl: await generateImage(body.source, prompt) });
    }
    if (!Object.hasOwn(WRITERS, action)) return fail(400, 'The action is plan, draft, revise or image.');
    if (!upstream()) return fail(503, `No model service is configured. ${LLM_HINT}`);
    return ok(await WRITERS[action as keyof typeof WRITERS](body));
  } catch (error) {
    return fail(error instanceof BadRequest ? error.status : 502, (error as Error).message);
  }
};

export const DELETE: APIRoute = async ({ request, url }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const post = await getPost(url.searchParams.get('id') ?? '');
  if (!post) return fail(404, 'No such post.');
  await deletePost(post.id);
  // A post that is not live has no cached page to refresh.
  return ok({ deleted: true, ...(post.published ? await revalidate(post.slug) : {}) });
};
