import type { CvDocument, CvSelection, LetterDocument } from './types';
/* Type-only, and so erased before it can be a cycle: `critique.ts` reads this
   module's document shapes and this module names its result on the record. */
import type { Critique } from '../critique';
/* Type-only for the same reason: an application made from an imported advert
   keeps the verdict that advert was given, and `jobs.ts` owns its shape. */
import type { Fit } from '../jobs';

/**
 * The pipeline an application moves through. Deliberately few words, in order:
 * anything finer is a taxonomy nobody keeps up to date, and the point of the
 * list is to answer "what is waiting on me" in one glance.
 *
 * `hold` is the one that is not a stage of the pipeline. It is a finished draft
 * the owner has decided not to send yet, which is a different thing from one
 * that is not written. A role can be worth waiting on until the record has more to
 * show. Without it that decision lives in somebody's head
 * and the row reads as unfinished work.
 *
 * The ingest route only ever moves `draft` to `applied`, so a held row stays
 * held whatever a job board says about it.
 */
export type ApplicationStatus =
  | 'draft'
  | 'hold'
  | 'applied'
  | 'interview'
  | 'offer'
  | 'rejected'
  | 'withdrawn';

export const APPLICATION_STATUSES: ApplicationStatus[] = [
  'draft',
  'hold',
  'applied',
  'interview',
  'offer',
  'rejected',
  'withdrawn',
];

export interface Application {
  id: string;
  company: string;
  role: string;
  reference: string;
  jobAd: string;
  /** Hiring market the CV is scored against — see REGIONS in `./score`. */
  region?: string;
  cv: CvDocument | null;
  letter: LetterDocument | null;
  /** What went on the CV for this job. Absent means the whole record. */
  selection?: CvSelection;

  /* --- pipeline ----------------------------------------------------------
     All optional, all defaulting to something sensible when absent, because
     every one of them was added after applications already existed and a
     restored backup from before is still a valid record. */

  status?: ApplicationStatus;
  /**
   * The imported advert this came from, and its address.
   *
   * Both optional, because an application typed in by hand came from no row at
   * all. What they buy is the pair of links that were missing: the inbox can
   * say a row has been taken up rather than offering to take it up a second
   * time, and the document screen can open the advert it is written against
   * instead of leaving it as a sentence in the notes.
   */
  jobId?: string;
  url?: string;
  /**
   * The verdict that advert was given, carried across at the handoff.
   *
   * Not decoration. The assessment already worked out which of this advert's
   * requirements the record cannot evidence, and without this the writer starts
   * from the advert alone and re-derives it worse. `fitNotes` is what feeds it
   * into the next draft, the way `reviewNotes` feeds the read back.
   */
  fit?: Fit;
  /**
   * The last adversarial read of each document, keyed by which one it read.
   *
   * Kept so that "has anybody checked this" is answerable without paying for the
   * answer again, and so a draft nobody reviewed is visibly a different thing
   * from one that was reviewed and came back clean. Two documents go to the
   * employer and they fail differently, so they get a review each rather than
   * one that the second overwrites. @see `./critique`.
   */
  critique?: Partial<Record<'cv' | 'letter', Critique>>;
  /** ISO date the application actually went in. */
  appliedAt?: string;
  /** ISO date to chase it. The dashboard reports whichever is due first. */
  followUpAt?: string;
  /**
   * Which of the record's summaries led the CV: a key of `profile.summaries`.
   * Stored so a second tailoring run leads the same way as the first, and so
   * the choice is readable on the row rather than inferred from the prose.
   */
  variant?: string;
  /** Where the advert came from — a board, a recruiter, a referral. */
  source?: string;
  /** Free text: who was spoken to, what was promised, what to ask next. */
  notes?: string;
  /** Drafted answers to the advert's application questions. */
  answers?: { label: string; answer: string; draftedAt: string }[];
  /** ISO time the advert was found closed, and when it was last probed. */
  closedAt?: string;
  openCheckedAt?: string;

  createdAt: string;
  updatedAt: string;
}

/** Applications a week to aim at, and days of silence after `applied` before it counts as ghosted. */
export const WEEKLY_SEND_TARGET = 15;
export const GHOSTED_DAYS = 21;

/** The advert's address. Older applications carry it only in `reference`,
    which otherwise holds free text like "LinkedIn 1000000005". */
export function advertUrl(app: Pick<Application, 'url' | 'reference'>): string {
  return app.url || (/^https?:\/\//i.test(app.reference ?? '') ? app.reference : '');
}

/**
 * Days after a status change before the row is due a chase, by the status it
 * moved to. `applied` waits a fortnight: about the point when an
 * employer that was going to answer has. `interview` waits two days, which is
 * the thank-you note and the question about next steps.
 */
const FOLLOW_UP_DAYS: Partial<Record<ApplicationStatus, number>> = { applied: 14, interview: 2 };

/**
 * The dates a status change implies, filled in where the caller left them.
 *
 * `appliedAt` is set the first time a row reaches `applied` and never touched
 * again. `followUpAt` is set on a transition into `applied` or `interview` when
 * the caller did not set one, so the weekly sweep has a date to read rather
 * than a row that went quiet with nothing on it to say when quiet became late.
 * A row that is not changing status keeps whatever it had.
 */
export function transitionDates(
  previous: Pick<Application, 'status' | 'appliedAt' | 'followUpAt'> | undefined,
  next: Pick<Application, 'status' | 'appliedAt' | 'followUpAt'>,
  now = new Date(),
): Pick<Application, 'appliedAt' | 'followUpAt'> {
  const was = previous?.status ?? 'draft';
  const is = next.status ?? 'draft';
  if (was === is) return { appliedAt: next.appliedAt, followUpAt: next.followUpAt };

  const today = now.toISOString().slice(0, 10);
  const days = FOLLOW_UP_DAYS[is];
  const due = days === undefined ? undefined : new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10);

  return {
    appliedAt: next.appliedAt || previous?.appliedAt || (is === 'applied' ? today : undefined),
    followUpAt: next.followUpAt && next.followUpAt !== previous?.followUpAt ? next.followUpAt : (due ?? next.followUpAt),
  };
}

/**
 * Applies a selection to a freshly built document.
 *
 * Order is preserved, not the order of the selection: a CV lists roles newest
 * first regardless of which order somebody ticked the boxes in.
 */
export function applySelection(doc: CvDocument, selection?: CvSelection): CvDocument {
  if (!selection) return doc;

  const pick = <T>(list: T[] | undefined, wanted: number[] | undefined): T[] | undefined => {
    if (!list || !wanted?.length) return list;
    const keep = new Set(wanted);
    const filtered = list.filter((_, index) => keep.has(index));
    // Never hand back an empty section: a selection that matches nothing is a
    // stale selection, and a CV with no experience at all is worse than one
    // that ignored the tick boxes.
    return filtered.length ? filtered : list;
  };

  return {
    ...doc,
    experience: pick(doc.experience, selection.experience)!,
    projects: pick(doc.projects, selection.projects),
  };
}

/**
 * The one-page version of a built CV.
 *
 * The full document is the complete record and runs to two or three pages,
 * which is right for an application and wrong for a first contact: a recruiter
 * skimming a hundred of these reads the header, the summary, the skills line
 * and the top of the experience section, and everything after that is paper.
 *
 * So this keeps exactly what an ATS parse and a thirty-second read both need
 * and drops the rest. Three roles at three bullets each, because
 * `structureBand` in `./score` fails a role with fewer than three; the skills
 * groups untouched, because that is the line a keyword filter reads and
 * trimming it is the one cut that costs a match; and the first two `additional`
 * rows, which every builder writes as work authorisation and notice period,
 * the two facts a screener has to have before they can put a name forward.
 *
 * Certifications and education stay whole. Both are short, and both are what
 * the structure check looks for.
 */
export function essentials(doc: CvDocument): CvDocument {
  return {
    ...doc,
    filename: `${doc.filename}_Essentials`,
    experience: doc.experience.slice(0, 3).map((job) => ({ ...job, bullets: job.bullets.slice(0, 3) })),
    projects: [],
    languages: [],
    additional: doc.additional.slice(0, 2),
  };
}
