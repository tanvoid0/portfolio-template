/**
 * Captures pulled off an external site, as Mongo documents.
 *
 * Unlike `content` and `private`, this is MANY documents rather than one: each
 * capture is an event, and keeping the old ones is the point — a LinkedIn
 * profile scraped in March and again in August is two records of what that
 * profile said at the time, not one record written twice.
 *
 * Captures are STAGING data. Nothing here is ever read by a page. The dashboard
 * and the tailoring route read them as extra context, and a human decides what
 * (if anything) graduates into the real record. That separation is deliberate:
 * the data arrives from a DOM scrape of a third-party site, so it is
 * untrustworthy by construction and must never overwrite the record
 * unsupervised.
 *
 * `data` is `Mixed` while every other model in this package is `strict`. That
 * is the one place the usual rule does not apply — the shape of a capture is
 * whatever the source site's DOM yielded, it differs per source, and it changes
 * whenever they redesign. Validating it here would mean editing a schema every
 * time a scraper learned a new field, for a document nobody renders. The
 * envelope around it (`source`, `url`, `capturedAt`) IS strict, because that is
 * what the app actually queries on.
 */

import { Schema } from 'mongoose';
import { mongo } from '../lib/mongo';

/** A stored capture, as the API hands it back. */
export interface Capture {
  id: string;
  source: string;
  url: string;
  capturedAt: string;
  data: Record<string, unknown>;
}

/** A capture without its payload — what the list endpoint returns. */
export type CaptureSummary = Omit<Capture, 'data'>;

let cached: Promise<import('mongoose').Model<Record<string, unknown>>> | null = null;

/** The schema, built without touching the database. */
export function importSchema(): Schema {
  return new Schema(
    {
      /** Which scraper produced this. Slug, e.g. `linkedin`. */
      source: { type: String, required: true },
      /** The page it came from. Empty when the source has no meaningful URL. */
      url: { type: String, default: '' },
      capturedAt: { type: String, default: () => new Date().toISOString() },
      /** The raw scrape. Free-form on purpose — see the note at the top. */
      data: { type: Schema.Types.Mixed, required: true },
    },
    { collection: 'imports', versionKey: false, minimize: false, strict: true },
  );
}

export async function importModel() {
  cached ??= (async () => {
    const mongoose = await mongo();
    return (
      (mongoose.models.Capture as import('mongoose').Model<Record<string, unknown>>) ??
      mongoose.model<Record<string, unknown>>('Capture', importSchema())
    );
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

function toCapture(doc: Record<string, unknown>): Capture {
  return {
    id: String(doc._id),
    source: String(doc.source ?? ''),
    url: String(doc.url ?? ''),
    capturedAt: String(doc.capturedAt ?? ''),
    data: (doc.data ?? {}) as Record<string, unknown>,
  };
}

/** Stores one capture and returns its id. */
export async function saveCapture(capture: {
  source: string;
  url?: string;
  data: Record<string, unknown>;
}): Promise<string> {
  const Capture = await importModel();
  const doc = await Capture.create({
    source: capture.source,
    url: capture.url ?? '',
    data: capture.data,
    capturedAt: new Date().toISOString(),
  });
  return String(doc._id);
}

/**
 * The most recent captures, newest first, WITHOUT their payloads.
 *
 * A capture can be a couple of hundred kilobytes, so the list the dashboard
 * renders must not carry them — it needs the labels, and fetches one payload
 * only when something is actually selected.
 */
export async function listCaptures(limit = 50, source?: string): Promise<CaptureSummary[]> {
  const Capture = await importModel();
  const docs = await Capture.find(source ? { source } : {})
    .select('-data')
    .sort({ capturedAt: -1 })
    .limit(Math.max(1, Math.min(limit, 200)))
    .lean()
    .exec();
  return (docs as Record<string, unknown>[]).map((doc) => {
    const { data: _data, ...summary } = toCapture(doc);
    void _data;
    return summary;
  });
}

/**
 * One capture in full, or null.
 *
 * The id arrives from a query string, so it is checked for shape before it
 * reaches the driver: an unparseable ObjectId makes Mongoose throw a CastError,
 * and a malformed id in a URL deserves "not found", not a 500.
 */
export async function readCapture(id: string): Promise<Capture | null> {
  const Capture = await importModel();
  const mongoose = await mongo();
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  const doc = await Capture.findById(id).lean().exec();
  return doc ? toCapture(doc as Record<string, unknown>) : null;
}

/** Drops one capture. Returns false when the id matched nothing. */
export async function deleteCapture(id: string): Promise<boolean> {
  const Capture = await importModel();
  const mongoose = await mongo();
  if (!mongoose.Types.ObjectId.isValid(id)) return false;
  const result = await Capture.deleteOne({ _id: id }).exec();
  return result.deletedCount > 0;
}
