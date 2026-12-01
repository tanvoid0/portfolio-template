/**
 * Blog images: stored once under the SHA-256 of their bytes, so an address
 * never changes what it serves. Mongo documents, or a key each on the dev file
 * store.
 */

import { createHash } from 'node:crypto';
import { mongoConfigured } from '../mongo';
import { getStore, KEYS } from '../store';

export const MEDIA_SOURCES = ['card', 'upload', 'gemini', 'local'] as const;
export type MediaSource = (typeof MEDIA_SOURCES)[number];

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const;
export type MediaType = keyof typeof EXTENSIONS;

export interface Media {
  id: string;
  type: MediaType;
  bytes: Buffer;
  width: number;
  height: number;
  createdAt: string;
  source: MediaSource;
}

const model = () => import('../../models/media');

export const mediaPath = ({ id, type }: Pick<Media, 'id' | 'type'>): string => `/media/${id}.${EXTENSIONS[type]}`;

/** The type the bytes say they are, whatever the sender called them. No SVG: it can carry script. */
export function sniffImage(bytes: Buffer): MediaType | null {
  const head = bytes.toString('latin1', 0, 12);
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * Width and height from the file's own header, or null when it has none.
 *
 * Read by hand because `sharp` cannot load here: its native binary is not
 * traced into the serverless function.
 */
function imageSize(bytes: Buffer, type: MediaType): { width: number; height: number } | null {
  try {
    if (type === 'image/png') {
      if (bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    }
    if (type === 'image/webp') {
      const chunk = bytes.toString('latin1', 12, 16);
      if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8X') return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
      if (chunk !== 'VP8L') return null;
      const bits = bytes.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    // JPEG: walk the segments to the start of frame.
    for (let at = 2; bytes.readUInt8(at) === 0xff; ) {
      const marker = bytes.readUInt8(at + 1);
      if (marker === 0xff) at += 1;
      else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
      } else at += 2 + bytes.readUInt16BE(at + 2);
    }
    return null;
  } catch {
    // Cut short: a read ran off the end.
    return null;
  }
}

export async function getMedia(id: string): Promise<Media | null> {
  if (mongoConfigured()) return await (await model()).readMedia(id);
  const kept = await getStore().get<Omit<Media, 'bytes'> & { bytes: string }>(KEYS.media(id));
  return kept && { ...kept, bytes: Buffer.from(kept.bytes, 'base64') };
}

/** Every image, for the backup. */
export async function listMedia(): Promise<Media[]> {
  if (mongoConfigured()) return await (await model()).readAllMedia();
  const keys = await getStore().keys(KEYS.media(''));
  const all = await Promise.all(keys.map((key) => getMedia(key.slice(KEYS.media('').length))));
  return all.filter((media): media is Media => media !== null);
}

export async function saveMedia(bytes: Buffer, source: MediaSource): Promise<Media> {
  const type = sniffImage(bytes);
  if (!type) throw new Error('Only PNG, JPEG and WebP images are accepted.');
  const size = imageSize(bytes, type);
  if (!size?.width || !size.height) throw new Error('That image cannot be read.');
  const id = createHash('sha256').update(bytes).digest('hex');
  const existing = await getMedia(id);
  if (existing) return existing;
  const media: Media = { id, type, bytes, createdAt: new Date().toISOString(), source, ...size };
  if (mongoConfigured()) await (await model()).writeMedia(media);
  else await getStore().set(KEYS.media(id), { ...media, bytes: bytes.toString('base64') });
  return media;
}
