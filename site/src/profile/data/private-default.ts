/**
 * PRIVATE dataset — the seed values written into the database on first run.
 *
 * Nothing in this file is ever rendered into a static page. It is served only
 * by `/api/access` against a valid, unexpired, unrevoked token, and only the
 * scopes that token carries are returned.
 *
 * NOTE: this file lives in the repo, so treat it as the *template*. Real values
 * should be entered through the dashboard, which writes them to the database —
 * that way an address, a phone number and a client name are never committed to
 * git. What stays here is the shape to restore from, never the values.
 *
 * Referees are deliberately left out of `contact`. A referee is a third party,
 * and anything placed in `contact` flows into the form-filling panel's
 * `answers`, which is the one slice of the private record a paired browser can
 * read. That crosses a boundary drawn for the owner's own data, not a
 * referee's, and it wants its own decision rather than a field.
 */

import seed from '@instance/record-seed.json' with { type: 'json' };
import type { L10n } from '@lib/i18n';

export type PrivateScope = 'engagements' | 'documents' | 'contact';

/**
 * What an access link can release. Each id must be a key of `PrivateData` —
 * `projectScopes` walks this list to decide what a link grants, so a scope
 * naming nothing grants nothing.
 */
export const SCOPES: { id: PrivateScope; label: L10n; description: L10n }[] = [
  {
    id: 'engagements',
    label: 'Detailed engagement record',
    description:
      'Each piece of work in detail: what was actually owned, the numbers behind each claim, and the parts that are not public.',
  },
  {
    id: 'documents',
    label: 'Degrees, certificates & references',
    description: 'Degree certificates and transcripts, training certificates, reference letters, right-to-work evidence.',
  },
  {
    id: 'contact',
    label: 'Full contact & availability',
    description: 'Phone, full address, nationality, work authorisation, notice period and salary expectation.',
  },
];

/**
 * One engagement: a system owned, at a level of detail the public page does
 * not carry. A work-log entry, gated for the same reason as the rest.
 */
export interface EngagementEntry {
  id: string;
  period: string;
  employer: string;
  /** Client or product name. Often the reason the entry is private. */
  client: string;
  system: L10n;
  /** Technology names — never translated. */
  stack: string[];
  /** The kind of work in the owner's own words: event, improvement, project. */
  category: string;
  task: L10n;
  detail: L10n;
  /** What the work moved, in numbers, including the ones not public. */
  outcome: L10n;
  ownership: 'owned' | 'shared' | 'contributed';
}

export interface DocumentRecord {
  id: string;
  title: L10n;
  issuer: L10n;
  issued: string;
  /** ISO date, or null for a document that does not lapse. The dashboard
      reports whatever is about to. */
  expires: string | null;
  reference: L10n;
  /** Optional link to a copy you host yourself. Leave empty to show on request. */
  url: string;
  note: L10n;
}

export interface PrivateData {
  contact: {
    /**
     * The name, stored as the two halves a form asks for. `fullName` is derived
     * from them by `records.ts` on every read — never stored, so it cannot
     * drift — and is present on every record the app actually handles.
     */
    firstName: string;
    lastName: string;
    readonly fullName?: string;
    phone: string;
    email: string;
    addressLine: string;
    postalCode: string;
    city: string;
    country: L10n;
    dateOfBirth: string;
    nationality: L10n;
    workAuthorisation: L10n;
    permitDetail: L10n;
    noticePeriod: L10n;
    /** ISO `yyyy-mm-dd`. The date a form asks for; `noticePeriod` is the prose. */
    earliestStart: string;
    salaryExpectation: L10n;
    remotePreference: L10n;
    commutableTo: L10n;
    linkedin: string;
    github: string;
    website: string;
  };
  engagements: EngagementEntry[];
  documents: DocumentRecord[];
  /** Free-text note shown at the top of the access page. */
  accessNote: L10n;
  updatedAt: string;
}

/* The values are the owner's, so they live in `instance/record-seed.json`. That
   file is committed: enter anything real in the dashboard, never there. */
export const defaultPrivateData = seed as unknown as PrivateData;

export default defaultPrivateData;
