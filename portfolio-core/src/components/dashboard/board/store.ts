/**
 * The applications board's state, as signals.
 *
 * The screen used to be `scripts/dashboard/applications.ts`: a filtered list of
 * rows, with status something you read and changed on the document screen. It
 * is now a kanban, one column per status, and moving a card is how a status
 * changes. Every column derives from the one `applications` signal, so a drop,
 * a poll and a delete all draw through the same place.
 *
 * Moving a card into `applied` goes through the send gate. The route refuses
 * with a 409 and the reasons when a document has a blocking finding or has
 * changed since it was read back; `moveApplication` puts that to the person in
 * the document screen's own words and only keeps the card there if the route
 * said yes.
 */

import { signal, computed } from '@preact/signals';
import { APPLICATION_STATUSES, type Application, type ApplicationStatus } from '@lib/documents';
import { toast } from '@core/scripts/shell';
import { confirmDelete, fetchApplications, putApplication, putThroughGate } from '../applications';

/** The statuses that are still going somewhere: the only ones a follow-up date means anything on. */
const LIVE = new Set<string>(['draft', 'hold', 'applied', 'interview', 'offer']);

/** Where a follow-up stands: `due` once its date has arrived, `later` before, null with no date or nothing left to chase. */
export function followUp(app: Application): 'due' | 'later' | null {
  if (!app.followUpAt || !LIVE.has(app.status ?? 'draft')) return null;
  return app.followUpAt <= new Date().toISOString().slice(0, 10) ? 'due' : 'later';
}

/* -------------------------------------------------------------------------- */
/* signals                                                                     */
/* -------------------------------------------------------------------------- */

/** Every saved application, newest first. */
export const applications = signal<Application[]>([]);

/** False until the first load answers, so an empty board is not mistaken for a loading one. */
export const loaded = signal(false);

export type Sort = 'saved' | 'score' | 'due';
export const search = signal('');
export const onlyDue = signal(false);
export const sort = signal<Sort>('saved');

/** The typed words, all of them, against the fields somebody searches by. */
function matches(app: Application, needle: string): boolean {
  if (!needle) return true;
  const hay = `${app.role} ${app.company} ${app.source ?? ''} ${app.notes ?? ''}`.toLowerCase();
  return needle.split(/\s+/).every((word) => hay.includes(word));
}

/**
 * The applications as the controls leave them.
 *
 * Sorted by whatever the picker says and never implicitly: the default is the
 * order the store keeps them in, which is newest first.
 */
export const visible = computed(() => {
  const needle = search.value.trim().toLowerCase();
  const shown = applications.value.filter((a) => (!onlyDue.value || followUp(a) === 'due') && matches(a, needle));

  if (sort.value === 'score') {
    const of = (a: Application): number => (a.fit?.reasoned ? a.fit.score : -1);
    shown.sort((a, b) => of(b) - of(a));
  } else if (sort.value === 'due') {
    // No date sorts last rather than first: nothing to chase is not the most urgent thing.
    const of = (a: Application): string => a.followUpAt || '9999-12-31';
    shown.sort((a, b) => of(a).localeCompare(of(b)));
  }
  return shown;
});

/** The visible applications under the status they hold. A status the board does not know lands in `draft` rather than vanishing. */
export const columns = computed(() => {
  const by = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, [] as Application[]])) as Record<
    ApplicationStatus,
    Application[]
  >;
  for (const app of visible.value) (by[app.status ?? 'draft'] ?? by.draft).push(app);
  return by;
});

/* -------------------------------------------------------------------------- */
/* loading                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * `holds` is a drag or a save in flight, and `version` ticks on every local
 * change. A load that began before either and finished after it would put the
 * old state back over a card the person has just moved, so it is dropped.
 */
let holds = 0;
let version = 0;
export const hold = (by: 1 | -1): void => {
  holds += by;
  version++;
};

export async function loadApplications(): Promise<void> {
  const seen = version;
  const list = await fetchApplications();
  if (holds || seen !== version) return;
  applications.value = list;
  loaded.value = true;
}

/* -------------------------------------------------------------------------- */
/* moving a card                                                               */
/* -------------------------------------------------------------------------- */

/** Swaps one application in the list for another, by id. */
function replace(id: string, next: Application): void {
  version++;
  applications.value = applications.value.map((a) => (a.id === id ? next : a));
}

/**
 * Sets an application's status to the column it was dropped on.
 *
 * The card moves first and the route answers after. A refusal or a failure
 * puts it back, so a card is never left in `applied` unless the PUT succeeded.
 *
 * ponytail: sends the application as last polled, so a save from another tab in
 * the last 30 seconds is overwritten by this one. A status-only route fixes it.
 */
export async function moveApplication(id: string, to: ApplicationStatus): Promise<void> {
  const before = applications.value.find((a) => a.id === id);
  if (!before || (before.status ?? 'draft') === to) return;
  const moved: Application = { ...before, status: to };

  hold(1);
  replace(id, moved);
  try {
    /* The send gate, in the document screen's words. The card is back where it
       was while the question is open, and moves again only on a yes. */
    const payload = await putThroughGate((force) => putApplication(moved, force), {
      refused: () => replace(id, before),
      forced: () => replace(id, moved),
    });
    if (payload) replace(id, payload.application);
  } catch (error) {
    replace(id, before);
    toast((error as Error).message, 'error');
  } finally {
    hold(-1);
  }
}

export async function removeApplication(id: string): Promise<void> {
  if (!(await confirmDelete(id))) return;
  version++;
  applications.value = applications.value.filter((a) => a.id !== id);
  toast('Application deleted.');
}
