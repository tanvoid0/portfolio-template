/**
 * The token-gated private record, as a Mongo document.
 *
 * Same composition as the public content and for the same reasons: one
 * document, core owns `contact`, `documents`, `accessNote`, the site declares
 * the slices its own scopes hand out.
 *
 * This is the sensitive half of the app — a home address, a date of birth, a
 * phone number. It is stored in whatever database `MONGODB_URI` points at,
 * so that database is the trust boundary. Nothing here relaxes that.
 */

import { Schema } from 'mongoose';
import spec from '@profile/data/model';
import { mongo } from '../lib/mongo';
import { l10n, sub } from './fields';

/**
 * Contact details every record holds. Types are deliberately loose: `country`
 * and `nationality` may be prose or a plain string, and `l10n()` accepts both.
 */
const contactFields = {
  /* Two stored fields and no `fullName`: that one is derived on the way out of
     `records.ts` and stripped on the way in, so there is nothing here to drift
     from. Neither is required — Mongoose counts an empty string as absent, so
     `required` would turn "clear the first-name box and save" into a 500 that
     takes every other unsaved edit in the session with it, and it would bind on
     the Mongo backend only. Every consumer already falls back to the public
     profile name. */
  firstName: { type: String, default: '' },
  lastName: { type: String, default: '' },
  phone: { type: String, default: '' },
  email: { type: String, default: '' },
  addressLine: { type: String, default: '' },
  postalCode: { type: String, default: '' },
  city: { type: String, default: '' },
  country: l10n(),
  /** ISO `yyyy-mm-dd`. */
  dateOfBirth: { type: String, default: '' },
  nationality: l10n(),
  linkedin: { type: String, default: '' },
};

/**
 * A certificate, licence, degree or language test.
 */
const documentFields = {
  id: { type: String, required: true },
  title: l10n(),
  issuer: l10n(),
  issued: { type: String, default: '' },
  /** `null` means it never expires. Some documents do, and it matters. */
  expires: { type: String, default: null },
  reference: l10n(),
  /** Optional link to a copy you host yourself. Empty means "on request". */
  url: { type: String, default: '' },
  note: l10n(),
};

let cached: Promise<import('mongoose').Model<Record<string, unknown>>> | null = null;

/** The composed schema, built without touching the database. */
export function privateSchema(): Schema {
  return new Schema(
    {
      _id: { type: String, default: spec.kind },
      contact: sub({ ...contactFields, ...(spec.contact ?? {}) }),
      documents: { type: [sub(documentFields)], default: [] },
      ...(spec.private ?? {}),
      /** Free-text note shown at the top of the access page. */
      accessNote: l10n(),
      updatedAt: { type: String, default: () => new Date().toISOString() },
    },
    { collection: 'private', versionKey: false, minimize: false, strict: true },
  );
}

export async function privateModel() {
  cached ??= (async () => {
    const mongoose = await mongo();
    return (
      (mongoose.models.PrivateRecord as import('mongoose').Model<Record<string, unknown>>) ??
      mongoose.model<Record<string, unknown>>('PrivateRecord', privateSchema())
    );
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

/** The stored record, or null when nothing has been saved yet. */
export async function readPrivate<T>(): Promise<T | null> {
  const PrivateRecord = await privateModel();
  const doc = await PrivateRecord.findById(spec.kind).lean().exec();
  if (!doc) return null;
  const { _id, ...record } = doc as Record<string, unknown>;
  void _id;
  return record as T;
}

/** Replaces the stored record. Removed slices disappear rather than linger. */
export async function writePrivate(record: Record<string, unknown>): Promise<void> {
  const PrivateRecord = await privateModel();
  await PrivateRecord.findOneAndReplace(
    { _id: spec.kind },
    { ...record, updatedAt: new Date().toISOString() },
    { upsert: true, runValidators: true },
  ).exec();
}

export { contactFields, documentFields };
