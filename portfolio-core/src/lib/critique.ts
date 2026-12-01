/**
 * The adversarial read of a generated document.
 *
 * `review.ts` is the other kind of review and they are easy to confuse. That one
 * breaks the model's changes into pieces a person can accept or discard: it asks
 * "do you want this edit". This one asks the different and less comfortable
 * question: "is this document wrong, and would a recruiter notice".
 *
 * It exists because a writer cannot mark its own homework. `generate.ts` already
 * forbids introducing a claim the record does not support, already scores its own
 * output on the way out, and a document can still claim something with
 * nothing behind it. An instruction inside a prompt is not a guard, and
 * a guard the same call runs on itself is barely one.
 *
 * Two passes, in this order, and the order is the point:
 *
 * 1. **Mechanical.** Unsupported advert terms and dashes used as punctuation.
 *    Deterministic, free, and certain. These are found before any model is asked
 *    anything, so a document with no model service configured is still checked
 *    for the two failures that cost the most.
 * 2. **Reasoned.** Evidence the document left on the floor, and the sentences a
 *    recruiter gives up on. Only a model can see these, and it is wrong often
 *    enough that its findings are worth reading rather than obeying.
 *
 * Nothing here edits. A finding names where, what is wrong, and what a fix has to
 * achieve. Somebody else writes the sentence, which is the whole reason this
 * module is separate from the one that wrote it in the first place.
 */

import { SPELLING } from './region';
import { reviewFields } from './review';
import type { ApplicationDocument } from './documents';
import type { FitRequirement } from './jobs';
import * as theme from '@profile/theme';

export const FINDING_KINDS = ['unsupported', 'dash', 'missed', 'cost'] as const;

export type FindingKind = (typeof FINDING_KINDS)[number];

export interface Finding {
  kind: FindingKind;
  /**
   * True for anything that makes the document untrue or unmistakably machine
   * written. Those are not preferences and a person should not be asked to
   * weigh them against a deadline.
   */
  blocking: boolean;
  /**
   * A `reviewFields` id where one applies, so a finding is addressable by the
   * same handle the change-review UI already edits by. Otherwise a section name.
   */
  where: string;
  problem: string;
  /** What a fix has to achieve. Never the replacement sentence itself. */
  fix: string;
}

export interface Critique {
  findings: Finding[];
  /** False when no model was available and this is the mechanical pass alone. */
  reasoned: boolean;
  /** ISO timestamp, so a stored critique can be recognised as older than the document. */
  at: string;
  reason?: string;
}

const BLOCKING: Record<FindingKind, boolean> = {
  unsupported: true,
  dash: true,
  missed: false,
  cost: false,
};

/* -------------------------------------------------------------------------- */
/* the mechanical pass                                                         */
/* -------------------------------------------------------------------------- */

/**
 * An em dash or an en dash standing between words.
 *
 * A range is not this. `2024 – present` and `2021–2023` are how a period is
 * written, the app writes them itself in `documents.ts`, and flagging them would
 * put a finding on every document ever generated: the fastest way to teach
 * somebody to stop reading a findings list. So digit ranges come out first and
 * whatever dash is left is one used as punctuation.
 *
 * A hyphen is not this either, and is never flagged. `event-driven` and
 * `read-only` are words.
 */
/**
 * A digit before the dash and a date after it, allowing one word in between so
 * that `Jan 2000 – Dec 2000` reads as the range it is. Without the
 * word, a month-name range on a certification put a finding on a document that
 * had nothing wrong with it, which is the noise this guard exists to prevent.
 *
 * It gives up one true finding to do that. `Version 2 — 30% faster` looks like a
 * range to this and is missed. That is the right way round: a missed dash costs
 * one sentence, and a finding on every date costs the reader's attention for
 * the whole list.
 */
const RANGE = /\d\s*[—–]\s*[a-z]{0,10}\s*(\d|present\b|now\b|date\b)/gi;
const DASH = /[—–]/;

export const dashAsPunctuation = (text: string): boolean => DASH.test(text.replace(RANGE, ' '));

/** The dash with enough either side of it to recognise the sentence. */
function dashContext(text: string): string {
  const cleaned = text.replace(RANGE, (match) => ' '.repeat(match.length));
  const at = cleaned.search(DASH);
  if (at < 0) return '';
  return `${at > 30 ? '…' : ''}${text.slice(Math.max(0, at - 30), at + 31).trim()}${at + 31 < text.length ? '…' : ''}`;
}

/**
 * What is certainly wrong, found without asking anybody.
 *
 * `unsupported` comes from the caller because `scoreCv` already works it out on
 * the way out of the generate route, and running the same arithmetic twice would
 * be two answers that can disagree.
 */
export function mechanicalFindings(document: ApplicationDocument, unsupported: string[] = []): Finding[] {
  const findings: Finding[] = [];

  for (const term of unsupported.slice(0, 12)) {
    findings.push({
      kind: 'unsupported',
      blocking: true,
      where: 'document',
      problem: `The document claims "${term}", which the advert asks for and your record does not evidence.`,
      fix: `Remove the claim, or add the evidence to your record first. It will be asked about at interview.`,
    });
  }

  /* Field by field rather than over the whole document as one string, so the
     finding names somewhere a person can go and edit. These are the same ids the
     change-review screen keys on. */
  for (const field of reviewFields(document, document)) {
    const text = field.read(document);
    if (!dashAsPunctuation(text)) continue;

    findings.push({
      kind: 'dash',
      blocking: true,
      where: field.id,
      problem: `${field.label} uses a dash as punctuation: "${dashContext(text)}". It is the plainest signal in a document that a model wrote it, and a recruiter reading a hundred applications is looking for exactly that.`,
      fix: 'Use a comma, a colon or a full stop, or rewrite the sentence. Hyphenated compounds are words and stay.',
    });
  }

  return findings;
}

/* -------------------------------------------------------------------------- */
/* the reasoned pass                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The prompt, kept beside the shape it has to produce.
 *
 * The record goes first and the document last, for the same reason `fitPrompt`
 * orders its blocks that way: the record is identical on every critique and by
 * far the biggest block, and a prompt whose opening the model has already seen is
 * billed at a discount, which only holds while the identical part comes first.
 *
 * The mechanical findings go in too. Not to be repeated back, but because a model
 * that has already been told about the unsupported claims stops reporting them as
 * its own discovery and spends its output on the two things only it can see.
 */
export function critiquePrompt(
  document: ApplicationDocument,
  jobAd: string,
  source: unknown,
  {
    requirements = [],
    fieldIds = [],
    already = [],
  }: { requirements?: FitRequirement[]; fieldIds?: string[]; already?: Finding[] } = {},
): string {
  return `You read one job application document the way a recruiter with a hundred of
them and an afternoon would: looking for the reason to put it down. You are
advising the applicant, so say what is wrong rather than what is fine.

ABSOLUTE RULES
1. Report findings. Do not rewrite the document and do not supply replacement
   sentences. "fix" says what a fix has to achieve, in one sentence.
2. Every finding must name something in THIS document against THIS advert. What
   you would personally look for in a candidate is not a finding.
3. Never suggest adding a claim SOURCE_DATA does not support. If the advert asks
   for something the applicant has not got, the document is right to be silent
   about it, and telling them to add it anyway is the worst answer you can give.
   Never invent or assume ${theme.prompts.neverInvent}.
4. Return ONLY a JSON object of exactly this shape. No commentary, no markdown.
   {
     "findings": [{
       "kind": "unsupported|missed|cost",
       "where": "a FIELD_ID, or a section name if none fits",
       "problem": "what is wrong, quoting the document where it helps",
       "fix": "what a fix has to achieve"
     }]
   }
5. The three kinds, in the order they cost the applicant something:
   "unsupported" - the document says or implies something SOURCE_DATA does not
     support. Seniority it does not show, ownership of somebody else's work, a
     duration stated more generously than the dates allow. ALREADY_FOUND lists
     the ones a word match caught; do not repeat those, find the ones it cannot
     see, and report none if there are none.
   "missed" - a requirement in REQUIREMENTS marked green or amber that this
     document never answers. Name the requirement and say where in SOURCE_DATA
     the answer is. This is usually the most useful thing you will find.
   "cost" - a sentence that costs a reader more than it returns. An opening that
     could preface any application, a responsibility where an outcome belonged,
     the same point made in both the CV and the letter, a buried lead.
6. At most 10 findings. Fewer is better. An empty list is a valid answer and a
   padded one is worse than useless, because it teaches the applicant to skim.
7. ${SPELLING}. Plain and short. No praise, no encouragement, no summary of
   what the document does well. No em dashes.

SOURCE_DATA
${JSON.stringify(source)}

FIELD_IDS
${fieldIds.join(', ') || '(none)'}

REQUIREMENTS
${requirements.length ? JSON.stringify(requirements) : '(no fit assessment for this advert)'}

ALREADY_FOUND
${already.length ? JSON.stringify(already.map((f) => ({ kind: f.kind, where: f.where, problem: f.problem }))) : '(nothing)'}

DOCUMENT
${JSON.stringify(document)}

JOB_ADVERT
"""
${jobAd.slice(0, 20_000)}
"""

Return only the JSON object described in rule 4.`;
}

const line = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/**
 * The model's answer, forced into the shape the dashboard renders.
 *
 * An unrecognised kind becomes `cost`, which is the harmless one. The two
 * blocking kinds are conclusions with consequences, and a finding promoted into
 * one by a typo would stop a document going out for no reason anybody can see.
 * `dash` is never accepted from the model at all: it is decided by a regular
 * expression that cannot be wrong about it, and a second opinion on a character
 * is only a chance to disagree.
 */
export function coerceFindings(raw: unknown): Finding[] {
  const list = (raw ?? {}) as Record<string, unknown>;

  return (Array.isArray(list.findings) ? list.findings : [])
    .slice(0, 10)
    .map((item) => {
      const f = (item ?? {}) as Record<string, unknown>;
      const kind: FindingKind =
        f.kind === 'unsupported' || f.kind === 'missed' ? (f.kind as FindingKind) : 'cost';

      return {
        kind,
        blocking: BLOCKING[kind],
        where: line(f.where, 80) || 'document',
        problem: line(f.problem, 400),
        fix: line(f.fix, 300),
      };
    })
    .filter((f) => f.problem);
}

/** How many of these stop the document going out as it stands. */
export const blocking = (findings: Finding[]): Finding[] => findings.filter((f) => f.blocking);

/**
 * Mechanical findings and reasoned ones, in the order they cost something.
 *
 * Blocking first, and within that the order they were found, which puts the
 * certain ones above the argued ones. A list that opens with a note about a
 * paragraph reading flat, when the third entry says the document claims a
 * qualification the applicant does not have, is a list that buried its point.
 */
export const rank = (findings: Finding[]): Finding[] =>
  findings
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => Number(b.finding.blocking) - Number(a.finding.blocking) || a.index - b.index)
    .map((entry) => entry.finding);

/**
 * The last critique, as instructions for the next draft.
 *
 * This is what makes the Writer and the Recruiter a loop rather than two things
 * that happen in order. Without it the Recruiter files "these bullets claim what
 * the record cannot evidence", the Writer regenerates from the same record and
 * the same advert knowing nothing of it, and whether the fabrication comes back
 * is chance.
 *
 * The findings go in through `notes`, which is the one channel `generate`
 * already has for "and this time, do that differently", and they arrive as the
 * applicant's own instructions. What each one carries is what a fix has to
 * ACHIEVE: `critiquePrompt` refuses to let the reviewer write the replacement
 * sentence, so this hands over an instruction and never prose to paste.
 *
 * Shared by the assistant's `run_role` and by the document screen's own Tailor
 * button, because a second copy of this is the copy that drifts, and the screen
 * a person actually sits at is the one that had no loop at all.
 *
 * Returns an empty string when there is nothing to answer, so a caller can pass
 * the result straight through.
 */
export function reviewNotes(findings: Finding[] | null | undefined, kind: 'cv' | 'letter'): string {
  const found = findings ?? [];
  if (!found.length) return '';

  const label = kind === 'cv' ? 'CV' : 'cover letter';

  return [
    `A reviewer read the last draft of this ${label} and raised ${found.length} ${
      found.length === 1 ? 'finding' : 'findings'
    }. Answer every one of them in this draft.`,
    ...rank(found).map(
      (finding, index) =>
        `${index + 1}. [${finding.blocking ? 'must fix' : 'should fix'}] ${finding.where || 'the document'}: ${
          finding.problem
        } Fix: ${finding.fix}`,
    ),
  ].join('\n');
}

/* -------------------------------------------------------------------------- */
/* the send gate                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Whether an application may be declared `applied`.
 *
 * No document goes out while its critique carries a
 * blocking finding. Findings that a loop reports and nothing enforces get sent anyway. This is the enforcement, and it lives beside
 * the findings rather than in the route so `apply:status`, the dashboard and
 * an external scheduler all get the same answer.
 *
 * A document present with no critique at all is refused too. The screen drops
 * the stored critique the moment a document changes, so "no critique" is also
 * what a regenerated draft looks like, and sending it would claim a check
 * nobody made.
 *
 * Only the transition is gated. A row already `applied` may carry anything:
 * the send happened, and the record's job is to say so.
 */
export function sendGate(application: {
  cv?: unknown;
  letter?: unknown;
  critique?: Partial<Record<'cv' | 'letter', Critique>>;
}): { ok: true } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];

  for (const kind of ['cv', 'letter'] as const) {
    if (!application[kind]) continue;
    const label = kind === 'cv' ? 'The CV' : 'The letter';
    const critique = application.critique?.[kind];

    if (!critique) {
      reasons.push(`${label} has not been read back since it last changed.`);
      continue;
    }
    for (const finding of blocking(critique.findings)) {
      reasons.push(`${label}, ${finding.where}: ${finding.problem}`);
    }
  }

  return reasons.length ? { ok: false, reasons } : { ok: true };
}
