/**
 * What is drawn in the conversation log: scrolling, bubbles, activity rows, the
 * spend line, the "changed somewhere else" notice and the empty state.
 */

import { $, el, markdownView, toast } from '../../shell';
import { addUsage, describeTool, describeUsage, NO_USAGE, ROLE_AGENTS } from '../../../lib/chat';
import type { ChatUsage } from '../../../lib/chat';
// Aliased: this file has locals named `button`.
import { button as buttonClass } from '../../../ui/button';
import { ACTIVITY_DETAIL } from './wire';
import type { ActivityStep, ChatEvent, ChatTurn, Conversation } from './wire';

export {
  chatLog,
  chatScroll,
  chatRedraw,
  modelBubble,
  chatBubble,
  activityGroup,
  tryAgainRow,
  notice,
  renderTranscript,
  tagTurn,
  showSpend,
  wireTranscript,
};

/* Called from here but defined in modules that import this one, so `assistant.ts`
   hands them over once, before anything is drawn. They carry the real names so the
   code below reads as it always did. */
let askChat: (text: string) => void;
let paintFault: () => void;

function wireTranscript(hooks: { askChat: (text: string) => void; paintFault: () => void }): void {
  askChat = hooks.askChat;
  paintFault = hooks.paintFault;
}

/* -------------------------------------------------------------------------- */
/* transcript                                                                  */
/* -------------------------------------------------------------------------- */

const chatLog = (): HTMLElement => $('[data-chat-log]');

/** Within a hair of the bottom, which is what "following along" looks like. */
function nearBottom(log: HTMLElement): boolean {
  return log.scrollHeight - log.scrollTop - log.clientHeight < 80;
}

/** Newest message wins the viewport — unless the reader has scrolled up to read. */
function chatScroll(node: HTMLElement): void {
  const log = chatLog();
  const stick = nearBottom(log);
  log.append(node);
  if (stick) log.scrollTop = log.scrollHeight;
}

/** The same bargain, for something already on screen that is about to change. */
function chatRedraw(paint: () => void): void {
  const log = chatLog();
  const stick = nearBottom(log);
  paint();
  if (stick) log.scrollTop = log.scrollHeight;
}

/* -------------------------------------------------------------------------- */
/* bubbles                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * An answer from the model, as markdown.
 *
 * `set` replaces the rendered body outright rather than patching it, so the
 * same call serves a finished answer and the twentieth chunk of one still
 * arriving. Copy takes the markdown source, not the rendered text, because
 * what is worth pasting elsewhere is the thing with the formatting in it.
 *
 * ponytail: the whole answer is re-parsed on every chunk. A few kilobytes
 * times a few dozen frames costs nothing; if answers ever get long enough to
 * stutter, diff the block list and replace only what changed.
 */
function modelBubble(
  markdown = '',
  usage?: ChatUsage,
): { node: HTMLElement; set: (markdown: string) => void; meter: (usage: ChatUsage) => void } {
  let source = '';

  const body = markdownView('', 'mt-1.5');
  /* Copy on the left, hidden until hover, and what the answer cost on the right
     once the turn is over: one quiet row, so a total never moves the answer. */
  const foot = el('div', { class: 'mt-2 flex items-center gap-3' }, copyButton(() => source));
  const node = el(
    'div',
    { class: 'group border-l-2 border-line bg-void/40 p-4' },
    el('span', { class: 'placard text-[0.56rem]' }, 'Assistant'),
    body.node,
    foot,
  );

  const set = (next: string): void => {
    source = next;
    body.set(next);
  };
  const meter = (spent: ChatUsage): void =>
    foot.append(el('p', { class: 'ml-auto text-[0.65rem] tabular-nums text-ink-faint' }, describeUsage(spent)));

  set(markdown);
  if (usage) meter(usage);
  return { node, set, meter };
}

/** Everything that is not the model talking: typed by the owner, or written here. */
function chatBubble(role: 'user' | 'note' | 'error', text: string): HTMLElement {
  const tone = {
    user: 'border-line-bright bg-hull-2/60',
    note: 'border-signal/40 bg-signal/10 text-ink-dim',
    error: 'border-caution/50 bg-caution/10 text-ink-dim',
  }[role];

  const label = { user: 'You', note: 'Done', error: 'Failed' }[role];

  return el(
    'div',
    { class: `border-l-2 p-4 ${tone}` },
    el('span', { class: `placard text-[0.56rem] ${role === 'error' ? 'text-caution' : ''}` }, label),
    // Left as written. A question is not markdown, and neither is our own error.
    el('p', { class: 'mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-ink' }, text),
  );
}

/** Hidden until the message is hovered or the button is focused by keyboard. */
function copyButton(read: () => string): HTMLElement {
  const button = el(
    'button',
    {
      type: 'button',
      class:
        'opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 placard text-[0.56rem] text-ink-faint hover:text-ink',
    },
    'Copy',
  );

  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(read());
      toast('Copied.');
    } catch {
      toast('The browser refused clipboard access.', 'error');
    }
  });
  return button;
}

/**
 * A pre with a cap on it, which is every raw block in this view.
 *
 * Capped rather than scrolled-at-the-page-level because these nest: an agent
 * card inside a transcript inside a scrolling column, and a block that grows
 * without limit pushes the answer it belongs to off the screen.
 */
const rawBlock = (text: string): HTMLElement =>
  el(
    'pre',
    {
      class:
        'mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-void/60 p-2 font-mono text-[0.66rem] leading-relaxed text-ink-faint',
    },
    text,
  );

/** A 16px line drawing from the sprite in `assistant.astro`. */
const icon = (name: string, className = ''): SVGSVGElement => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `a-icon ${className}`);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#a-${name}`);
  svg.append(use);
  return svg;
};

/** 14:22:07. The clock, not the calendar: these rows are minutes old. */
const clock = (at: number): string =>
  new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * One thing the assistant did, as a row that opens onto what came back.
 *
 * The anatomy is fixed and the columns line up down the run: what it did, what
 * it did it to, whether it worked, how long it took, when. That is the whole
 * design — a stack of these reads as a list of actions, where a stack of
 * `read_data({"resource":"jobs"})` read as a stack trace and got folded away
 * behind "12 lookups" precisely because nobody could use it.
 *
 * A role step is the same row with more inside it: `run_role` spends tens of
 * seconds and real money, so it opens by default while it is running.
 */
function activityRow(step: ActivityStep): HTMLDetailsElement {
  const { verb, what, icon: glyph } = describeTool(step.name, step.args);
  /* A role signs its own row: `describeTool` puts the agent's name in the verb
     column. Kept here only to decide whether the fold opens itself. */
  const role = step.name === 'run_role' ? ROLE_AGENTS[String(step.args.role ?? '')] : undefined;

  const tone =
    step.state === 'fail' ? 'text-caution' : step.state === 'running' ? 'text-amber' : 'text-ink-faint';

  const summary = el(
    'summary',
    {
      class:
        'flex cursor-pointer select-none items-center gap-2 px-2.5 py-1.5 transition-colors hover:bg-hull-2/60',
    },
    icon(glyph, `size-3.5 shrink-0 ${tone}`),
    el('span', { class: 'shrink-0 font-mono text-[0.68rem] font-500 text-ink' }, verb),
    el('span', { class: 'min-w-0 flex-1 truncate font-mono text-[0.68rem] text-ink-dim' }, what),
    /* Marked as well as coloured, so the state survives a mono theme and a
       reader who cannot tell amber from green. */
    step.state === 'running'
      ? el('span', { class: 'shrink-0 font-mono text-[0.68rem] text-amber' }, '…')
      : icon(step.state === 'ok' ? 'check' : 'cross', `size-3 shrink-0 ${tone}`),
    step.ms
      ? el('span', { class: 'readout shrink-0 text-[0.6rem] text-ink-faint' }, `${(step.ms / 1000).toFixed(1)}s`)
      : null,
    el('span', { class: 'readout shrink-0 text-[0.6rem] text-ink-faint' }, clock(step.at)),
  );

  const body = el('div', { class: 'border-t border-line px-2.5 pb-2' }, rawBlock(step.detail || 'Working…'));

  const row = el('details', { class: 'border border-line bg-void/40' }, summary, body);
  if (role && step.state === 'running') row.open = true;
  return row;
}

/**
 * The work behind an answer, in the transcript rather than folded under it.
 *
 * A step is written twice — once when the call starts, once when it comes
 * back — which is the point of streaming them at all: "reading the record" is
 * worth seeing while the record is being read, not afterwards.
 *
 * `steps` is the same data the transcript keeps, so a live run and a
 * conversation reopened tomorrow are drawn by the same code from the same
 * shape. @see `renderTranscript`.
 */
function activityGroup(steps: ActivityStep[]): {
  node: HTMLElement;
  steps: ActivityStep[];
  update: (event: ChatEvent) => void;
} {
  const node = el('div', { class: 'space-y-1' });
  const rows = new Map<number, HTMLDetailsElement>();

  const draw = (index: number, step: ActivityStep): void => {
    const row = activityRow(step);
    const existing = rows.get(index);
    /* An open fold stays open across the redraw that finishes the step: it was
       opened to watch this exact thing arrive. */
    if (existing) {
      row.open = existing.open;
      existing.replaceWith(row);
    } else {
      node.append(row);
    }
    rows.set(index, row);
  };

  steps.forEach((step, index) => draw(index, step));

  const update = (event: ChatEvent): void => {
    const index = event.i ?? 0;
    const step: ActivityStep = steps[index] ?? {
      name: String(event.name ?? ''),
      args: (event.args ?? {}) as Record<string, unknown>,
      at: Date.now(),
      ms: 0,
      state: 'running',
      detail: '',
    };

    step.args = (event.args ?? step.args) as Record<string, unknown>;
    if (event.done) {
      step.state = event.error ? 'fail' : 'ok';
      step.ms = event.ms ?? 0;
      step.detail = (event.error ?? JSON.stringify(event.result ?? null, null, 2)).slice(0, ACTIVITY_DETAIL);
    }

    steps[index] = step;
    draw(index, step);
  };

  return { node, steps, update };
}

/** One button on its own row. The shape the load failures here settle into. */
function tryAgainRow(label: string, onClick: () => void): HTMLElement {
  const row = el('div', { class: 'mt-3' });
  const button = el('button', { type: 'button', class: buttonClass({ size: 'sm' }) }, label);
  button.addEventListener('click', onClick);
  row.append(button);
  return row;
}

/** The standing "you are looking at an older copy" line, if there is one. */
let noticeNode: HTMLElement | null = null;

/**
 * Says the screen is behind, without stopping anything.
 *
 * Not a fault. Nothing is lost and nothing is blocked: this is a line saying
 * the database moved, and a button that goes and gets what it moved to.
 */
function notice(text: string, label?: string, onClick?: () => void): void {
  noticeNode?.remove();
  const row = el('div', { class: 'mt-3 border-l-2 border-line bg-hull-2/50 p-3' });
  row.append(el('p', { class: 'text-xs text-ink-dim' }, text));

  if (label && onClick) {
    const button = el('button', { type: 'button', class: buttonClass({ size: 'sm', class: 'mt-2' }) }, label);
    button.addEventListener('click', () => {
      noticeNode?.remove();
      noticeNode = null;
      onClick();
    });
    row.append(button);
  }

  noticeNode = row;
  chatScroll(row);
}

/**
 * A stored conversation, redrawn.
 *
 * The text and what the assistant DID both come back. A proposal does not: it
 * carries a whole candidate document, and reviving its Approve button a day
 * later would save a version of the record from before everything that has
 * happened since.
 *
 * The activity rows used to be dropped on the same argument — they describe the
 * record as it was. They are kept now because that is the point of them: an
 * answer is only as good as what was read to write it, and a transcript that
 * shows the words and hides the reads leaves no way to tell a considered answer
 * from a confident one. Each row keeps the clock time it ran at, so what it
 * says is "this is what it saw then", not "this is what is there now".
 */
function renderTranscript(chat: Conversation): void {
  const log = chatLog();
  log.replaceChildren();
  showSpend(chat.turns);

  if (!chat.turns.length) {
    log.append(chatEmptyState());
    return;
  }
  chat.turns.forEach((turn, index) => {
    if (turn.role === 'activity') {
      if (turn.steps.length) log.append(tagTurn(activityGroup(turn.steps).node, index));
      return;
    }
    log.append(
      tagTurn(turn.role === 'model' ? modelBubble(turn.text, turn.usage).node : chatBubble('user', turn.text), index),
    );
  });

  /* A redraw clears the log, and both of these with it. The outline goes back,
     because the fault is still standing. The notice does not, because a redraw
     is what acting on it looks like. */
  noticeNode = null;
  paintFault();
  log.scrollTop = log.scrollHeight;
}

/**
 * Ties a rendered node to its place in `turns`.
 *
 * The one thing that lets a failed save outline the turns the server did not
 * get rather than the whole conversation. @see `paintFault`.
 */
function tagTurn<T extends HTMLElement>(node: T, index: number): T {
  node.dataset.turn = String(index);
  return node;
}

/**
 * The header's running total for the conversation on screen.
 *
 * Summed from the turns rather than kept as a counter, so it reads the same
 * after a reload, on a second machine and when a conversation is reopened:
 * whatever its saved turns say they cost. A turn the upstream reported no tokens
 * for adds its rounds and nothing else, and a conversation with no rounds in it
 * shows nothing at all.
 */
function showSpend(turns: ChatTurn[]): void {
  const total = turns.reduce((sum, turn) => addUsage(sum, turn.usage), NO_USAGE);
  const node = $('[data-chat-usage]');
  node.hidden = !total.rounds;
  node.textContent = `This chat: ${describeUsage(total)}`;
}

const SUGGESTIONS = [
  'Which access links expire this month?',
  'Any jobs in the inbox I have not applied to yet?',
  'Prepare me for an interview on the newest job in the inbox.',
  'Draft a follow-up email for an application I have had no reply to.',
  'What does the public record say my summary is?',
  'Show me the last ten access attempts that failed.',
];

function chatEmptyState(): HTMLElement {
  return el(
    'div',
    { class: 'py-4' },
    el('p', { class: 'text-sm text-ink-dim' }, 'Ask a question, or start from one of these.'),
    el(
      'div',
      { class: 'mt-3 flex flex-wrap gap-2' },
      ...SUGGESTIONS.map((text) => {
        const chip = el('button', { type: 'button', class: buttonClass({ size: 'sm' }) }, text);
        chip.addEventListener('click', () => askChat(text));
        return chip;
      }),
    ),
  );
}
