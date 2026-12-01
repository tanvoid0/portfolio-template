/**
 * Blog images, as Mongo documents keyed by the hash of their bytes.
 *
 * @see ../lib/blog/media.ts, the only caller
 * @see ./chat.ts for the same model and connection conventions
 */

import { Schema } from 'mongoose';
import { mongo } from '../lib/mongo';
import type { Media } from '../lib/blog/media';

export function mediaSchema(): Schema {
  return new Schema(
    {
      _id: { type: String, required: true },
      type: { type: String, required: true },
      bytes: { type: Buffer, required: true },
      width: { type: Number, required: true },
      height: { type: Number, required: true },
      createdAt: { type: String, required: true },
      source: { type: String, required: true, enum: ['card', 'upload', 'gemini', 'local'] },
    },
    { collection: 'media', versionKey: false, strict: true },
  );
}

let cached: Promise<import('mongoose').Model<Record<string, unknown>>> | null = null;

async function mediaModel() {
  cached ??= (async () => {
    const mongoose = await mongo();
    return (
      (mongoose.models.Media as import('mongoose').Model<Record<string, unknown>>) ??
      mongoose.model<Record<string, unknown>>('Media', mediaSchema())
    );
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

type MediaDoc = Omit<Media, 'id' | 'bytes'> & { _id: string; bytes: Buffer | { buffer: Buffer } };

// A lean read hands back the driver's Binary rather than a Buffer.
const fromDoc = ({ _id, bytes, ...rest }: MediaDoc): Media => ({
  id: _id,
  bytes: Buffer.isBuffer(bytes) ? bytes : bytes.buffer,
  ...rest,
});

export async function readMedia(id: string): Promise<Media | null> {
  const Model = await mediaModel();
  const doc = (await Model.findById(id).lean().exec()) as unknown as MediaDoc | null;
  return doc && fromDoc(doc);
}

export async function readAllMedia(): Promise<Media[]> {
  const Model = await mediaModel();
  return ((await Model.find({}).lean().exec()) as unknown as MediaDoc[]).map(fromDoc);
}

/** The id is the content, so a second write of the same bytes changes nothing. */
export async function writeMedia({ id, ...media }: Media): Promise<void> {
  const Model = await mediaModel();
  await Model.updateOne({ _id: id }, { $setOnInsert: media }, { upsert: true, runValidators: true }).exec();
}
