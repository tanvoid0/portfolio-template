/**
 * The dashboard's editor for the token-gated private record.
 *
 * The dashboard renders whatever this file describes, so the private record can
 * change shape without anybody touching `src/scripts/dashboard.ts`.
 *
 * Runs in the browser, so keep it to plain data — no server imports.
 */

export interface FieldSpec {
  key: string;
  label: string;
  type?: 'text' | 'textarea' | 'select';
  options?: string[];
  /**
   * This field is prose a visitor reads, so the dashboard renders one input per
   * locale in `data/locales.ts` and stores the value as a map. With one locale
   * declared that is a single input and the value stays a plain string — which
   * is exactly what makes adding a language later a data change.
   *
   * Anything without the flag is an identifier, a date, a technology name or a
   * proper name, and stays a single value in every language.
   */
  l10n?: true;
}

export type RecordPanel =
  /** A fixed set of fields on one object. `target: null` means the record root. */
  | { kind: 'fields'; scope: string; title: string; target: string | null; fields: FieldSpec[] }
  /** A growable list. `blank()` supplies a new empty entry. */
  | {
      kind: 'repeater';
      scope: string;
      title: string;
      subtitle: string;
      target: string;
      fields: FieldSpec[];
      blank: () => Record<string, unknown>;
    };

/** Short unique-enough id for a new list entry. */
const id = (prefix: string) => `${prefix}-${Date.now().toString(36)}`;

export const recordPanels: RecordPanel[] = [
  {
    kind: 'fields',
    scope: 'Scope: contact',
    title: 'Contact, availability & authorisation',
    target: 'contact',
    fields: [
      { key: 'firstName', label: 'First name' },
      { key: 'lastName', label: 'Last name' },
      { key: 'phone', label: 'Phone' },
      { key: 'email', label: 'Email' },
      { key: 'addressLine', label: 'Street address' },
      { key: 'postalCode', label: 'Postal code' },
      { key: 'city', label: 'City / region' },
      { key: 'country', label: 'Country', l10n: true },
      { key: 'dateOfBirth', label: 'Date of birth (YYYY-MM-DD)' },
      { key: 'nationality', label: 'Nationality', l10n: true },
      { key: 'workAuthorisation', label: 'Work authorisation', type: 'textarea', l10n: true },
      { key: 'permitDetail', label: 'Visa / status detail', l10n: true },
      { key: 'noticePeriod', label: 'Notice period', l10n: true },
      { key: 'earliestStart', label: 'Earliest start date (YYYY-MM-DD)' },
      { key: 'salaryExpectation', label: 'Salary expectation', l10n: true },
      { key: 'remotePreference', label: 'Remote / hybrid preference', type: 'textarea', l10n: true },
      { key: 'commutableTo', label: 'Commutable to', type: 'textarea', l10n: true },
      { key: 'linkedin', label: 'LinkedIn URL' },
      { key: 'github', label: 'GitHub URL' },
      { key: 'website', label: 'Website URL' },
    ],
  },

  {
    kind: 'repeater',
    scope: 'Scope: engagements',
    title: 'Engagement record',
    subtitle:
      'One entry per piece of work. This is where the client names, the real numbers and the detail the public page cannot carry belong.',
    target: 'engagements',
    fields: [
      { key: 'period', label: 'Period, e.g. 2030 – present' },
      { key: 'employer', label: 'Employer' },
      { key: 'client', label: 'Client / product' },
      { key: 'system', label: 'What it was', l10n: true },
      { key: 'stack', label: 'Tools or skills used (comma separated)' },
      { key: 'category', label: 'Kind of work, in your words (event, improvement, project)' },
      { key: 'task', label: 'What was done', l10n: true },
      { key: 'detail', label: 'Detail', type: 'textarea', l10n: true },
      { key: 'outcome', label: 'Outcome, with the numbers', type: 'textarea', l10n: true },
      { key: 'ownership', label: 'Ownership', type: 'select', options: ['owned', 'shared', 'contributed'] },
    ],
    blank: () => ({
      id: id('eng'),
      period: '',
      employer: '',
      client: '',
      system: '',
      stack: [],
      category: '',
      task: '',
      detail: '',
      outcome: '',
      ownership: 'owned',
    }),
  },

  {
    kind: 'repeater',
    scope: 'Scope: documents',
    title: 'Degrees, certificates & references',
    subtitle:
      'Anything with an issuer. `Expires` is what the dashboard warns about, so fill it in for anything that lapses and leave it empty for anything that does not.',
    target: 'documents',
    fields: [
      { key: 'title', label: 'Title', l10n: true },
      { key: 'issuer', label: 'Issuer', l10n: true },
      { key: 'issued', label: 'Issued (YYYY-MM)' },
      { key: 'expires', label: 'Expires (YYYY-MM-DD, blank if it does not)' },
      { key: 'reference', label: 'Reference / grade', l10n: true },
      { key: 'url', label: 'Link to a copy you host (optional)' },
      { key: 'note', label: 'Note', type: 'textarea', l10n: true },
    ],
    blank: () => ({
      id: id('doc'),
      title: '',
      issuer: '',
      issued: '',
      expires: null,
      reference: '',
      url: '',
      note: '',
    }),
  },

  {
    kind: 'fields',
    scope: 'Every scope',
    title: 'Access note',
    target: null,
    fields: [{ key: 'accessNote', label: 'Shown at the top of the record', type: 'textarea', l10n: true }],
  },
];
