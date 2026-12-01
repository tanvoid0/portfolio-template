/**
 * The one way an image reaches the blog, whatever made it: drawn to a canvas,
 * resized, re-encoded and uploaded. Re-encoding is what drops EXIF, so a photo
 * does not publish where it was taken.
 */

import type { MediaSource } from '@lib/blog/media';
import { api } from '@core/scripts/shell';

/** Wider than any screen shows a post, and comfortably under the 4 MB upload cap as a JPEG. */
const MAX_SIDE = 1600;

export interface Uploaded {
  id: string;
  url: string;
}

export async function loadImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

/** JPEG whatever came in: a cover is also the social preview, and every one of those reads it. */
export async function uploadImage(image: ImageBitmap | HTMLImageElement, source: MediaSource): Promise<Uploaded> {
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const draw = canvas.getContext('2d')!;
  // JPEG has no transparency, and its default for it is black.
  draw.fillStyle = '#fff';
  draw.fillRect(0, 0, canvas.width, canvas.height);
  draw.drawImage(image, 0, 0, canvas.width, canvas.height);

  const data = canvas.toDataURL('image/jpeg', 0.9).split(',')[1]!;
  const { media } = await api('/api/admin/blog-media', { method: 'PUT', body: JSON.stringify({ data, source }) });
  return media;
}
