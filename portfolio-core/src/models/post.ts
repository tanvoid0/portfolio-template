/**
 * Blog posts, as Mongo documents: one per post.
 *
 * `draft`, `published`, `source` and `thread` are `Mixed`. Their shape is held
 * by `lib/blog/store.ts`, which is the only writer and has to hold it for the
 * dev file store anyway.
 *
 * @see ./chat.ts for the same model and connection conventions
 */

import { Schema } from 'mongoose';
import { mongo } from '../lib/mongo';
import type { Post } from '../lib/blog/types';

export function postSchema(): Schema {
  return new Schema(
    {
      _id: { type: String, required: true },
      slug: { type: String, required: true, unique: true },
      createdAt: { type: String, required: true },
      updatedAt: { type: String, required: true },
      firstPublishedAt: { type: String },
      draft: { type: Schema.Types.Mixed, required: true },
      published: { type: Schema.Types.Mixed },
      source: { type: Schema.Types.Mixed, required: true },
      thread: { type: [Schema.Types.Mixed], default: [] },
    },
    { collection: 'posts', versionKey: false, minimize: false, strict: true },
  );
}

let cached: Promise<import('mongoose').Model<Record<string, unknown>>> | null = null;

export async function postModel() {
  cached ??= (async () => {
    const mongoose = await mongo();
    return (
      (mongoose.models.Post as import('mongoose').Model<Record<string, unknown>>) ??
      mongoose.model<Record<string, unknown>>('Post', postSchema())
    );
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

export async function readPosts(): Promise<Post[]> {
  const Model = await postModel();
  const docs = (await Model.find({}).lean().exec()) as unknown as (Omit<Post, 'id'> & { _id: string })[];
  return docs.map(({ _id, ...rest }) => ({ id: _id, ...rest }));
}

/** Replaces the whole document, so an unpublished post loses its `published` key. */
export async function writePost({ id, ...post }: Post): Promise<void> {
  const Model = await postModel();
  // The replacement is validated as a whole document, so it carries its own `_id`.
  await Model.replaceOne({ _id: id }, { _id: id, ...post }, { upsert: true, runValidators: true }).exec();
}

export async function deletePost(id: string): Promise<void> {
  const Model = await postModel();
  await Model.deleteOne({ _id: id }).exec();
}
