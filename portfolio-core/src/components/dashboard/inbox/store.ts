/**
 * The jobs inbox's state, as signals.
 *
 * This was the inbox half of `scripts/dashboard/jobs.ts`: a list that was
 * rebuilt by hand on every keystroke, with one text paragraph reporting how far
 * "Assess this page" had got. It is now a Preact island (`InboxApp.tsx`) whose
 * components read the signals here, so every row carries its own assess state
 * and the page-level line only has to say how the run ended.
 *
 * The whole inbox is held in `inbox` so that filtering and paging cost nothing.
 * The list is a few hundred rows at its cap and it is already in memory once it
 * has been fetched, so narrowing it is an array operation rather than a request.
 * Paging server-side would mean the filter had to go there too, and then the
 * word somebody is typing would be a round trip per keystroke.
 */

import { signal, computed, type Signal } from '@preact/signals';
import type { Application } from '@lib/documents';
import { blockers, byReachability, type Fit, type JobDetail } from '@lib/jobs';
import { api, ask, toast } from '@core/scripts/shell';
import { fetchApplications } from '../applications';

/** Enough that a screen is worth scrolling, few enough that it is not the whole list again. */
export const PER_PAGE = 20;

/* -------------------------------------------------------------------------- */
/* signals                                                                     */
/* -------------------------------------------------------------------------- */

export const inbox = signal<JobDetail[]>([]);

/** False until the first read lands, so an empty inbox and a loading one do not read the same. */
export const loaded = signal(false);

/**
 * Which adverts have already been taken up, by advert id.
 *
 * Fetched beside the inbox rather than joined server-side: it is one more read
 * of a list that is already capped at a couple of hundred rows, and the
 * alternative is teaching the jobs route about applications so that a badge can
 * be drawn. An application typed in by hand carries no `jobId` and is simply
 * not in here, which is correct: nothing on the inbox produced it.
 */
export const taken = signal(new Map<string, Application>());

/** Which rows the state filter admits. `open` is the default because it is the question. */
export const filter = signal('open');
/** Ordering, not filtering. `imported` is the default: the score only ever orders what is reachable. */
export const sort = signal('imported');
export const search = signal('');
export const page = signal(0);

/** Narrowing goes back to the first page. Staying on page four of a list that now has two shows an empty screen. */
export function narrowTo(control: Signal<string>, value: string): void {
  control.value = value;
  page.value = 0;
}

/* -------------------------------------------------------------------------- */
/* what is on screen                                                           */
/* -------------------------------------------------------------------------- */

function admits(job: JobDetail, state: string): boolean {
  const stopped = blockers(job.fit).length > 0;

  if (state === 'blocked') return stopped;
  if (state === 'open') return !stopped;
  if (state === 'assessed') return Boolean(job.fit?.reasoned);
  if (state === 'unassessed') return !job.fit?.reasoned;
  /* The two that answer "what is left to do", which is the question this screen
     is actually open for. */
  if (state === 'taken') return taken.value.has(job.id);
  if (state === 'untaken') return !taken.value.has(job.id);
  return true;
}

/**
 * Best fit first, within reach.
 *
 * Opt-in and never the default, because sorting an inbox by score is the exact
 * failure the constraints exist to fix: a high score can belong to a role the
 * applicant cannot accept. `byReachability`
 * still runs after this and still sinks those, and it is a stable sort, so what
 * this reorders is the order *within* each of its two groups and nothing else.
 *
 * An unread advert sorts last rather than at zero. It has not been judged badly;
 * it has not been judged.
 */
const byScore = (jobs: JobDetail[]): JobDetail[] => {
  /* Returning 0 on a tie rather than a sign is what keeps two adverts on the
     same score in the order they were imported: `Array.prototype.sort` is
     stable, and a comparator that never says "equal" throws that away. */
  const of = (job: JobDetail): number => (job.fit?.reasoned ? job.fit.score : -1);
  return [...jobs].sort((a, b) => of(b) - of(a));
};

/** The typed words, all of them, against the fields a person searches by. */
function matches(job: JobDetail, needle: string): boolean {
  if (!needle) return true;
  const hay = `${job.title} ${job.company} ${job.location} ${job.contract}`.toLowerCase();
  return needle.split(/\s+/).every((word) => hay.includes(word));
}

/**
 * The inbox as the filters leave it.
 *
 * Reachability does the ordering, last and always. Whatever the sort control
 * says, a job that cannot be taken sinks: the sort decides the order inside each
 * group and never which group a row is in, so a blank search shows exactly what
 * it showed before the filters existed.
 */
const shown = computed(() => {
  const needle = search.value.trim().toLowerCase();
  const kept = inbox.value.filter((job) => admits(job, filter.value) && matches(job, needle));
  /* Closed adverts sink below everything else; the sort is stable, so order within each group is kept. */
  return byReachability(sort.value === 'score' ? byScore(kept) : kept).sort((a, b) => Number(!!a.closedAt) - Number(!!b.closedAt));
});

export const pages = computed(() => Math.max(1, Math.ceil(shown.value.length / PER_PAGE)));

/** The page being shown, clamped: a poll that shrinks the list must not leave this past the end. */
export const at = computed(() => Math.min(page.value, pages.value - 1));

export const onScreen = computed(() => shown.value.slice(at.value * PER_PAGE, (at.value + 1) * PER_PAGE));

export const total = computed(() => shown.value.length);

export const status = computed(() => {
  if (!loaded.value) return 'Loading…';
  if (!inbox.value.length) {
    return 'Nothing imported yet. Import a board with the panel beside this, or capture an advert with the extension.';
  }

  const parked = inbox.value.filter((job) => blockers(job.fit).length).length;
  const narrowed = shown.value.length !== inbox.value.length;

  /* The filtered count first, because that is what is on the screen, and the
     whole count after it, because a filter that hides sixty adverts without
     saying so is how somebody concludes the inbox is empty. */
  return `${narrowed ? `${shown.value.length} of ${inbox.value.length}` : `${inbox.value.length}`} imported. Open one to read it in full.${
    parked && !narrowed
      ? ` ${parked} you could not take as ${parked === 1 ? 'it stands' : 'they stand'}, at the bottom.`
      : ''
  }`;
});

/* -------------------------------------------------------------------------- */
/* loading                                                                     */
/* -------------------------------------------------------------------------- */

export async function load(): Promise<void> {
  const [jobs, apps] = await Promise.all([
    api('/api/admin/jobs'),
    /* Not fatal. The inbox is the point of this screen and a badge is not: if
       applications cannot be read, the rows still render without one. */
    fetchApplications().catch((): Application[] => []),
  ]);

  inbox.value = jobs.jobs ?? [];
  taken.value = new Map(apps.filter((app) => app.jobId).map((app) => [app.jobId!, app]));
  loaded.value = true;
}

/** Asks each advert whether it is still open, then re-reads. */
export async function recheckOpen(): Promise<void> {
  const r = await api('/api/admin/recheck', { method: 'POST' });
  toast(`Checked ${r.checked}, ${r.closed} closed${r.remaining ? `, ${r.remaining} still to check. Run it again.` : '.'}`);
  await load();
}

export interface ImportForm {
  provider: string;
  board: string;
  match: string;
  limit: string;
  anywhere: boolean;
}

/**
 * An employer's board, into the inbox.
 *
 * What comes back is reported in full, `elsewhere` included. Importing 6 of 219
 * and saying only "6 imported" reads as an employer barely hiring, when what
 * actually happened is that the rest are somewhere the record cannot reach.
 */
export async function importBoard(form: ImportForm): Promise<string> {
  const board = form.board.trim();
  if (!board) throw new Error('A board token is needed. It is the employer name in the board address.');

  const match = form.match.trim();
  const limit = Number(form.limit) || 10;
  const { anywhere } = form;

  const payload = await api('/api/admin/jobs', {
    method: 'PUT',
    body: JSON.stringify({ board, provider: form.provider, match, limit, anywhere }),
  });

  await load();

  const elsewhere = Number(payload.elsewhere) || 0;
  const places: string[] = payload.places ?? [];
  toast(`${payload.imported} imported from ${payload.board}.`);

  return [
    `${payload.imported} taken from ${payload.board}${match ? ` matching "${match}"` : ''}.`,
    elsewhere && !anywhere
      ? `${elsewhere} more ${elsewhere === 1 ? 'is' : 'are'} open where your record does not reach${
          places.length ? ` from ${places[0]}` : ''
        }.`
      : '',
    `The inbox holds ${payload.total}.`,
  ]
    .filter(Boolean)
    .join(' ');
}

export async function clearInbox(): Promise<void> {
  if (!(await ask('Delete every imported advert? Saved applications are not touched.', 'Clear'))) return;
  await api('/api/admin/jobs', { method: 'DELETE', body: JSON.stringify({ all: true }) });
  await load();
  toast('Imported adverts cleared.');
}

/* -------------------------------------------------------------------------- */
/* assessing                                                                   */
/* -------------------------------------------------------------------------- */

export type AssessState = 'queued' | 'running' | 'done' | 'failed';

export interface RowAssess {
  state: AssessState;
  /** What came back, held until the next read of the list has it filed on the row itself. */
  fit?: Fit;
  error?: string;
}

/** Per row, by advert id. A row with no entry has not been asked about. */
export const assess = signal<Record<string, RowAssess>>({});

/** True from the first model call of a run to the refresh after the last. Everything that would start another waits. */
export const working = signal(false);

/** How a run ended, for the page-level line. Progress is on the rows. */
export const assessNote = signal('');

/** How many rows are still waiting their turn, which is what Cancel can still stop. */
export const waiting = computed(() => Object.values(assess.value).filter((row) => row.state === 'queued').length);

const mark = (id: string, row: RowAssess): void => {
  assess.value = { ...assess.value, [id]: row };
};

const dropQueued = (): void => {
  assess.value = Object.fromEntries(Object.entries(assess.value).filter(([, row]) => row.state !== 'queued'));
};

/**
 * A row's verdict: the one filed on it, or the one that has just come back.
 *
 * The list is not refreshed between rows, or a row assessed under the
 * "not assessed yet" filter would leave the page under the reader's cursor with
 * nineteen still to go. What came back is held on the row's assess entry
 * instead, so its score shows the moment it lands, and the list re-reads once
 * when the run is over.
 */
export const fitOf = (job: JobDetail): Fit | undefined =>
  job.fit?.reasoned ? job.fit : (assess.value[job.id]?.fit ?? job.fit);

/** A taken-up advert is not offered for assessing: it has an application already, so a model call would re-open a decision that was made. */
export const canAssess = (job: JobDetail): boolean => !job.fit?.reasoned && !taken.value.has(job.id);

let cancelRequested = false;

/** Stops what has not started. The row being read finishes: a model call in flight cannot be taken back. */
export function cancel(): void {
  cancelRequested = true;
  dropQueued();
}

/**
 * The given rows, read against the record, one after another.
 *
 * The same route the advert screen's own Assess button calls, once per row, so
 * one model call per row and nothing in a batch. Serial, and stopping at the
 * first failure rather than pressing on: firing twenty at once at a local model
 * queues them behind each other anyway, and against a hosted one it is how a
 * rate limit is met, after which the other nineteen would fail the same way.
 * What has been decided so far is already filed on its own row, so a run that
 * stops half way has not lost the half it finished, and Retry on the failed row
 * picks it up again.
 *
 * The route answers 200 with a keyword read when no model is configured. That
 * is not an assessment and it is not filed, so it is a failed row here rather
 * than a done one that goes on saying "not read".
 */
export async function readRows(jobs: JobDetail[]): Promise<{ done: number; error: string; cancelled: boolean }> {
  working.value = true;
  let done = 0;
  let error = '';
  let cancelled = false;

  try {
    for (const job of jobs) {
      if (cancelRequested) {
        cancelled = true;
        break;
      }

      mark(job.id, { state: 'running' });
      try {
        const payload = await api('/api/admin/jobs', {
          method: 'POST',
          /* The id is what lets the verdict be kept: the route stores it on this
             row and hands it straight back next time rather than paying for it
             again. */
          body: JSON.stringify({ id: job.id, jobAd: job.description, company: job.company, role: job.title }),
        });
        const fit = payload.fit as Fit;
        if (!fit.reasoned) throw new Error(fit.reason || 'The model did not answer, so nothing was filed.');

        mark(job.id, { state: 'done', fit });
        done += 1;
      } catch (caught) {
        error = (caught as Error).message;
        mark(job.id, { state: 'failed', error });
        break;
      }
    }
  } finally {
    cancelRequested = false;
    dropQueued();
    /* A refresh that fails must not hide how the run went. The next poll tries again. */
    await load().catch(() => undefined);
    working.value = false;
  }

  return { done, error, cancelled };
}

/**
 * The `a` shortcut: assess the advert the reader has focused.
 *
 * The same call as the row's own button, so no confirm. A failed row is tried
 * again; a row already read, queued or taken up is left alone.
 */
export function assessFocused(id: string | undefined): void {
  const job = onScreen.value.find((one) => one.id === id);
  if (!job || working.value) return;

  const state = assess.value[job.id]?.state;
  if (state === 'failed' || (!state && canAssess(job))) void readRows([job]);
}

/**
 * Every unassessed advert on the page, queued and then read in order.
 *
 * Bounded by what is on screen rather than by a number written down here. The
 * filters and the pager already decide how much that is, and a person who has
 * narrowed the list to eight rows has already said what they want assessed,
 * which is a better answer than any batch size this could have chosen.
 */
export async function assessPage(): Promise<void> {
  const todo = onScreen.value.filter(canAssess);

  if (!todo.length) {
    assessNote.value = 'Every advert on this page has been read already. Open one to see what it decided.';
    return;
  }

  if (!(await ask(`Read ${todo.length} ${todo.length === 1 ? 'advert' : 'adverts'} against your record? Each one is a model call.`, 'Assess'))) {
    return;
  }

  assessNote.value = '';
  assess.value = Object.fromEntries(todo.map((job) => [job.id, { state: 'queued' }]));

  const { done, error, cancelled } = await readRows(todo);

  assessNote.value = error
    ? `Stopped after ${done} of ${todo.length}. ${error}`
    : cancelled
      ? `Cancelled after ${done} of ${todo.length}.`
      : `Read ${done} of ${todo.length}. What each one decided is on its row.`;
  if (done) toast(`${done} assessed.`);
}
