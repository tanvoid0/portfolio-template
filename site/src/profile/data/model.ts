/**
 * What Mongo enforces on the PRIVATE record, and the key this site stores under.
 *
 * Core owns `contact` and `documents`; this adds the rest. Keep in step with
 * `private-default.ts`. The public content has no model here: `./schema.ts` is
 * its one definition.
 */

import { l10n, sub, type ProfileModelSpec } from '@core/models/fields';

/** Technology names are never translated, so they stay plain strings. */
const stack = { type: [String], default: [] };

const spec: ProfileModelSpec = {
  kind: 'software-engineer',

  contact: {
    workAuthorisation: l10n(),
    permitDetail: l10n(),
    noticePeriod: l10n(),
    /* The same fact as `noticePeriod`, in the form an application form asks
       for. Prose reads better in a letter and cannot be typed into a date box,
       so both are stored rather than one derived from the other: "one month"
       has no start date in it without knowing when it was written. ISO
       `yyyy-mm-dd`, which is what a date input wants. */
    earliestStart: { type: String, default: '' },
    salaryExpectation: l10n(),
    remotePreference: l10n(),
    commutableTo: l10n(),
    github: { type: String, default: '' },
    /** A personal site, beside the LinkedIn and GitHub slots. Forms ask. */
    website: { type: String, default: '' },
  },

  private: {
    engagements: [
      sub({
        id: { type: String, required: true },
        period: String,
        employer: String,
        client: String,
        system: l10n(),
        stack,
        category: String,
        task: l10n(),
        detail: l10n(),
        outcome: l10n(),
        ownership: { type: String, enum: ['owned', 'shared', 'contributed'] },
      }),
    ],
  },
};

export default spec;
