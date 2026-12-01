import type { APIRoute } from 'astro';
import { fail, ok, readJsonBody, sameOriginOk } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { MEDIA_SOURCES, mediaPath, saveMedia, type MediaSource } from '../../../lib/blog/media';

export const prerender = false;

/* Vercel refuses a body over 4.5 MB itself. Base64 adds a third, so this is an
   image of about 3 MB. */
const MAX_BODY = 4 * 1024 * 1024;

/** Stores an image: `{ data: <base64>, source? }`. */
export const PUT: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ data?: string; source?: MediaSource }>(request, MAX_BODY);
  if (typeof body?.data !== 'string') return fail(400, 'Send { data: <base64> }, 4 MB at most.');
  const source = body.source ?? 'upload';
  if (!MEDIA_SOURCES.includes(source)) return fail(400, `source is one of ${MEDIA_SOURCES.join(', ')}.`);

  try {
    const { bytes, ...media } = await saveMedia(Buffer.from(body.data, 'base64'), source);
    return ok({ media: { ...media, size: bytes.length, url: mediaPath(media) } });
  } catch (error) {
    return fail(400, (error as Error).message);
  }
};
