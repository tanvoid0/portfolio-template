/**
 * One exchange: the question goes up, the answer streams back, and a turn that
 * fails or is stopped leaves a Try again behind.
 */

import { csrfToken, el, showLogin } from '../../shell';
import { sseFrames } from '../../../lib/chat';
import type { BrowserStep, ChatUsage, Proposal } from '../../../lib/chat';
// Aliased: this file has locals named `button`.
import { button as buttonClass } from '../../../ui/button';
import { proposalCard } from './cards';
import {
  beginTurn,
  chatBusy,
  chatFault,
  chatId,
  chatOf,
  chats,
  chatStalled,
  chatTurns,
  endTurn,
  persist,
} from './conversations';
import { readInstructions } from './storage';
import {
  activityGroup,
  chatBubble,
  chatLog,
  chatRedraw,
  chatScroll,
  modelBubble,
  showSpend,
  tagTurn,
} from './transcript';
import { wireTurns } from './wire';
import type { ActivityTurn, ChatEvent } from './wire';

export { askChat };

/* -------------------------------------------------------------------------- */
/* one exchange                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Posts one turn and reads the reply as it is written.
 *
 * Deliberately not `api()`: that helper waits for a whole JSON body, which is
 * the one thing this route no longer sends. The 401 handling is repeated from
 * it because an expired session has to land in the same place either way.
 */
async function streamChat(payload: unknown, signal: AbortSignal, on: (event: ChatEvent) => void): Promise<void> {
  const res = await fetch('/api/admin/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken() },
    cache: 'no-store',
    signal,
    body: JSON.stringify(payload),
  });

  if (res.status === 401) {
    showLogin();
    throw new Error('Session expired. Please sign in again.');
  }

  /* A request rejected before the turn started answers in JSON, not events —
     the rate limiter and the missing-API-key check both land here. */
  if (!res.headers.get('content-type')?.includes('text/event-stream')) {
    const failed = await res.json().catch(() => null);
    throw new Error(failed?.error ?? `Request failed (${res.status})`);
  }
  if (!res.body) throw new Error('The assistant sent an empty reply.');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    const { events, rest } = sseFrames(buffer);
    buffer = rest;

    for (const payload of events) {
      let event: ChatEvent;
      try {
        event = JSON.parse(payload) as ChatEvent;
      } catch {
        continue; // one event lost, not a failed turn
      }
      on(event);
    }
  }
}

/**
 * What a failed or interrupted turn leaves behind.
 *
 * The question is still the last thing in `turns` — a partial answer is never
 * appended to it — so retrying is a resend of exactly what was asked, with
 * nothing to re-type and no half-sentence poisoning the next round.
 */
function retryRow(discard: HTMLElement[], steps?: BrowserStep[], forget?: () => void): HTMLElement {
  const row = el('div', { class: 'flex flex-wrap items-center gap-3' });
  const button = el('button', { type: 'button', class: buttonClass({ size: 'sm' }) }, 'Try again') as HTMLButtonElement;

  button.addEventListener('click', () => {
    for (const node of discard) node.remove();
    /* The failed attempt's activity goes with its nodes. Left behind, the
       retry's own steps would stack on top of a run that was thrown away. */
    forget?.();
    row.remove();
    sendChat(steps);
  });

  row.append(button, el('p', { class: 'text-xs text-ink-faint' }, 'The question is still here. This asks it again.'));
  return row;
}

/**
 * One exchange, streamed.
 *
 * The question is already in `chatTurns` before this is called — by `askChat`,
 * or by a previous attempt at the same turn — which is what makes both Retry
 * and the browser-approval path a bare `sendChat()` with nothing to re-supply.
 *
 * `steps` is present only when the human has just approved a browser sequence:
 * the server runs it before asking the model anything, so the answer that comes
 * back describes what actually happened rather than what was planned.
 */
async function sendChat(steps?: BrowserStep[]): Promise<void> {
  /* A standing fault stops here as well as at the composer, because Retry and
     the browser-approval path both reach this function without going past it. */
  if (chatBusy || chatFault || chatStalled) return;
  const signal = beginTurn();

  /* Both captured now. An answer belongs to the conversation it was asked in,
     and switching away mid-turn must not write it into another one. */
  const turns = chatTurns;
  const owner = chatId;
  const live = (): boolean => chatId === owner;

  const status = el('p', { class: 'text-sm text-ink-faint' }, steps ? 'Running in your browser…' : 'Thinking…');
  chatScroll(status);

  /* Joins the transcript on the first tool event and is kept there, failed
     turns included: what the assistant read before it stopped is the half of a
     failure worth having. @see `renderTranscript`. */
  const record: ActivityTurn = { role: 'activity', steps: [] };
  const working = activityGroup(record.steps);
  const answer = modelBubble();

  let reply = '';
  let failed = '';
  let finished = false;
  let usage: ChatUsage | undefined;

  try {
    const standing = readInstructions();

    await streamChat(
      {
        messages: wireTurns(turns),
        ...(steps ? { approved: { steps } } : {}),
        ...(standing ? { instructions: standing } : {}),
      },
      signal,
      (event) => {
        if (!live()) return;

        if (event.t === 'tool') {
          if (!working.node.isConnected) {
            turns.push(record);
            chatScroll(tagTurn(working.node, turns.length - 1));
          }
          working.update(event);
          return;
        }
        if (event.t === 'text') {
          status.remove();
          if (!answer.node.isConnected) chatScroll(answer.node);
          reply += String(event.v ?? '');
          chatRedraw(() => answer.set(reply));
          return;
        }
        if (event.t === 'proposal') {
          status.remove();
          chatScroll(proposalCard(event.v as Proposal, turns, { persist, chatOf, askChat, sendChat }));
          return;
        }
        if (event.t === 'error') failed = String(event.v ?? 'The assistant stopped.');
        if (event.t === 'done') {
          finished = true;
          usage = event.usage;
        }
      },
    );

    if (failed) throw new Error(failed);

    /* No closing event. The function was killed, or the connection dropped
       mid-answer — either way the turn is unfinished, and saying so is what
       puts a Retry in front of the reader instead of a truncated paragraph
       that looks like the whole reply. */
    if (!finished) throw new Error('The answer stopped before it finished.');
  } catch (error) {
    const stopped = (error as Error).name === 'AbortError';

    if (live()) {
      /* The partial stays on screen, dimmed, because the reader watched it
         arrive and hiding it would look like a bug. It is not saved to `turns`,
         so the conversation the model sees has no truncated answer in it. */
      if (reply) answer.node.classList.add('opacity-50');
      chatScroll(chatBubble('error', stopped ? 'Stopped before it finished.' : (error as Error).message));
      chatScroll(
        retryRow(reply ? [answer.node, working.node] : [working.node], steps, () => {
          const at = turns.indexOf(record);
          if (at >= 0) turns.splice(at, 1);
        }),
      );
    }
  } finally {
    status.remove();

    const chat = chats.find((c) => c.id === owner);

    if (finished && reply.trim()) {
      turns.push({ role: 'model', text: reply.trim(), ...(usage ? { usage } : {}) });
      tagTurn(answer.node, turns.length - 1);
      if (chat) chat.at = Date.now();
      if (usage) answer.meter(usage);
    } else if (usage) {
      // Ended on a card with nothing said, so the cost rides on the activity row.
      record.usage = usage;
    }
    if (!reply.trim()) answer.node.remove();
    if (live()) showSpend(turns);

    endTurn();

    /* Last, and not awaited. The turn is over either way; what this decides is
       whether the NEXT one is allowed to start. */
    persist(chat);
  }
}

/** The first question, short enough for a 14rem column. */
function titleFor(text: string): string {
  const line = text.trim().replace(/\s+/g, ' ');
  return line.length > 44 ? `${line.slice(0, 44)}…` : line;
}

/** A question typed, or picked from the suggestions. */
function askChat(text: string): void {
  if (chatBusy || chatFault || chatStalled) return;

  const chat = chats.find((c) => c.id === chatId);
  if (!chat) return;

  if (!chat.turns.length) {
    chat.title = titleFor(text);
    chatLog().replaceChildren(); // the suggestions have served their purpose
  }
  chat.turns.push({ role: 'user', text });
  chat.at = Date.now();

  /* On screen before it is queued, so a save that fails has a node to outline
     rather than an index pointing at nothing. */
  chatScroll(tagTurn(chatBubble('user', text), chat.turns.length - 1));
  persist(chat);
  sendChat();
}
