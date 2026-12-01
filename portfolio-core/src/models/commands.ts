/**
 * A queue of instructions for a browser extension to carry out.
 *
 * The server cannot reach into a browser, and the browser is the only thing
 * holding the user's logged-in sessions. So control is INVERTED: the extension
 * polls for work, does it locally, and posts the result back. Nothing here ever
 * connects outward to the browser, which is also why no inbound port, tunnel or
 * webhook is involved.
 *
 * ## What a command may be
 *
 * Two classes of verb, and the difference between them is the security model.
 *
 * **Reading** — `navigate`, `read`, `extract`, `wait`. Recoverable: they put a
 * page in front of a browser already entitled to see it.
 *
 * **Acting** — `click`, `type`. Not recoverable. Clicking is how a message gets
 * sent, an application submitted, an offer accepted, an account deleted. These
 * exist because the dashboard assistant was asked to drive forms, and they are
 * fenced by three things this queue cannot reach around:
 *
 *   1. The extension holds a SECOND host allowlist, separate from the one
 *      governing reads, and refuses to act on a host that is not on it. The
 *      server can neither read it nor widen it. @see `commands.js`.
 *   2. The extension refuses to type into a password, payment or one-time-code
 *      field at all, whatever this queue says. @see `REFUSED_FIELDS`.
 *   3. The dashboard puts every acting command in front of the human as a
 *      diff and queues nothing until they approve it. @see `../lib/chat.ts`.
 *
 * None of the three is sufficient alone, and the ORDER matters: (1) is the one
 * still standing if `COMMAND_API_KEY` leaks, because it lives in the browser
 * rather than on the server. (3) is a convenience for an honest operator and no
 * defence at all against a stolen key, which is why it is listed last.
 *
 * @see ./imports.ts — where the `read` results land, as ordinary captures
 */

import { Schema } from 'mongoose';
import { mongo } from '../lib/mongo';

/**
 * The verbs an extension will execute. Anything else is refused at the API.
 *
 * `scroll`, `waitFor`, `back` and `shot` observe. `select` and `press` act — and
 * `press` in particular, because Enter in a search box is a submission and a
 * great many forms have no visible button to click instead. A sequence that
 * could fill a form in but never send it is the worst of both halves.
 */
export const COMMAND_ACTIONS = [
  'navigate',
  'read',
  'extract',
  'wait',
  'waitFor',
  'scroll',
  'back',
  'shot',
  'click',
  'type',
  'select',
  'press',
] as const;
export type CommandAction = (typeof COMMAND_ACTIONS)[number];

/**
 * The verbs that change the page rather than observe it.
 *
 * One list, exported, so the API, the dashboard and the self-check all decide
 * "is this an action?" the same way. A verb added to `COMMAND_ACTIONS` and
 * forgotten here would skip the approval step, which is exactly the class of
 * mistake a shared constant exists to prevent.
 */
export const ACTING_ACTIONS = ['click', 'type', 'select', 'press'] as const;

export const isActing = (action: string): boolean =>
  (ACTING_ACTIONS as readonly string[]).includes(action);

export type CommandStatus = 'pending' | 'taken' | 'done' | 'failed';

export interface Command {
  id: string;
  action: CommandAction;
  /**
   * `navigate`: the URL. `click`, `type`, `select`, `press`, `extract`,
   * `scroll`, `waitFor`: what to aim at in the page — either a CSS selector or
   * a `@r7` ref from the last read. `read`, `back` and `shot`: empty.
   */
  target: string;
  /** For `type`: what to type. For `select`: the option. For `press`: the key. */
  text: string;
  /** For `wait` and `waitFor`: milliseconds. For `scroll`: pixels. Clamped by the route. */
  ms: number;
  status: CommandStatus;
  createdAt: string;
  takenAt: string | null;
  finishedAt: string | null;
  /** Whatever the extension reported. For `read`, the id of the stored capture. */
  result: Record<string, unknown> | null;
  error: string;
}

let cached: Promise<import('mongoose').Model<Record<string, unknown>>> | null = null;

export function commandSchema(): Schema {
  return new Schema(
    {
      action: { type: String, required: true, enum: [...COMMAND_ACTIONS] },
      target: { type: String, default: '' },
      text: { type: String, default: '' },
      ms: { type: Number, default: 0 },
      status: { type: String, default: 'pending', enum: ['pending', 'taken', 'done', 'failed'] },
      createdAt: { type: String, default: () => new Date().toISOString() },
      takenAt: { type: String, default: null },
      finishedAt: { type: String, default: null },
      result: { type: Schema.Types.Mixed, default: null },
      error: { type: String, default: '' },
    },
    { collection: 'commands', versionKey: false, minimize: false, strict: true },
  );
}

export async function commandModel() {
  cached ??= (async () => {
    const mongoose = await mongo();
    return (
      (mongoose.models.Command as import('mongoose').Model<Record<string, unknown>>) ??
      mongoose.model<Record<string, unknown>>('Command', commandSchema())
    );
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

function toCommand(doc: Record<string, unknown>): Command {
  return {
    id: String(doc._id),
    action: doc.action as CommandAction,
    target: String(doc.target ?? ''),
    text: String(doc.text ?? ''),
    ms: Number(doc.ms ?? 0),
    status: (doc.status ?? 'pending') as CommandStatus,
    createdAt: String(doc.createdAt ?? ''),
    takenAt: doc.takenAt ? String(doc.takenAt) : null,
    finishedAt: doc.finishedAt ? String(doc.finishedAt) : null,
    result: (doc.result ?? null) as Record<string, unknown> | null,
    error: String(doc.error ?? ''),
  };
}

export async function queueCommand(input: {
  action: CommandAction;
  target?: string;
  text?: string;
  ms?: number;
}): Promise<Command> {
  const Command = await commandModel();
  const doc = await Command.create({
    action: input.action,
    target: input.target ?? '',
    text: input.text ?? '',
    ms: input.ms ?? 0,
    createdAt: new Date().toISOString(),
  });
  return toCommand(doc.toObject());
}

/** One command by id, or null. */
export async function readCommand(id: string): Promise<Command | null> {
  const mongoose = await mongo();
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  const Command = await commandModel();
  const doc = await Command.findById(id).lean().exec();
  return doc ? toCommand(doc as Record<string, unknown>) : null;
}

/**
 * Waits for a queued command to finish, for callers that need the answer in the
 * same breath — the dashboard assistant, which has a human waiting on a reply.
 *
 * Polling rather than anything cleverer because the thing being waited on is a
 * browser that polls too: there is no event to subscribe to, and a change
 * stream would be a second piece of infrastructure to earn its keep against a
 * loop that runs for at most a few seconds.
 *
 * Returns the command whatever state it reached, so a timeout is reported as
 * "still running" rather than as a failure. A command that has not been picked
 * up usually means the extension is between polls, and saying so is more useful
 * than an error.
 */
export async function awaitCommand(id: string, timeoutMs = 20_000, everyMs = 600): Promise<Command | null> {
  const deadline = Date.now() + timeoutMs;
  let latest = await readCommand(id);

  while (latest && latest.status !== 'done' && latest.status !== 'failed' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, everyMs));
    latest = await readCommand(id);
  }
  return latest;
}

/**
 * Hands out the oldest pending command and marks it taken, atomically.
 *
 * `findOneAndUpdate` rather than find-then-save: two browser windows running
 * the extension will poll at the same time, and a read followed by a write
 * would hand both of them the same command. Doing the same navigation twice is
 * harmless; doing it in two tabs at once and racing the results back is not.
 */
/**
 * How long a browser gets to report back on a command it took.
 *
 * The longest legitimate command is a `waitFor`, capped at 30 seconds, plus a
 * load wait and a hydrate pause on either side of it. Ninety is comfortably
 * past that and short enough to be noticed within one run.
 */
const LEASE_MS = 90_000;

/**
 * How long a command waits to be picked up. It was approved for the page and the
 * moment it was asked in; a browser opened hours later must not run it. Four
 * polls of a browser that is on.
 */
const UNCLAIMED_MS = 2 * 60_000;

async function expireUnclaimed(): Promise<void> {
  const Command = await commandModel();
  await Command.updateMany(
    { status: 'pending', createdAt: { $lt: new Date(Date.now() - UNCLAIMED_MS).toISOString() } },
    { status: 'failed', finishedAt: new Date().toISOString(), error: 'No browser picked this up in time, so it was not run.' },
  ).exec();
}

/**
 * Closes off commands a browser took and never reported back on.
 *
 * `takenAt` was stamped and then read nowhere: a Chrome that was quit, crashed
 * or had its service worker torn down mid-command left the row `taken` for
 * good. `awaitCommand` never resolves on one, `clearFinishedCommands` does not
 * match it, and the dashboard shows a command permanently in progress.
 *
 * Reaped to `failed` rather than back to `pending`, which is the important
 * half. Re-issuing a `click` or a `press` that may already have landed is how a
 * form gets submitted twice, and that is the one failure this whole pipeline is
 * shaped to avoid. An abandoned command is reported as abandoned; nothing is
 * retried on its own.
 *
 * Run from `takeNextCommand` because that is the heartbeat — a browser polling
 * is the only thing that makes an expired lease matter.
 */
async function reapAbandoned(): Promise<void> {
  await expireUnclaimed();
  const Command = await commandModel();
  await Command.updateMany(
    { status: 'taken', takenAt: { $lt: new Date(Date.now() - LEASE_MS).toISOString() } },
    {
      status: 'failed',
      finishedAt: new Date().toISOString(),
      error: 'The browser took this command and never reported back. It may or may not have run.',
    },
  ).exec();
}

export async function takeNextCommand(): Promise<Command | null> {
  const Command = await commandModel();
  await reapAbandoned();
  const doc = await Command.findOneAndUpdate(
    { status: 'pending' },
    { status: 'taken', takenAt: new Date().toISOString() },
    { sort: { createdAt: 1 }, returnDocument: 'after' },
  )
    .lean()
    .exec();
  return doc ? toCommand(doc as Record<string, unknown>) : null;
}

/**
 * Gives up on a command the browser never picked up, so it cannot run later.
 *
 * The chat waits about twenty seconds and then tells the owner the browser has
 * not picked this up — and left the row `pending`. The next time Chrome came
 * back, minutes or hours later, it took that command and ran it: a click or a
 * type against whatever page the work tab happened to be on by then, with
 * nobody watching and the answer going nowhere. On a half-filled application
 * form that is the worst version of this queue's worst failure.
 *
 * Conditional on it still being `pending`, so a browser that picked it up in
 * the last instant keeps it and finishes normally. Returns whether it was
 * actually cancelled.
 */
export async function abandonCommand(id: string, why: string): Promise<boolean> {
  const mongoose = await mongo();
  if (!mongoose.Types.ObjectId.isValid(id)) return false;
  const Command = await commandModel();

  const updated = await Command.findOneAndUpdate(
    { _id: id, status: 'pending' },
    { status: 'failed', finishedAt: new Date().toISOString(), error: why.slice(0, 1000) },
    { returnDocument: 'after' },
  )
    .lean()
    .exec();

  return Boolean(updated);
}

export async function completeCommand(
  id: string,
  outcome: { ok: boolean; result?: Record<string, unknown> | null; error?: string },
): Promise<boolean> {
  const Command = await commandModel();
  const mongoose = await mongo();
  if (!mongoose.Types.ObjectId.isValid(id)) return false;

  const updated = await Command.findOneAndUpdate(
    { _id: id, status: 'taken' },
    {
      status: outcome.ok ? 'done' : 'failed',
      finishedAt: new Date().toISOString(),
      result: outcome.result ?? null,
      error: (outcome.error ?? '').slice(0, 1000),
    },
    { returnDocument: 'after' },
  )
    .lean()
    .exec();

  return Boolean(updated);
}

export async function listCommands(limit = 50): Promise<Command[]> {
  const Command = await commandModel();
  const docs = await Command.find({})
    .sort({ createdAt: -1 })
    .limit(Math.max(1, Math.min(limit, 200)))
    .lean()
    .exec();
  return (docs as Record<string, unknown>[]).map(toCommand);
}

/** Drops every finished command. Returns how many went. */
export async function clearFinishedCommands(): Promise<number> {
  const Command = await commandModel();
  const result = await Command.deleteMany({ status: { $in: ['done', 'failed'] } }).exec();
  return result.deletedCount ?? 0;
}
