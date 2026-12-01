/**
 * The wire types the assistant screen shares between its modules, and the one URL
 * its history is stored behind. A leaf: it imports nothing else from the screen.
 */

import type { ChatUsage } from '../../../lib/chat';

export { wireTurns, ACTIVITY_DETAIL, CHATS_URL };
export type { ActivityStep, ActivityTurn, ChatTurn, Conversation, ChatSummary, ChatEvent };

/* The wire types are the route's own, imported rather than retyped: this file
   used to carry a copy of each, and the copy had drifted. `BrowserStep.action`
   was two of the four verbs a step can have. A `job` proposal's row is sent back
   untouched on approval, and an `ask` performs nothing: its answer is appended as
   the next question, which is why its card has no Approve on it. */

interface TextTurn {
  role: 'user' | 'model';
  text: string;
  /** What the answer cost. Absent on a turn from before it was kept. */
  usage?: ChatUsage;
}

/**
 * One tool call, as the transcript keeps it.
 *
 * `at` is wall clock rather than an offset, because the question a reopened
 * conversation gets asked is "when did it read that" — and the answer "four
 * seconds after the question" is not one.
 */
interface ActivityStep {
  name: string;
  args: Record<string, unknown>;
  at: number;
  /** How long the call took, filled in when it comes back. */
  ms: number;
  state: 'running' | 'ok' | 'fail';
  /** What came back, trimmed. @see `ACTIVITY_DETAIL`. */
  detail: string;
}

/** Everything the assistant did for one question, in the order it did it. */
interface ActivityTurn {
  role: 'activity';
  steps: ActivityStep[];
  /** What the question cost, when it ended on a card rather than an answer. */
  usage?: ChatUsage;
}

type ChatTurn = TextTurn | ActivityTurn;

/** The turns the model is sent: an activity log, and what a turn cost, are this screen's business. */
const wireTurns = (list: ChatTurn[]): TextTurn[] =>
  list.filter((turn): turn is TextTurn => turn.role !== 'activity').map(({ role, text }) => ({ role, text }));

/**
 * How much of a tool result is kept.
 *
 * A `browser_read` comes back with a whole page in it, and thirty of those is
 * a stored document nobody wants to send twice. What the row is for is "did
 * that read work, and what did it get", and the first screenful answers both.
 */
const ACTIVITY_DETAIL = 2_000;

/**
 * One saved conversation. The turns are the whole of it, see `renderTranscript`.
 *
 * `loaded` is false for a row that came back from the history list and has not
 * been opened: it has a title and a date and an empty `turns`, which is a very
 * different thing from a conversation with nothing in it.
 */
interface Conversation {
  id: string;
  title: string;
  at: number;
  turns: ChatTurn[];
  loaded: boolean;
}

/** A row in the history list, before its transcript is fetched. */
type ChatSummary = Omit<Conversation, 'turns' | 'loaded'>;

/** What the route sends, one frame at a time. `i` keys a tool call to its row. */
interface ChatEvent {
  t: 'text' | 'tool' | 'proposal' | 'error' | 'done';
  v?: unknown;
  i?: number;
  name?: string;
  args?: unknown;
  result?: unknown;
  error?: string;
  done?: boolean;
  /** How long the call took, sent only with the finished half. */
  ms?: number;
  /** What the whole turn cost, sent only with `done`. */
  usage?: ChatUsage;
}

/**
 * History lives in the database now, behind `/api/admin/chats`.
 *
 * It used to live in `localStorage`, on the argument that a transcript quotes
 * whatever the assistant read, the private record included, and that is not
 * something to hand to a database and a backup file as well. What that bought
 * was a history per BROWSER: a second machine started empty, clearing site data
 * was a permanent loss, and signing out threw the lot away. The record being
 * protected is in that same database anyway, so the exposure was already there
 * and the isolation that actually matters is per caller rather than per browser.
 * @see `../../../models/chat.ts`.
 *
 * The consequence to know about is that a save is now a request, and a request
 * fails. Nothing here waits for one: the answer is on screen and the next
 * question can be typed over the top of it. A failure is never swallowed
 * either. @see `raiseFault`.
 */
const CHATS_URL = '/api/admin/chats';
