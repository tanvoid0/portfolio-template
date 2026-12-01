import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { fail, ok, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { timingSafeEqual } from '../../../lib/crypto';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import {
  COMMAND_ACTIONS,
  queueCommand,
  takeNextCommand,
  completeCommand,
  listCommands,
  clearFinishedCommands,
  type CommandAction,
} from '../../../models/commands';

export const prerender = false;

/**
 * The work queue the browser extension polls.
 *
 * The server has no way to reach into a browser, and the browser is the only
 * thing holding the user's logged-in sessions, so control is inverted: the
 * extension asks for work, does it locally, and posts the answer back.
 *
 * ## Two credentials, and the asymmetry between them is the design
 *
 * `GET` (take a command) and `POST` (report its result) are the extension's,
 * on `COMMAND_API_KEY`. A key sitting in an extension's storage should be able
 * to ASK what to do and SAY what happened — nothing more.
 *
 * `PUT` (queue a command) and `DELETE` (clear the queue) require a DASHBOARD
 * PASSWORD, and are deliberately absent from `ROUTE_SCOPES` in
 * `agent-tokens.ts`, so no agent token reaches them at any scope. That is the
 * same rule `backup`, `tokens` and `agents` live under, for the same reason:
 * whoever fills this queue can point an authenticated browser at a URL and read
 * back what it sees. That is a path from a limited credential to an unlimited
 * one, and it stays behind the password. The assistant fills the queue too, and
 * a paired browser's device secret signs in to the assistant.
 *
 * ## Why COMMAND_API_KEY is not INGEST_API_KEY
 *
 * They authorise different blast radii and must fail independently. The ingest
 * key writes captures and the inbox rows made from them. The command key reads
 * queued commands, including text to be typed, and writes the results the
 * assistant reads; a leak is worse. Sharing one key would mean the cheaper
 * credential silently carried the dearer capability.
 *
 * ## What this queue can express, and what still stops it
 *
 * `navigate`, `read`, `extract` and `wait` observe. `click` and `type` act, and
 * acting is not recoverable — clicking is how an application gets submitted, a
 * message sent, an offer accepted.
 *
 * This route validates the SHAPE of an acting command and nothing about its
 * wisdom, because it cannot know: it sees a selector, not a page. The decisions
 * that matter are made where the page is. The extension keeps a second host
 * allowlist covering acting verbs only, refuses to type into a password,
 * payment or one-time-code field at any host, and neither of those can be
 * reached from here — see `commands.js`. The dashboard asks the human first,
 * which is a courtesy to an honest operator rather than a defence.
 *
 * @see ../../../models/commands.ts — `ACTING_ACTIONS`, and the ordering argument
 */

interface QueueBody {
  action?: string;
  target?: string;
  text?: string;
  ms?: number;
}

interface ReportBody {
  id?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
}

/** Longest a `wait` may block the extension's loop. */
const MAX_WAIT_MS = 30_000;

/** Longest a CSS selector may be. Generous for a real one, short of an essay. */
const MAX_SELECTOR = 500;

/** Longest a single `type` may be. A covering letter fits; a payload does not. */
const MAX_TYPE = 4_000;

const MIN_KEY_LENGTH = 32;

/** Read per call, so the self-check can set and clear it mid-run. */
function commandKey(): string {
  return getSecret('COMMAND_API_KEY') || '';
}

/**
 * Checks the extension's bearer key.
 *
 * Returns a `Response` to send back, or null when the caller is genuine. Same
 * shape and same reasoning as the ingest route's guard, kept separate because
 * the key differs and conflating them is the exact mistake this route exists to
 * avoid.
 */
function guardExtension(request: Request): Response | null {
  const expected = commandKey();
  if (!expected) return fail(503, 'COMMAND_API_KEY is not configured.');
  if (expected.length < MIN_KEY_LENGTH) {
    return fail(503, `COMMAND_API_KEY is too short; use at least ${MIN_KEY_LENGTH} characters.`);
  }

  const supplied = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!supplied || !timingSafeEqual(supplied, expected)) return fail(401, 'Not authorised.');
  return null;
}

/** Validates a queued command. Exported for the self-check. */
export function validateCommand(
  body: QueueBody | null,
): { action: CommandAction; target: string; text: string; ms: number } | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'Expected a JSON object.' };

  /* Matched case-insensitively but stored in the canonical spelling the
     extension dispatches on. It used to be `.toLowerCase()` compared against the
     list as written, which meant `waitFor` -- the one camelCase verb -- lowered
     to `waitfor`, matched nothing, and was rejected by an error message that
     listed `waitFor` among the things it would accept. The verb was implemented
     at both ends and unreachable from the queue for as long as it had existed. */
  const asked = typeof body.action === 'string' ? body.action.trim() : '';
  const action = (COMMAND_ACTIONS as readonly string[]).find(
    (verb) => verb.toLowerCase() === asked.toLowerCase(),
  );
  if (!action) {
    return { error: `action must be one of: ${COMMAND_ACTIONS.join(', ')}.` };
  }

  let target = typeof body.target === 'string' ? body.target.trim() : '';
  const text = typeof body.text === 'string' ? body.text : '';

  if (action === 'navigate') {
    if (!target) return { error: 'navigate needs a target URL.' };
    if (target.length > 2048) return { error: 'target is too long.' };
    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      return { error: 'target is not a valid URL.' };
    }
    /* http(s) only. A queued `javascript:` or `data:` URL would be script
       execution in whatever page the browser has open, which is a different
       and much larger capability than fetching a page. */
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { error: 'target must be an http or https URL.' };
    }
    target = parsed.href;
  }

  /* These address one element; without a target they address the whole page,
     which for a click means "whatever happens to be first" — never what was
     meant. `extract` and `scroll` may omit it and take the main content or the
     window. A target is either a CSS selector or a `@r4821-7` ref handed out by the
     last read; the browser tells them apart, because the browser is the only
     thing holding the page the ref points into. */
  if (['click', 'type', 'select', 'press', 'extract', 'scroll', 'waitFor'].includes(action)) {
    const optional = action === 'extract' || action === 'scroll';
    if (!target && !optional) return { error: `${action} needs a CSS selector or a ref as its target.` };
    if (target.length > MAX_SELECTOR) return { error: 'target selector is too long.' };
  }

  if (action === 'type' && !text) return { error: 'type needs the text to enter.' };
  if (action === 'select' && !text) return { error: 'select needs the option to choose.' };
  if (text.length > MAX_TYPE) return { error: `text is longer than ${MAX_TYPE} characters.` };

  /* `press` carries a key name, not free text. Anything outside this list is a
     model reaching for a shortcut, and a synthetic Ctrl+something in somebody's
     logged-in tab is not a capability this queue is offering. */
  if (action === 'press' && !['Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp'].includes(text || 'Enter')) {
    return { error: 'press supports Enter, Tab, Escape, ArrowDown and ArrowUp.' };
  }

  /* `wait` sleeps, `waitFor` watches, `scroll` moves — all three are one number
     and all three are clamped, so a queued command cannot pin the browser's loop
     open for longer than the turn that queued it. */
  const numeric = action === 'wait' || action === 'waitFor' || action === 'scroll';
  const ms = numeric ? Math.min(Math.max(Number(body.ms) || 0, 0), MAX_WAIT_MS) : 0;
  if (action === 'wait' && ms === 0) return { error: `wait needs ms between 1 and ${MAX_WAIT_MS}.` };

  const carries = action === 'type' || action === 'select' || action === 'press';
  return {
    action: action as CommandAction,
    target,
    text: carries ? text || (action === 'press' ? 'Enter' : '') : '',
    ms,
  };
}

/** Longest this route will hold a request open waiting for work to appear. */
const MAX_HOLD_MS = 25_000;

/** How often it looks while holding. Well under the latency it is removing. */
const LOOK_EVERY_MS = 250;

/**
 * The extension asks for the next job.
 *
 * `?wait=20` holds the request open for up to that many seconds rather than
 * answering "nothing" straight away, and that is what makes the assistant in the
 * side panel feel like it is in the same browser as the page.
 *
 * The arithmetic it replaces: the extension polled on a thirty-second alarm,
 * bursting to one request every 1.5 seconds once it found work. So the FIRST
 * command of a turn waited up to a second and a half after a burst had already
 * been kicked off, and up to thirty if it had not — against a model round trip
 * of two. Held here instead, the browser is handed the command within a quarter
 * of a second of it being queued, and the whole burst machinery becomes a
 * fallback for the case where a held request was dropped by something in the
 * middle.
 *
 * It also costs LESS: one held request per twenty seconds against thirteen
 * polls, which is why the rate limit is charged once, at the top, rather than
 * per look.
 */
export const GET: APIRoute = async ({ request, url }) => {
  const refused = guardExtension(request);
  if (refused) return refused;

  const limit = await rateLimit('commands', clientId(request), LIMITS.commands);
  if (!limit.allowed) return fail(429, `Polling too fast. Try again in ${limit.retryAfter} seconds.`);

  const asked = Number(url.searchParams.get('wait')) * 1_000;
  const hold = Number.isFinite(asked) ? Math.min(Math.max(asked, 0), MAX_HOLD_MS) : 0;
  const deadline = Date.now() + hold;

  try {
    for (;;) {
      const command = await takeNextCommand();

      /* `null` rather than a 404: an empty queue is the normal state, and a
         polling loop should not have to treat "nothing to do" as an error. */
      if (command) return ok({ command });
      if (Date.now() >= deadline) return ok({ command: null });

      /* The client hung up — a closed panel, a browser quitting, a proxy giving
         up on a slow response. Stop holding a database connection open for
         somebody who is no longer listening. */
      if (request.signal.aborted) return ok({ command: null });

      await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
    }
  } catch (error) {
    return fail(502, `Could not read the queue. ${(error as Error).message}`);
  }
};

/** The extension reports how a job went. */
export const POST: APIRoute = async ({ request }) => {
  const refused = guardExtension(request);
  if (refused) return refused;

  /* Roomy because of one verb: `shot` reports a screenshot as a base64 data URL,
     and the extension already shrinks and re-encodes until it is under 180KB.
     Everything else here is a sentence. */
  const body = await readJsonBody<ReportBody>(request, 512 * 1024);
  if (!body) return fail(400, 'Body must be JSON and under 512KB.');
  if (typeof body.id !== 'string' || !body.id) return fail(400, 'Which command? Pass id.');

  const result =
    body.result && typeof body.result === 'object' && !Array.isArray(body.result)
      ? (body.result as Record<string, unknown>)
      : null;

  try {
    const updated = await completeCommand(body.id, {
      ok: body.ok === true,
      result,
      error: typeof body.error === 'string' ? body.error : '',
    });
    // A command that was never taken, already finished, or does not exist. Not
    // an error worth retrying, so say so plainly rather than 500ing.
    return updated ? ok({ recorded: body.id }) : fail(404, 'No command awaiting a result under that id.');
  } catch (error) {
    return fail(502, `Could not record the result. ${(error as Error).message}`);
  }
};

/**
 * Queues a command, or lists the queue with `?list=1`.
 *
 * Password only — see the note at the top of this file.
 */
export const PUT: APIRoute = async ({ request, url }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  try {
    if (url.searchParams.get('list') === '1') {
      return ok({ commands: await listCommands(50) });
    }

    const body = await readJsonBody<QueueBody>(request, 16 * 1024);
    const checked = validateCommand(body);
    if ('error' in checked) return fail(400, checked.error);

    return ok({ command: await queueCommand(checked) });
  } catch (error) {
    return fail(502, `Could not queue the command. ${(error as Error).message}`);
  }
};

/** Clears finished commands. Password only. */
export const DELETE: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  try {
    return ok({ cleared: await clearFinishedCommands() });
  } catch (error) {
    return fail(502, `Could not clear the queue. ${(error as Error).message}`);
  }
};
