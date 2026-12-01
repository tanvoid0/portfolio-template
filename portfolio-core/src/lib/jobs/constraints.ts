/** Whether a job can be taken, as opposed to done: the four constraints, what stops an application, the inbox order. */

import { REGION } from '../region';
import { atsRef, reachable } from './advert';
import { line } from './text';
import { CONSTRAINT_KEYS } from './types';
import type { ConstraintKey, ConstraintVerdict, Constraints, Fit, JobDetail } from './types';

/** What each one is called on screen, so the inbox and the advert page agree. */
export const CONSTRAINT_LABEL: Record<ConstraintKey, string> = {
  authorisation: 'Right to work',
  location: 'Location',
  open: 'Still open',
  salary: 'Salary',
};

const VERDICTS: ConstraintVerdict[] = ['yes', 'no', 'unknown'];

/**
 * Whatever came back, as four answers.
 *
 * An unrecognised verdict becomes `unknown` rather than `no`, which is the
 * opposite of how `coerceFit` treats a requirement level and for the opposite
 * reason. There, guessing high claims a qualification the applicant does not
 * have. Here, guessing `no` hides a job they could have taken.
 */
export function coerceConstraints(raw: unknown): Constraints {
  const r = (raw ?? {}) as Record<string, unknown>;

  return Object.fromEntries(
    CONSTRAINT_KEYS.map((key) => {
      const one = (r[key] ?? {}) as Record<string, unknown>;
      return [
        key,
        {
          verdict: VERDICTS.includes(one.verdict as ConstraintVerdict)
            ? (one.verdict as ConstraintVerdict)
            : 'unknown',
          note: line(one.note, 240),
        },
      ];
    }),
  ) as Constraints;
}

/**
 * The constraints that stop an application, which is a shorter list than the
 * four.
 *
 * Right to work, location and the closing date are impossibilities: the job
 * cannot be taken however much the applicant wants it. **Salary is not one of
 * those.** It is a preference, it is negotiable, and it is read against a record
 * field holding a single bare figure with no location attached — which is the
 * wrong shape for it, because pay differs by place and the record cannot say so.
 * As a stop it would park roles that pay more than was asked for.
 *
 * So salary is still asked, still stored and still shown on the row and on the
 * advert page. It just does not park anything. That follows the asymmetry the
 * rest of this file is built on: a guessed `no` hides a job the applicant could
 * have had, and is the worse mistake of the two.
 */
export const STOPPING_KEYS: readonly ConstraintKey[] = ['authorisation', 'location', 'open'];

export const blockers = (fit: { constraints?: Constraints } | null | undefined): ConstraintKey[] =>
  fit?.constraints ? STOPPING_KEYS.filter((key) => fit.constraints![key]?.verdict === 'no') : [];

/**
 * Whether a stored verdict was ever asked the constraint questions.
 *
 * The field being present proves nothing. `coerceConstraints` fills all four in
 * on the way out of the store, so a verdict written before this route knew what
 * a constraint was comes back looking answered, and a cache keyed on the field
 * means the rows that most need the question are the only ones that never get
 * it, and those can be the exact rows these exist to sink.
 *
 * `location` and `open` are no evidence either way, because `withConstraints`
 * writes those from the record over whatever was stored. The two the model alone
 * answers are the two that can say whether it ran, and it is told to give a
 * sentence whichever way it goes, so the note is its signature.
 */
export const constraintsAnswered = (fit: { constraints?: Constraints } | null | undefined): boolean =>
  Boolean(fit?.constraints?.authorisation?.note || fit?.constraints?.salary?.note);

/**
 * The inbox order: as it was, except that a job which cannot be taken sinks
 * below every job which can.
 *
 * The score is deliberately not part of this. A high score can belong to a
 * role the applicant cannot accept, and sorting by score puts it first because
 * it is a large number. Reachability is the question
 * that comes before the others, so it is the only one allowed to reorder, and
 * everything within a group keeps the order it arrived in.
 *
 * Sunk rather than hidden: what makes a row unreachable is the record, and the
 * record changes. A notice period served or a visa granted turns these back into
 * jobs, which is only visible if they are still on the page.
 */
export const byReachability = <T extends { fit?: Fit }>(jobs: T[]): T[] =>
  jobs
    .map((job, index) => ({ job, index, stopped: blockers(job.fit).length > 0 }))
    .sort((a, b) => Number(a.stopped) - Number(b.stopped) || a.index - b.index)
    .map((entry) => entry.job);

/**
 * The two constraints the record can answer without a model, and exactly.
 *
 * Location is `reachable`, the same word-bounded match the Greenhouse import
 * already filters on, so an advert kept by the import cannot then be parked by
 * the assessment for being somewhere else. A model asked the same question in
 * prose puts "UK" inside "Ukraine".
 *
 * `open` is here for a different reason: it is the one constraint that goes
 * stale on its own. A verdict is cached against the advert text and the record,
 * and neither of those changes when a deadline passes, so an expiry read once
 * and stored would keep saying `yes` the day after it closed. Recomputing it per
 * request costs nothing and cannot be wrong about the date.
 *
 * A key is omitted rather than answered `unknown` when the record or the advert
 * is silent, so the caller can spread this over the model's read and only
 * override what it actually knows.
 */
export function recordConstraints(
  job: Pick<JobDetail, 'sponsor' | 'closedAt' | 'openCheckedAt'> & {
    location?: string;
    url?: string;
    expires?: string;
    description?: string;
    title?: string;
  },
  places: string[],
  needsSponsorship = false,
  today = new Date().toISOString().slice(0, 10),
): Partial<Constraints> {
  const hard: Partial<Constraints> = {};

  /* Authorisation, when the record says a sponsor is required.
     "Are you allowed to work here" and "will THIS employer sponsor you" are
     different questions, and a model can answer the first in the words of the
     second. The prompt already says silence is not an offer, but a prompt is
     guidance and this is a fact
     the record settles, so it belongs here with location and the closing date.

     "unknown" rather than "no", and the distinction is the whole care of it. An
     advert that says nothing has not refused, and parking every silent advert
     would throw away most of the board on a guess. "unknown" leaves the row
     takeable and puts the question where it has to be asked anyway, which is
     before the evening goes into the application rather than after. Only an
     advert saying it plainly earns a "no".

     Left alone entirely when the record does not say a sponsor is needed: there
     is no question to answer, and writing "unknown" over the model's read would
     lose the employment-type reasoning it does do well. */
  if (needsSponsorship) {
    const text = `${job.title ?? ''} ${job.description ?? ''}`.toLowerCase();
    const refuses = /\b(no|not|cannot|unable to|do not|does not|won'?t)\b[^.]{0,40}\bsponsor/.test(text);
    const offers = /\b(sponsor|sponsorship|skilled worker|visa)\b/.test(text);

    if (refuses) {
      hard.authorisation = {
        verdict: 'no',
        note: 'Your record needs a sponsor and this advert says sponsorship is not offered.',
      };
    } else if (job.sponsor && offers) {
      hard.authorisation = { verdict: 'yes', note: 'This advert says it offers sponsorship.' };
    } else if (job.sponsor) {
      /* The register's read, once an advert has neither refused nor offered.
         Licensed is not the same as willing for this role, which the note says. */
      hard.authorisation = { verdict: job.sponsor.verdict, note: job.sponsor.note ?? 'From the sponsor register.' };
    } else if (!offers) {
      hard.authorisation = {
        verdict: 'unknown',
        note: `Your record needs ${REGION === 'uk' ? 'a Skilled Worker sponsor' : 'visa sponsorship'} and this advert does not mention sponsorship. Ask before spending an evening on it.`,
      };
    }
  }

  const location = (job.location ?? '').trim();
  if (places.length && location) {
    hard.location = reachable(location, places)
      ? { verdict: 'yes', note: `Your record places you within reach of "${location}".` }
      : { verdict: 'no', note: `This advert is in "${location}", which your record does not put you within reach of.` };
  }

  const expires = (job.expires ?? '').trim();
  if (expires) {
    hard.open =
      expires < today
        ? { verdict: 'no', note: `The advert closed on ${expires}.` }
        : { verdict: 'yes', note: `The advert is open until ${expires}.` };
  }

  /* A probe of the advert's own page beats a date: closed is final, and a fresh
     open check stands in for a deadline the advert never carried. */
  if (job.closedAt) {
    hard.open = { verdict: 'no', note: `The advert was found closed on ${job.closedAt.slice(0, 10)}.` };
  } else if (
    job.openCheckedAt &&
    atsRef(job.url ?? '') && // a 200 from an employer page or SPA proves nothing; the stamp is only a skip marker there
    hard.open?.verdict !== 'no' &&
    Date.parse(job.openCheckedAt) > Date.parse(today) - 7 * 864e5
  ) {
    hard.open = { verdict: 'yes', note: `The advert was still open on ${job.openCheckedAt.slice(0, 10)}.` };
  }

  return hard;
}

/**
 * A verdict, with what the record itself can settle written over the top.
 *
 * Applied to a cached verdict as well as a fresh one, deliberately: `open`
 * depends on today's date rather than on the advert, so serving it from a cache
 * keyed on text would be answering a question nobody asked with an answer about
 * a different day. @see `recordConstraints`.
 */
export const withConstraints = (fit: Fit, hard: Partial<Constraints>): Fit => ({
  ...fit,
  constraints: { ...coerceConstraints(fit.constraints), ...hard },
});
