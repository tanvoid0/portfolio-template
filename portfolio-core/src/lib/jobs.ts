/**
 * Imported adverts, and how well one actually fits.
 *
 * Two halves that are one movement: shape whatever arrived into one
 * predictable record, then decide whether it is worth an application at all,
 * before spending a model call, and an evening, tailoring a CV for it. The
 * code lives in `./jobs/` (adverts and boards, constraints, fit); this file
 * re-exports it so `@lib/jobs` and every path import keep working.
 *
 * There is no job board here, and there is one search. This app aggregates
 * nothing: adverts arrive from the browser extension's capture pipeline, from
 * an agent holding a job-board tool of its own, pasted by hand into the CV
 * panel, or — the sources that go and look — from a named employer's public
 * board on Greenhouse, Lever, Ashby or Workable. `coerceJob` is the one door
 * all of them come through, and `collectBoard` is the one filter: an adapter knows its own
 * source's quirks and hands the result to that door, and never gets an idea of
 * its own about what the search or the location filter mean.
 *
 * The fit verdict is the other half. It answers, from the applicant's own
 * record and nothing else: what is strong here, what is thin, what the advert
 * asks for that cannot be evidenced, and whether this is worth the evening. It
 * never invents a qualification to make a number look better — an unevidenced
 * requirement is reported red, exactly as `score.ts` reports an unevidenced
 * advert term as a gap rather than as a keyword to paste in.
 */

/* The implementation is in `./jobs/`, split by seam: types, text, advert, boards, constraints, fit.
   Import from this file, not from the folder; the folder's helpers are for each other. */

export type {
  Constraint,
  ConstraintKey,
  ConstraintVerdict,
  Constraints,
  Fit,
  FitLevel,
  FitRequirement,
  JobDetail,
  JobResult,
} from './jobs/types';
export { CONSTRAINT_KEYS } from './jobs/types';
export {
  atsRef,
  coerceJob,
  employerFromToken,
  employerName,
  jobFromCapture,
  matchApplications,
  parseSalary,
  placesFor,
  reachable,
  salaryOf,
  urlKey,
} from './jobs/advert';
export type { BoardName, BoardOptions, BoardResult } from './jobs/boards';
export {
  BOARD_TOKEN,
  BOARDS,
  boardSpec,
  isBoardName,
  jobsFromAshby,
  jobsFromGreenhouse,
  jobsFromLever,
  jobsFromWorkable,
} from './jobs/boards';
export { toPlainText } from './jobs/text';
export {
  blockers,
  byReachability,
  coerceConstraints,
  CONSTRAINT_LABEL,
  constraintsAnswered,
  recordConstraints,
  STOPPING_KEYS,
  withConstraints,
} from './jobs/constraints';
export { coerceFit, fitLevel, fitNotes, fitPrompt, keywordFit, seniorityCap } from './jobs/fit';
