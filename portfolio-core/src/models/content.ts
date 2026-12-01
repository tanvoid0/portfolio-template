/**
 * The public site content, as a Mongo document.
 *
 * One document per site, in a `content` collection, holding the whole
 * `SiteContent` tree. Not ten collections: the record is read whole to render
 * the pages, written whole by the dashboard, and exported whole by the backup,
 * so splitting it would buy joins nobody performs and cost atomicity that is
 * currently free.
 *
 * The shape is not declared here. `@profile/data/schema` is the one definition:
 * every write is checked against it, and the document is stored as given.
 */

import { Schema } from 'mongoose';
import spec from '@profile/data/model';
import { assertContent } from '@profile/data/schema';
import { mongo } from '../lib/mongo';

/** Built once per process. `mongoose.model()` throws on a second registration. */
let cached: Promise<import('mongoose').Model<Record<string, unknown>>> | null = null;

/** The document wrapper, built without touching the database. */
export function contentSchema(): Schema {
  return new Schema(
    {
      // The site's own key. One document, so it is written every time rather
      // than accumulating a row per save.
      _id: { type: String, default: spec.kind },
      updatedAt: { type: String, default: () => new Date().toISOString() },
    },
    {
      collection: 'content',
      versionKey: false,
      // Keep `{}` rather than dropping empty objects: a section the dashboard
      // has cleared must read back as empty, not as absent.
      minimize: false,
      // The content paths are not declared to Mongoose, so keep them.
      strict: false,
    },
  );
}

export async function contentModel() {
  cached ??= (async () => {
    const mongoose = await mongo();
    return (
      (mongoose.models.Content as import('mongoose').Model<Record<string, unknown>>) ??
      mongoose.model<Record<string, unknown>>('Content', contentSchema())
    );
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

/** The stored content, or null when nothing has been saved yet. */
export async function readContent<T>(): Promise<T | null> {
  const Content = await contentModel();
  const doc = await Content.findById(spec.kind).lean().exec();
  if (!doc) return null;
  const { _id, updatedAt, ...content } = doc as Record<string, unknown>;
  void _id;
  void updatedAt;
  return content as T;
}

/** Replaces the stored content, refusing anything the schema does not allow. */
export async function writeContent(content: Record<string, unknown>): Promise<void> {
  assertContent(content);
  const Content = await contentModel();
  // Replace rather than update: a section removed from the record has to
  // disappear from the document, and `$set` would leave it behind.
  await Content.findOneAndReplace(
    { _id: spec.kind },
    { ...content, _id: spec.kind, updatedAt: new Date().toISOString() },
    { upsert: true },
  ).exec();
}

/** Drops the stored content, so the pages fall back to the bundled default. */
export async function clearContent(): Promise<void> {
  const Content = await contentModel();
  await Content.deleteOne({ _id: spec.kind }).exec();
}
