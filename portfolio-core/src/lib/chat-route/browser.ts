import { abandonCommand, awaitCommand, queueCommand, type CommandAction } from '../../models/commands';
import { coerceSteps, type BrowserStep, type Part, type Proposal } from '../chat';

/* -------------------------------------------------------------------------- */
/* the browser                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Queues one command for the extension and waits for it to come back.
 *
 * The wait is what makes this usable from a chat box: the extension bursts at a
 * few polls a second while there is work, so a step normally lands in well
 * under a second. When it does not, the shape of the answer says so rather than
 * failing — a browser that is closed, asleep or not switched on is the ordinary
 * case, not an error, and the model needs to be able to tell the owner which.
 */
async function runCommand(
  action: CommandAction,
  target: string,
  text = '',
  waitMs = 22_000,
): Promise<Record<string, unknown>> {
  const queued = await queueCommand({ action, target, text });
  const finished = await awaitCommand(queued.id, Math.max(waitMs, 1_000));

  if (!finished || finished.status === 'pending') {
    /* Cancelled rather than left sitting. A pending row is not inert: the next
       burst takes it, and by then the wait has been reported as "not picked
       up", the model has moved on and the work tab is on some other page. The
       cancel is conditional on it still being pending, so a browser that took
       it in the last instant keeps it. */
    await abandonCommand(
      queued.id,
      'The dashboard gave up waiting for this and cancelled it. Nothing ran.',
    ).catch(() => false);

    return {
      queued: true,
      note: 'The browser has not picked this up, so the command was cancelled rather than left to run later. Check that Page Relay is installed, that remote control is switched on in its popup, and that the host is on its allowlist.',
    };
  }
  if (finished.status === 'taken') {
    return { queued: true, note: 'The browser is still working on this. Ask again in a moment.' };
  }
  if (finished.status === 'failed') throw new Error(finished.error || 'The browser refused that.');

  return finished.result ?? {};
}

/** The most base64 a reported screenshot may be, matching the extension's cap. */
const MAX_SHOT = 200_000;

/**
 * A screenshot reported by the browser, as an image part, or null.
 *
 * Everything here is defensive, and deliberately: the string arrives from the
 * extension over the queue, and this is the one place a browser-supplied value
 * turns into something a model is asked to look at. Only jpeg and png, only a
 * plausible base64 body, only up to a size the extension already shrinks below.
 * Anything else is not repaired, it is refused — the tool answer still says a
 * picture was taken, and the model carries on without seeing one.
 */
function picture(result: unknown): Part | null {
  const raw = (result as Record<string, unknown> | null)?.image;
  if (typeof raw !== 'string' || raw.length > MAX_SHOT) return null;

  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!match) return null;

  return { inlineData: { mimeType: `image/${match[1]}`, data: match[2] } };
}

/**
 * `url` is whatever the relay last reported in THIS turn, so the approval card
 * names a page rather than a bare list of selectors. Threaded in rather than
 * fetched: the loop already knows it, and asking the browser again would be a
 * second round trip to learn something we were just told.
 */
function browserProposal(args: Record<string, any>, url: string): Proposal {
  const steps = coerceSteps(args?.steps);
  if ('error' in steps) throw new Error((steps as { error: string }).error);

  return {
    kind: 'browser',
    reason: String(args?.reason ?? '').slice(0, 400),
    url,
    steps: steps as BrowserStep[],
  };
}

/**
 * Runs a sequence the human has already approved, one step at a time, stopping
 * at the first failure.
 *
 * Sequential and fail-fast because the steps are a plan: step three types into
 * a form that step two opened, and running it against a page that never opened
 * is how a covering letter ends up in a search box. What already happened is
 * still reported, so a half-finished sequence can be picked up rather than
 * guessed at.
 */
async function runApprovedSteps(steps: BrowserStep[], deadline: number): Promise<Record<string, unknown>[]> {
  const done: Record<string, unknown>[] = [];

  for (const step of steps) {
    /* Twelve steps waiting twenty seconds each is four minutes, and this runs
       inside a serverless function that will be killed long before that. A
       timeout there tells the user nothing at all about what already happened
       in their browser, so the budget is spent deliberately and what is left
       unrun is reported. */
    const left = deadline - Date.now();
    if (left < 2_000) {
      done.push({ ...step, ok: false, error: 'Ran out of time before this step. Ask me to carry on.' });
      break;
    }

    try {
      const result = await runCommand(step.action, step.selector, step.text, Math.min(22_000, left));
      done.push({ ...step, ok: true, result });
      if (result.queued) break; // queued and not finished; the rest would pile up behind it
    } catch (error) {
      done.push({ ...step, ok: false, error: (error as Error).message });
      break;
    }
  }
  return done;
}

export { runCommand, picture, browserProposal, runApprovedSteps };
