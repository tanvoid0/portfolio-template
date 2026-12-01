/** Shapes: an advert, the fit verdict on it, and the constraints that verdict carries. */

/* -------------------------------------------------------------------------- */
/* imported adverts                                                            */
/* -------------------------------------------------------------------------- */

export interface JobResult {
  id: string;
  title: string;
  company: string;
  location: string;
  salaryMin: number | null;
  salaryMax: number | null;
  currency: string;
  /** ISO date the advert went up, or '' when it did not carry one. */
  posted: string;
  expires: string;
  url: string;
  /** A short blurb from the advert. Enough to triage, never enough to tailor. */
  snippet: string;
}

export interface JobDetail extends JobResult {
  /** The whole advert as plain text. This is what everything downstream reads. */
  description: string;
  contract: string;
  externalUrl: string;
  /**
   * The last reasoned verdict for this advert, kept so that reading a row twice
   * does not cost two model calls, and `fitKey` — a digest of the advert and
   * the record it was judged against. A verdict whose key no longer matches is
   * a verdict about something that has since changed, and is thrown away rather
   * than shown. Absent on a freshly imported advert: `coerceJob` never carries
   * one in from outside.
   *
   * @see `POST /api/admin/jobs`
   */
  fit?: Fit;
  fitKey?: string;
  /** The sponsor register's read on the employer. Carried across a re-import like `fit`. */
  sponsor?: { verdict: 'yes' | 'no' | 'unknown'; name?: string; note?: string; checkedAt: string };
  /** ISO time the advert was found closed, and when it was last probed. */
  closedAt?: string;
  openCheckedAt?: string;
}

/* -------------------------------------------------------------------------- */
/* fit                                                                         */
/* -------------------------------------------------------------------------- */

/** Green: evidenced. Amber: partly, or adjacent. Red: nothing in the record supports it. */
export type FitLevel = 'green' | 'amber' | 'red';

export interface FitRequirement {
  requirement: string;
  level: FitLevel;
  /** What in the record backs it up, or plainly that nothing does. */
  evidence: string;
}

export interface Fit {
  /** 0-100. How much of what this advert asks for the record can evidence. */
  score: number;
  level: FitLevel;
  verdict: string;
  strengths: string[];
  weaknesses: string[];
  reasonsToJoin: string[];
  reasonsToPause: string[];
  /**
   * Whether this job can be TAKEN, which is a different question from whether it
   * can be done and is deliberately kept out of `score`. @see `Constraints`.
   */
  constraints: Constraints;
  requirements: FitRequirement[];
  /** False when this came from the keyword fallback rather than from the model. */
  reasoned: boolean;
  reason?: string;
}

/* -------------------------------------------------------------------------- */
/* hard constraints                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The four questions that are not about capability.
 *
 * `score` answers "could this person do the job". These answer "could this
 * person take the job", and flattening the two into one integer ranks the
 * unreachable above the reachable: a high score can sit on a role the person
 * is not able to accept at all, or on one that has closed to applications.
 *
 * So these sit beside the score and never inside it. A `no` is a stop, not a
 * deduction: it does not lower the number, it disqualifies the row.
 *
 * Three of the four, at least. Salary is asked and reported here and does not
 * stop anything, for the reason set out on `blockers` — it is the one of these
 * that is a preference rather than an impossibility.
 *
 * `unknown` is a first-class answer and the default. The advert is often silent,
 * and the failure worth avoiding is a guessed `no` parking a job that was
 * available all along.
 */
export type ConstraintVerdict = 'yes' | 'no' | 'unknown';

export const CONSTRAINT_KEYS = ['authorisation', 'location', 'open', 'salary'] as const;

export type ConstraintKey = (typeof CONSTRAINT_KEYS)[number];

export interface Constraint {
  verdict: ConstraintVerdict;
  /** Why, in one sentence, whichever way it went. */
  note: string;
}

export type Constraints = Record<ConstraintKey, Constraint>;
