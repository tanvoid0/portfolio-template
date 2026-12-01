/**
 * The vocabulary the PRIVATE record's Mongo model is built from.
 *
 * The public content has no model here: the site's `data/schema.ts` is its one
 * definition. What remains is what `./private.ts` and a site's `data/model.ts`
 * compose the gated record out of.
 */

import { Schema } from 'mongoose';

const isString = (v: unknown) => typeof v === 'string';

/**
 * Translatable prose: `L10n<string>` is a plain value that shows in every
 * language, or a map keyed by locale code. Mongoose has no union type, so the
 * path is `Mixed` and the shape is enforced by a validator instead.
 */
export const l10n = () => ({
  type: Schema.Types.Mixed,
  validate: {
    validator: (value: unknown): boolean => {
      if (value == null || isString(value)) return true;
      if (typeof value !== 'object' || Array.isArray(value)) return false;
      // A locale map. Empty is legitimate: a field translated into nothing yet.
      return Object.values(value as Record<string, unknown>).every(isString);
    },
    message: '{PATH} must be a string or a map of locale code to string',
  },
});

/**
 * A nested record. These are values, not entities, so no `_id`; and `id: false`
 * because several carry their own `id` path, which the virtual would shadow.
 */
export const sub = (definition: Record<string, unknown>) => new Schema(definition as never, { _id: false, id: false });

/** What a site declares in `src/profile/data/model.ts`. */
export interface ProfileModelSpec {
  /** Stable identifier for this record, also the document `_id`. */
  kind: string;
  /** Paths added to the shared `contact` subdocument of the private record. */
  contact?: Record<string, unknown>;
  /** The site's own private slices. */
  private?: Record<string, unknown>;
}
