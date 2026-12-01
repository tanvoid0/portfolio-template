/**
 * What may be written down for training, and in what form.
 *
 * A fine-tuned model memorises its dataset: anything trained in
 * can be prompted back out, and an exported GGUF file carries it wherever the
 * file goes. So the rule is not "mask on export", it is **mask at capture** —
 * a decision event never holds a sensitive value in the first place, and no
 * later bug in the export path can leak what was never stored.
 *
 * Three layers of that rule live here, in one file on purpose. They all read the
 * same table of fields, and splitting them across three modules would mean
 * three places to update when the record gains a field — which is exactly the
 * failure the table exists to prevent:
 *
 *   L0  `CONTACT_SENSITIVITY` — every private contact field carries a class.
 *   L2  `maskText`, `maskedContact` — the deterministic masker, run at capture.
 *   L3  `findLiterals` — the re-scan that fails an export rather than shipping.
 *
 * The three classes:
 *
 *   `public`     appears in adverts and in the published record. Kept verbatim,
 *                because masking it would destroy the signal being trained on.
 *   `identity`   names the person. Replaced with a stable placeholder.
 *   `predicate`  the decision consumed a *fact derived from* it, not the value.
 *                Never stored in any form; `predicatesFor` derives the fact.
 *
 * Placeholders are not a compromise, they are the better training data. A
 * screener trained on `{{NAME}}` and `salary: "meets"` learns the decision
 * function rather than the owner, so the same weights would work for a
 * different profile. That is the property wanted anyway.
 *
 */

import type { PrivateData } from '@profile/data/private-default';
import { escapeRe } from './format';
import type { L10n } from './i18n';
import type { JobDetail } from './jobs';
import { placesFor, reachable } from './jobs';

type Contact = PrivateData['contact'];
type ContactField = keyof Contact;

export type Sensitivity = 'public' | 'identity' | 'predicate';

/**
 * L0. Every private contact field any profile declares, classified.
 *
 * The masker derives its rules from this rather than from a hand-kept list of
 * regexes, so a field added to `PrivateData` without a line here is a
 * TypeScript error rather than a quiet leak. That is the whole point of
 * tagging at the schema.
 *
 * The table may list a field this record does not declare, such as a driving
 * licence. `replacements` skips a field with no classification, and so does the
 * L3 re-scan meant to catch what the masker missed, so an unclassified field is
 * a silent leak.
 *
 * Declared apart from the exported binding on purpose. The assignment below
 * still fails if a field of the record is missing a line, which is the guarantee
 * worth keeping; writing the table as a fresh object literal in that position
 * instead would trip excess-property checking on the optional fields.
 */
const SENSITIVITY = {
  firstName: 'identity',
  lastName: 'identity',
  fullName: 'identity',
  phone: 'identity',
  email: 'identity',
  addressLine: 'identity',
  postalCode: 'identity',
  dateOfBirth: 'identity',
  linkedin: 'identity',
  github: 'identity',
  website: 'identity',

  /* Not every record carries this, and it identifies wherever it appears: a
     licence number is a direct identifier. `identity` rather than `predicate`
     because only `identity` is scrubbed out of captured text: a predicate is
     omitted from the stored contact but left alone wherever it appears in
     prose, which is the wrong side to be wrong on. */
  drivingLicence: 'identity',

  /* Derived facts, never the value. `workAuthorisation` and `permitDetail`
     become one right-to-work verdict, `salaryExpectation` becomes whether an
     advert clears the floor, `noticePeriod` and `earliestStart` become a
     bucket, and the two location preferences become one reachability answer. */
  nationality: 'predicate',
  workAuthorisation: 'predicate',
  permitDetail: 'predicate',
  salaryExpectation: 'predicate',
  noticePeriod: 'predicate',
  earliestStart: 'predicate',
  remotePreference: 'predicate',
  commutableTo: 'predicate',

  /* City and country are in the published record and in every advert that
     names a place. Masking them would delete the location signal the screener
     is being trained to read. */
  city: 'public',
  country: 'public',
} satisfies Record<string, Sensitivity>;

/**
 * The classification this profile's record is masked by.
 *
 * The annotation is the exhaustiveness check: a field added to this profile's
 * `PrivateData` without a line in `SENSITIVITY` fails to compile here.
 */
export const CONTACT_SENSITIVITY: Record<ContactField, Sensitivity> = SENSITIVITY;

/** Every contact field the table knows. */
type KnownContact = Partial<Record<keyof typeof SENSITIVITY, L10n<string>>>;

/** The token an identity field is replaced by. Stable across runs and records. */
export const PLACEHOLDER: Record<string, string> = {
  firstName: '{{NAME}}',
  lastName: '{{NAME}}',
  fullName: '{{NAME}}',
  phone: '{{PHONE}}',
  email: '{{EMAIL}}',
  addressLine: '{{ADDRESS}}',
  postalCode: '{{POSTCODE}}',
  dateOfBirth: '{{DOB}}',
  linkedin: '{{LINKEDIN}}',
  github: '{{GITHUB}}',
  website: '{{WEBSITE}}',

  /* Every `identity` field needs a line here, not only a class above:
     `replacements` skips a field with no token, so a classification without a
     placeholder scrubs nothing. */
  drivingLicence: '{{DRIVING_LICENCE}}',
};

/* -------------------------------------------------------------------------- */
/* reading the record                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Every spelling of a localised field. A value stored per locale has to be
 * masked in all of them: masking the English and leaving the French is not
 * masking.
 */
function spellings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).filter((v): v is string => typeof v === 'string');
  }
  return [];
}

/**
 * Whether a stored value is a real one worth matching on.
 *
 * The seeded record ships prompts like `[enter your phone number in the
 * dashboard]`, and a blank field is an empty string. Matching on either would
 * be catastrophic in opposite directions — one replaces a literal bracketed
 * sentence that carries no information, the other matches everywhere. The
 * three-character floor is a deliberate over-reach: a short name replaced too
 * eagerly costs a little signal, and a short name left in place costs the
 * property this module exists for.
 */
function usable(value: string): boolean {
  const trimmed = value.trim();
  // Three characters of actual content. Counting whitespace would let a value
  // of "   " through, and the pattern built from that matches the empty string
  // between every character of every input.
  return trimmed.replace(/\s+/g, '').length >= 3 && !/^\[.*\]$/.test(trimmed);
}

/** `[value, placeholder]`, longest value first so `fullName` wins over `firstName`. */
function replacements(priv: PrivateData | null): Array<[string, string]> {
  const contact = priv?.contact;
  if (!contact) return [];

  const out: Array<[string, string]> = [];
  for (const [field, sensitivity] of Object.entries(CONTACT_SENSITIVITY) as Array<[ContactField, Sensitivity]>) {
    if (sensitivity !== 'identity') continue;
    const token = PLACEHOLDER[field];
    if (!token) continue;
    for (const value of spellings(contact[field])) {
      if (usable(value)) out.push([value.trim(), token]);
    }
  }
  return out.sort((a, b) => b[0].length - a[0].length);
}

/**
 * A pattern for one stored value.
 *
 * Anything that is mostly digits — a phone number, a date of birth — is matched
 * on its digits, because the record stores one spelling and a page writes
 * another. Everything else is matched literally, case-insensitively, and with
 * its spaces made optional: a postcode kept as `LS1 1AA` is written `LS11AA`
 * as often as not, and a name picks up a double space on its way through a form.
 */
function patternFor(value: string): RegExp {
  const digits = value.replace(/\D/g, '');
  if (digits.length >= 5 && digits.length / value.length > 0.5) {
    /* `07700 900123` in the record and `+44 7700 900123` on the page are the
       same number: the trunk zero is dropped when a country code goes on. So
       the pattern is built from the national significant number, the digits
       after that leading zero, which both forms contain. It is still ten
       digits, which nothing in an advert reaches by accident. Applied only to
       numbers long enough to have a trunk prefix at all, so a date of birth
       keeps every digit it has. */
    const core = digits.length >= 10 && digits.startsWith('0') ? digits.slice(1) : digits;
    // Any short run of non-alphanumerics may sit between the digits.
    return new RegExp(core.split('').join('[^0-9A-Za-z]{0,2}'), 'g');
  }
  return new RegExp(escapeRe(value).replace(/\s+/g, '\\s*'), 'gi');
}

/* -------------------------------------------------------------------------- */
/* L2 — the masker                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Replace every identity value in `text` with its placeholder.
 *
 * Deterministic, which is what keeps a stored event replayable: running a
 * candidate model over the masked snapshot reproduces the conditions the label
 * was made under. Run over advert text and over model-written prose alike — a
 * verdict's `note` or a requirement's `evidence` can quote its input, and a
 * reason that quotes an email address is the same leak as the address itself.
 */
export function maskText(text: string, priv: PrivateData | null): string {
  let out = text;
  for (const [value, token] of replacements(priv)) {
    out = out.replace(patternFor(value), token);
  }
  return out;
}

/** `maskText` over every string in a structure, keys included nowhere else. */
export function maskDeep<T>(value: T, priv: PrivateData | null): T {
  if (typeof value === 'string') return maskText(value, priv) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => maskDeep(item, priv)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = maskDeep(item, priv);
    }
    return out as unknown as T;
  }
  return value;
}

/**
 * The contact block as an event may hold it: placeholders for identity, the
 * public fields verbatim, and nothing at all where a predicate belongs.
 *
 * A `predicate` field is *absent*, not blanked. An empty string in a slot the
 * model reads teaches it that the field is usually empty; leaving the key out
 * teaches it that the answer arrives somewhere else, which is true.
 */
export function maskedContact(priv: PrivateData | null): Record<string, string> {
  const contact = priv?.contact;
  if (!contact) return {};

  const out: Record<string, string> = {};
  for (const [field, sensitivity] of Object.entries(CONTACT_SENSITIVITY) as Array<[ContactField, Sensitivity]>) {
    if (sensitivity === 'predicate') continue;
    const value = spellings(contact[field])[0] ?? '';
    if (!value.trim()) continue;
    out[field] = sensitivity === 'identity' ? (PLACEHOLDER[field] ?? '{{REDACTED}}') : value.trim();
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* predicates — what the decision actually consumed                            */
/* -------------------------------------------------------------------------- */

export type SalaryPredicate = 'meets' | 'below' | 'unstated';
export type RightToWorkPredicate = 'authorised' | 'needs_sponsorship' | 'unstated';
export type NoticePredicate = 'immediate' | 'up_to_1_month' | 'over_1_month' | 'unstated';
export type ReachPredicate = 'reachable' | 'out_of_reach' | 'unstated';

export interface Predicates {
  rightToWork: RightToWorkPredicate;
  notice: NoticePredicate;
  salary: SalaryPredicate;
  location: ReachPredicate;
}

/**
 * The floor, as a number, from prose like "£31,000 - £37,000" or "31k".
 *
 * `k` is multiplied out and a bare number under 1,000 is read as thousands,
 * because "expects 60" in a salary field is not sixty pounds. Returns null when
 * nothing numeric is there, which becomes `unstated` rather than a guess.
 */
export function salaryFloor(expectation: unknown): number | null {
  for (const spelling of spellings(expectation)) {
    const match = spelling.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(k\b)?/i);
    if (!match) continue;
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value <= 0) continue;
    if (match[2] || value < 1000) return Math.round(value * 1000);
    return Math.round(value);
  }
  return null;
}

/**
 * Does this advert clear the floor, worked out here rather than asked of a
 * model.
 *
 * Comparing two numbers is not a job for a language model, and doing it in code
 * means the owner's figure never has to enter a training example at all: the
 * student is taught to *use* the answer, not to compute it. That is why this is
 * the shape that is stored instead of a salary band.
 *
 * The advert's top of range is what is compared, not its bottom: a posting of
 * "£28,000 - £37,000" against a £34,000 floor is negotiable, not a refusal.
 */
export function salaryPredicate(job: Pick<JobDetail, 'salaryMin' | 'salaryMax'>, floor: number | null): SalaryPredicate {
  if (floor === null) return 'unstated';
  const offered = job.salaryMax ?? job.salaryMin;
  if (offered === null || offered === undefined || !Number.isFinite(offered) || offered <= 0) return 'unstated';
  return offered >= floor ? 'meets' : 'below';
}

function rightToWorkPredicate(contact: KnownContact): RightToWorkPredicate {
  const text = [...spellings(contact.workAuthorisation), ...spellings(contact.permitDetail)]
    .join(' ')
    .toLowerCase();
  if (!text.trim() || /^\[.*\]$/.test(text.trim())) return 'unstated';
  // "no sponsorship required" contains "sponsorship", so the negated form is
  // tested first or every authorised record reads as needing one.
  if (/\bno sponsorship\b|\bwithout sponsorship\b|\bnot require sponsorship\b/.test(text)) return 'authorised';
  if (/\bsponsorship\b|\bvisa\b|\btier 2\b|\bskilled worker\b/.test(text)) return 'needs_sponsorship';
  if (/\bauthoris|\bauthoriz|\bright to work\b|\bcitizen\b|\bsettled\b/.test(text)) return 'authorised';
  return 'unstated';
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

function noticePredicate(contact: KnownContact): NoticePredicate {
  const text = spellings(contact.noticePeriod).join(' ').toLowerCase();
  if (!text.trim() || /^\[.*\]$/.test(text.trim())) return 'unstated';
  if (/\bimmediate|\bnone\b|\bavailable now\b/.test(text)) return 'immediate';

  /* A notice period is written in words at least as often as in digits: "One
     month" is what the record ships with and "Three months" is what the next
     job puts there. Reading digits alone made every spelled-out period
     `unstated`, which is the answer that decides nothing. */
  const count = (unit: string): number | null => {
    const digits = text.match(new RegExp(`(\\d+)\\s*${unit}`));
    if (digits) return Number(digits[1]);
    const word = text.match(new RegExp(`\\b(${Object.keys(WORD_NUMBERS).join('|')})\\s+${unit}`));
    if (word) return WORD_NUMBERS[word[1]!]!;
    return new RegExp(`\\ba\\s+${unit}`).test(text) ? 1 : null;
  };

  const weeks = count('week');
  if (weeks !== null) return weeks <= 4 ? 'up_to_1_month' : 'over_1_month';

  const months = count('month');
  if (months !== null) return months <= 1 ? 'up_to_1_month' : 'over_1_month';

  return 'unstated';
}

/**
 * Every predicate for one advert, from the record and the advert together.
 *
 * `location` reuses `reachable`, the same function the live constraint check
 * runs, so the stored predicate and the shown verdict cannot drift apart.
 */
export function predicatesFor(priv: PrivateData | null, job: Partial<JobDetail>): Predicates {
  const contact = (priv?.contact ?? {}) as KnownContact;
  const places = placesFor(contact);
  const location = (job.location ?? '').trim();

  return {
    rightToWork: rightToWorkPredicate(contact),
    notice: noticePredicate(contact),
    salary: salaryPredicate(
      { salaryMin: job.salaryMin ?? null, salaryMax: job.salaryMax ?? null },
      salaryFloor(contact.salaryExpectation),
    ),
    location:
      !places.length || !location ? 'unstated' : reachable(location, places) ? 'reachable' : 'out_of_reach',
  };
}

/* -------------------------------------------------------------------------- */
/* L3 — the re-scan                                                            */
/* -------------------------------------------------------------------------- */

export interface LeakFinding {
  /** Which record field matched. Never the value: a report that quotes the
      thing it found has written it into whatever reads the report. */
  field: string;
  /** Where in the structure, as a dotted path. */
  at: string;
  length: number;
}

/**
 * Anything in `value` that still matches a live record literal.
 *
 * This is the layer that does hold the literals, and it is the reason the
 * training side's scan works on shapes instead: an exact check needs a copy of
 * the values, so there is exactly one of these and it lives beside the record
 * rather than beside the weights.
 *
 * A hit means the masker missed something — a new field, a new code path — so
 * the caller fails the export rather than dropping the row. A silent drop
 * leaves a smaller dataset than anyone thinks and a bug nobody finds.
 */
export function findLiterals(value: unknown, priv: PrivateData | null, at = '$'): LeakFinding[] {
  const found: LeakFinding[] = [];

  const walk = (node: unknown, path: string): void => {
    if (typeof node === 'string') {
      for (const [literal, token] of replacements(priv)) {
        // The placeholder itself is the correct outcome, not a finding.
        if (node.includes(token)) continue;
        if (patternFor(literal).test(node)) {
          found.push({ field: token, at: path, length: literal.length });
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, item] of Object.entries(node as Record<string, unknown>)) walk(item, `${path}.${key}`);
    }
  };

  walk(value, at);
  return found;
}
