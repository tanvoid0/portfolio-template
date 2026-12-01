/**
 * What the screens that touch an application have in common.
 *
 * The board, the document screen, the jobs inbox and the advert page each kept
 * their own copy of how to read the list, how to put a row back through the
 * send gate and how to delete one. The how lives here once. What a screen does
 * with the answer, moving a card, redirecting or drawing a badge, stays its own
 * and arrives as a callback.
 */

import type { Application } from '@lib/documents';
import type { FitLevel } from '@lib/jobs';
import { fit as fitPalette } from '@profile/theme';
import { api, ask } from '@core/scripts/shell';

/* From the profile rather than from `--color-signal`/`amber`/`caution`: those
   three names carry different meanings in different looks: `amber` is the
   accent whatever its colour. A traffic light that inverts by look is not a
   traffic light. See `theme.fit`. */
export const FIT_COLOUR: Record<FitLevel, string> = {
  green: fitPalette.good,
  amber: fitPalette.warn,
  red: fitPalette.bad,
};

/** Every saved application, newest first. */
export const fetchApplications = async (): Promise<Application[]> =>
  (await api('/api/admin/applications')).applications ?? [];

/** One write. `force` is the send gate's override, which only a password session is allowed to use. */
export const putApplication = (application: Application, force: boolean): Promise<{ application: Application }> =>
  api('/api/admin/applications', { method: 'PUT', body: JSON.stringify({ application, force }) });

export interface GateOptions {
  /** The route said no. Runs before the question, so a screen can put back what it moved. */
  refused?: () => void;
  /** The person said send anyway. Runs before the second write, so a screen can move it again. */
  forced?: () => void;
  /** The question, in the dashboard's own dialog. Swapped out only by the check. */
  confirm?: typeof ask;
}

/**
 * A write that may cross the send gate.
 *
 * The route refuses a move into `applied` with a 409 and the reasons when a
 * document has a blocking finding or has changed since it was read back. Every
 * screen puts that to the person in the same words: fix it, or say the finding
 * is wrong and send anyway. The override is logged and only a password session
 * can make it.
 *
 * `put` is the screen's own write, called with `force` false first and true
 * only after a yes. Resolves with the route's answer, or `null` when the person
 * declined. Any other failure is thrown as it came.
 */
export async function putThroughGate(
  put: (force: boolean) => Promise<{ application: Application }>,
  { refused, forced, confirm = ask }: GateOptions = {},
): Promise<{ application: Application } | null> {
  try {
    return await put(false);
  } catch (error) {
    const stop = error as { status?: number; payload?: { reasons?: string[] } };
    if (stop.status !== 409 || !stop.payload?.reasons) throw error;

    refused?.();
    const reasons = stop.payload.reasons.map((r) => `• ${r}`).join('\n');
    if (!(await confirm(`Not ready to send:\n${reasons}\n\nMark it applied anyway?`, 'Send anyway'))) return null;

    forced?.();
    return put(true);
  }
}

/** Asks, then deletes. `false` means the person said no and nothing was touched; each screen does its own tidying after a `true`. */
export async function confirmDelete(id: string, confirm = ask): Promise<boolean> {
  if (!(await confirm('Delete this application, including its CV and cover letter?', 'Delete'))) return false;
  await api('/api/admin/applications', { method: 'DELETE', body: JSON.stringify({ id }) });
  return true;
}
