import type { APIRoute } from 'astro';
import { getMedia, mediaPath } from '../../lib/blog/media';

export const prerender = false;

/** A blog image. The name is the hash of the bytes, so it is cached for good. */
export const GET: APIRoute = async ({ params }) => {
  const id = /^([0-9a-f]{64})\.[a-z]+$/.exec(params.file ?? '')?.[1];
  const media = id ? await getMedia(id) : null;
  // One address per image: the right hash under the wrong extension is not it.
  if (!media || mediaPath(media) !== `/media/${params.file}`) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(media.bytes), {
    headers: {
      'Content-Type': media.type,
      'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
