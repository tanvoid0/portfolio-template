/**
 * Conversations: the list, the one on screen, saving them, and catching up with
 * the other client.
 *
 * The screen's shared state lives here, and only code in this file assigns to
 * it. Other modules read it through the live bindings exported below (tsc refuses
 * an assignment to an import) and change it through the functions.
 */

import { $, api, ask, el, fmt, toast } from '../../shell';
// Aliased: this file has locals named `button`.
import { button as buttonClass } from '../../../ui/button';
import { migrateLocalHistory } from './storage';
import { chatBubble, chatLog, chatScroll, notice, renderTranscript, tryAgainRow } from './transcript';
import { CHATS_URL } from './wire';
import type { ChatSummary, ChatTurn, Conversation } from './wire';

export {
  chats,
  chatId,
  chatTurns,
  chatBusy,
  chatAbort,
  chatFault,
  chatStalled,
  chatOf,
  persist,
  paintFault,
  openHistory,
  refreshHistory,
  openChannel,
  newChat,
  beginTurn,
  endTurn,
  clearHistory,
};

/* -------------------------------------------------------------------------- */
/* conversations                                                               */
/* -------------------------------------------------------------------------- */

let chats: Conversation[] = [];
let chatId = '';

/** The turns of the conversation on screen. Rebound by `openChat`. */
let chatTurns: ChatTurn[] = [];

/**
 * How many turns of the conversation on screen the server has.
 *
 * This is the index a failed save highlights from, and the whole reason a
 * failure can point at a TURN rather than at the conversation: everything from
 * here on exists on this screen and nowhere else.
 */
let savedUpTo = 0;

/* --- saving --------------------------------------------------------------- */

/** Conversations waiting to be written, newest state per id. */
const queued = new Map<string, Conversation>();
let flushing = false;

/**
 * What a failed save left behind.
 *
 * `from` is the first turn the server has not got, which is where the highlight
 * starts. The conversation is named as well, because a save can fail for one
 * that has since been navigated away from, and "a save failed" without saying
 * which is worse than saying nothing.
 */
let chatFault: { id: string; title: string; from: number; message: string } | null = null;
let faultRow: HTMLElement | null = null;

/** Set while the history itself could not be read. Nothing can be asked until it can. */
let chatStalled = '';

/** What "this is on your screen and nowhere else" looks like. */
const UNSAVED = ['ring-1', 'ring-caution/60', 'bg-caution/5'];

/** The conversation a turns array belongs to. */
const chatOf = (turns: ChatTurn[]): Conversation | undefined => chats.find((c) => c.turns === turns);

/**
 * Reorders the list, redraws it, and hands the conversation to the save queue.
 *
 * Deliberately not awaited by any caller. A turn is finished when it is on
 * screen; making the composer wait on a round trip to Mongo would put a
 * database's latency in front of the next question and buy nothing, because a
 * save that is going to fail fails just as visibly a moment later.
 */
function persist(chat: Conversation | undefined): void {
  chats.sort((a, b) => b.at - a.at);
  renderHistory();

  // An empty conversation is a UI state, not history. It is on screen and in
  // `chats`, and there is nothing in it worth storing.
  if (!chat || !chat.turns.length) return;

  queued.set(chat.id, chat);
  void flush();
}

/**
 * One writer, so two saves of the same conversation cannot land out of order.
 *
 * `force` is the Try again button, and the only thing that runs the queue while
 * a fault is standing. Everything else stops, which is the point: a second
 * question asked on top of a turn the server never got would be a second turn
 * to lose.
 */
async function flush(force = false): Promise<void> {
  if (flushing || (chatFault && !force)) return;
  flushing = true;

  try {
    while (queued.size) {
      const [id, chat] = queued.entries().next().value as [string, Conversation];
      queued.delete(id);

      /* Read before the request rather than after it. Turns can be pushed while
         it is in flight, and counting those as saved is exactly the lie this
         index exists to prevent. */
      const upTo = chat.turns.length;

      try {
        await api(CHATS_URL, {
          method: 'PUT',
          body: JSON.stringify({ chat: { id: chat.id, title: chat.title, at: chat.at, turns: chat.turns } }),
        });
        if (chat.id === chatId) savedUpTo = Math.max(savedUpTo, upTo);
        announce();
      } catch (error) {
        /* Back on the queue, so Try again resends this conversation rather than
           whatever it has become since. The upsert is by id, so a resend of one
           that did land is written over itself rather than duplicated. */
        queued.set(id, chat);
        raiseFault(chat, error as Error);
        return;
      }
    }
    clearFault();
  } finally {
    flushing = false;
  }
}

function raiseFault(chat: Conversation, error: Error): void {
  chatFault = {
    id: chat.id,
    title: chat.title,
    from: chat.id === chatId ? savedUpTo : 0,
    message: error.message,
  };
  syncComposer();
  paintFault();
}

function clearFault(): void {
  if (!chatFault) return;
  chatFault = null;
  faultRow?.remove();
  faultRow = null;
  for (const node of chatLog().querySelectorAll<HTMLElement>('[data-turn]')) node.classList.remove(...UNSAVED);
  syncComposer();
}

/**
 * Draws the stop: the unsaved turns outlined, and one row saying why.
 *
 * Called again after every redraw of the transcript, because a redraw clears
 * the log and takes both halves of this with it.
 */
function paintFault(): void {
  faultRow?.remove();
  faultRow = null;
  if (!chatFault) return;

  const fault = chatFault;
  const mine = fault.id === chatId;

  if (mine) {
    for (const node of chatLog().querySelectorAll<HTMLElement>('[data-turn]')) {
      if (Number(node.dataset.turn) >= fault.from) node.classList.add(...UNSAVED);
    }
  }

  const row = el(
    'div',
    { class: 'mt-3 border-l-2 border-caution bg-caution/10 p-4', role: 'alert' },
    el(
      'p',
      { class: 'text-sm text-caution' },
      mine
        ? 'This conversation is not saved. The outlined turns are only on this screen, so the assistant has stopped here rather than carrying on and adding more that would be lost with them.'
        : `The conversation "${fault.title}" could not be saved, so the assistant has stopped.`,
    ),
    el('p', { class: 'mt-1 text-xs text-ink-faint' }, fault.message),
  );

  const button = el(
    'button',
    { type: 'button', class: buttonClass({ size: 'sm', class: 'mt-3' }) },
    'Try saving again',
  ) as HTMLButtonElement;

  button.addEventListener('click', () => {
    button.disabled = true;
    button.textContent = 'Saving…';
    /* Either this row goes with the fault, or `paintFault` replaces it with one
       carrying the new message. Nothing else to do here on either path. */
    void flush(true);
  });

  row.append(button);
  faultRow = row;
  chatScroll(row);
}

/* --- loading -------------------------------------------------------------- */

/**
 * The history list, without the transcripts.
 *
 * A row is a title and a date until it is opened, which is what keeps arriving
 * on this screen one small request rather than thirty transcripts.
 */
async function loadChats(): Promise<void> {
  const body = await api(CHATS_URL);
  chats = ((body.chats ?? []) as ChatSummary[]).map((row) => ({ ...row, turns: [], loaded: false }));
}

/** The first load, and what a failed one leaves on screen. */
async function openHistory(): Promise<void> {
  chatStalled = '';
  syncComposer();
  chatLog().replaceChildren(el('p', { class: 'py-4 text-sm text-ink-faint' }, 'Loading your conversations…'));

  try {
    await migrateLocalHistory();
    await loadChats();
  } catch (error) {
    chatStalled = (error as Error).message;
    syncComposer();
    renderHistory();
    chatLog().replaceChildren(
      chatBubble('error', `Your conversations could not be loaded. ${chatStalled}`),
      tryAgainRow('Try again', () => void openHistory()),
    );
    return;
  }

  if (chats.length) await openChat(chats[0]!.id);
  else newChat();
}

/* --- catching up with the other client ------------------------------------ */

/**
 * The other dashboard tab.
 *
 * Same origin, so this needs no server, no socket, and no widening of
 * `connect-src` in `vercel.json`. The browser does the delivery.
 *
 * The message carries nothing. Not for brevity: a transcript quotes whatever
 * the assistant read, and the useful thing to send is "the stored list moved"
 * rather than what it moved to. The tab that hears it goes and reads, through
 * the same guarded route as everything else, so nothing here can tell a tab
 * something the server would not have told it.
 *
 * Tabs only. The Page Relay panel is a `chrome-extension://` origin and a
 * channel does not cross that, which is why `visibilitychange` is the other
 * half of this rather than a fallback for it.
 */
const CHATS_CHANNEL = 'dashboard.chats';
let channel: BroadcastChannel | null = null;

function openChannel(): void {
  // Absent in some embedded webviews. The refresh on visible still covers them.
  if (channel || typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel(CHATS_CHANNEL);
  channel.addEventListener('message', () => void refreshHistory());
}

/**
 * Says the stored list moved.
 *
 * A sender never hears its own message, so this cannot loop, and the listener
 * is `refreshHistory`, which refuses while a turn is in flight or the tab is
 * hidden. A tab that is not looking is caught by `visibilitychange` when it is.
 */
function announce(): void {
  channel?.postMessage(1);
}

/**
 * Re-reads the history list when this tab comes back to the front.
 *
 * There is no live channel and this deployment cannot hold one open: it is
 * serverless, so a socket would mean a second always-on service. What it can
 * do is spend one small request at the moment somebody actually looks, and
 * coming back from the side panel or from another tab is exactly when what is
 * on screen may have moved.
 *
 * Silent on failure, deliberately. Nobody asked for this request, and a
 * dashboard that throws a banner because a background refresh missed is worse
 * than one that is briefly out of date.
 */
async function refreshHistory(): Promise<void> {
  if (document.hidden || chatBusy || chatFault || chatStalled) return;

  let rows: ChatSummary[];
  try {
    rows = ((await api(CHATS_URL)).chats ?? []) as ChatSummary[];
  } catch {
    return;
  }

  const known = new Map(chats.map((chat) => [chat.id, chat]));
  let staleOpen = false;

  chats = rows.map((row) => {
    const had = known.get(row.id);
    if (!had?.loaded) return { ...row, turns: [], loaded: false };
    if (had.at === row.at) return had;

    /* Written somewhere else since this browser read it, so the copy here is
       behind. Dropped, and fetched again when it is next opened. The one on
       SCREEN is not taken out from under the reader; it gets a line instead. */
    if (row.id !== chatId) return { ...row, turns: [], loaded: false };
    staleOpen = true;
    return { ...had, title: row.title, at: row.at };
  });

  const open = known.get(chatId);
  if (open && !chats.some((chat) => chat.id === chatId)) {
    /* Deleted somewhere else while it was on screen, or never saved because
       nothing has been asked in it yet. Either way it stays: blanking what
       somebody is reading is worse than showing them something the database no
       longer has. Only the first case is worth saying out loud. */
    chats.unshift(open);
    if (open.loaded && open.turns.length) {
      notice('This conversation was deleted somewhere else. It is still here, and asking anything more will store it again.');
    }
  }

  renderHistory();

  if (staleOpen) {
    notice('This conversation has changed somewhere else since it was opened here.', 'Load the newer version', () => {
      const chat = chats.find((c) => c.id === chatId);
      if (!chat) return;
      chat.loaded = false;
      void openChat(chat.id);
    });
  }
}

function newChat(): void {
  /* Pressing New twice should not leave a trail of empty conversations behind.
     A row that has never been opened is not empty, it is unread, so it survives
     this either way. */
  chats = chats.filter((c) => !c.loaded || c.turns.length);
  const chat: Conversation = {
    id: crypto.randomUUID(),
    title: 'New chat',
    at: Date.now(),
    turns: [],
    loaded: true,
  };
  chats.unshift(chat);
  void openChat(chat.id);
}

/**
 * Puts a conversation on screen, fetching its transcript the first time.
 *
 * The list arrives without transcripts, so opening one is a second request.
 * That is the trade: one small request to draw the column of titles, one more
 * for the conversation actually being read, rather than thirty transcripts
 * downloaded to render thirty lines of text.
 */
async function openChat(id: string): Promise<void> {
  const chat = chats.find((c) => c.id === id);
  if (!chat) return;

  /* A turn in flight belongs to the conversation it was asked in. Leaving that
     conversation ends it rather than writing its answer into another one. */
  if (id !== chatId) chatAbort?.abort();

  chatId = chat.id;
  chatTurns = chat.turns;
  savedUpTo = chat.turns.length;
  renderHistory();

  if (chat.loaded) {
    renderTranscript(chat);
    return;
  }

  chatLog().replaceChildren(el('p', { class: 'py-4 text-sm text-ink-faint' }, 'Loading this conversation…'));

  try {
    const body = await api(`${CHATS_URL}?id=${encodeURIComponent(id)}`);
    /* Opened something else while this was in flight. Its own fetch owns the
       screen now, and writing this transcript over it would be the same bug as
       an answer landing in the wrong conversation. */
    if (chatId !== id) return;

    chat.turns = (body.chat?.turns ?? []) as ChatTurn[];
    chat.loaded = true;
    chatTurns = chat.turns;
    savedUpTo = chat.turns.length;
    renderTranscript(chat);
  } catch (error) {
    if (chatId !== id) return;
    /* Not marked loaded, so this stays a row that can be opened again rather
       than becoming a conversation that looks empty. */
    chatLog().replaceChildren(
      chatBubble('error', `This conversation could not be loaded. ${(error as Error).message}`),
      tryAgainRow('Try again', () => void openChat(id)),
    );
  }
}

function renderHistory(): void {
  const list = $('[data-chat-history]');
  list.replaceChildren();

  for (const chat of chats) {
    const open = el(
      'button',
      { type: 'button', class: 'min-w-0 flex-1 px-3 py-2 text-left' },
      el('span', { class: 'block truncate text-xs leading-snug' }, chat.title),
      el('span', { class: 'mt-0.5 block text-[0.6rem] text-ink-faint' }, fmt(new Date(chat.at).toISOString(), true)),
    );
    open.addEventListener('click', () => openChat(chat.id));

    const remove = el(
      'button',
      { type: 'button', class: 'shrink-0 px-2 py-2 text-ink-faint hover:text-caution', 'aria-label': 'Delete conversation' },
      '×',
    );
    remove.addEventListener('click', async () => {
      /* An unopened row has turns in it whether or not this browser has seen
         them, so it is confirmed like any other. Only a conversation started
         here and never asked anything goes without one. */
      const stored = !chat.loaded || chat.turns.length > 0;
      if (stored && !(await ask('Delete this conversation? It goes from the database, on every browser.', 'Delete'))) {
        return;
      }

      /* Deleted there before it is dropped here. The other order shows somebody
         a list the database does not agree with, and the next load puts the row
         they just deleted back. */
      if (stored) {
        try {
          await api(`${CHATS_URL}?id=${encodeURIComponent(chat.id)}`, { method: 'DELETE' });
        } catch (error) {
          toast(`That conversation could not be deleted. ${(error as Error).message}`, 'error');
          return;
        }
      }

      queued.delete(chat.id);
      chats = chats.filter((c) => c.id !== chat.id);
      renderHistory();
      announce();

      if (chat.id === chatId) {
        if (chats.length) await openChat(chats[0]!.id);
        else newChat();
      }
    });

    list.append(
      el(
        'div',
        {
          class: `flex items-center gap-1 border-b border-line transition-colors ${
            chat.id === chatId ? 'bg-hull-2 text-amber' : 'text-ink-dim hover:bg-hull-2/50 hover:text-ink'
          }`,
        },
        open,
        remove,
      ),
    );
  }
}

/* The turn flags live here, with the other things that close the composer,
   because this module reads them too. The exchange imports this module, so it
   flips them through `beginTurn` and `endTurn` rather than assigning to them. */
let chatBusy = false;
let chatAbort: AbortController | null = null;

/**
 * The composer follows three things rather than one: a turn in flight, a save
 * that failed, and a history that would not load. The last two close the box,
 * because asking again would be adding a turn to a conversation that nothing is
 * keeping.
 */
function syncComposer(): void {
  const stopped = Boolean(chatFault) || Boolean(chatStalled);
  $<HTMLButtonElement>('[data-chat-send]').disabled = chatBusy || stopped;
  $<HTMLTextAreaElement>('[data-chat-input]').disabled = stopped;
  $('[data-chat-stop]').hidden = !chatBusy;
}

/** A turn starts: busy, stoppable, composer closed. Hands back the signal `streamChat` listens to. */
function beginTurn(): AbortSignal {
  chatBusy = true;
  chatAbort = new AbortController();
  syncComposer();
  return chatAbort.signal;
}

/** A turn ends, whichever way it ended. */
function endTurn(): void {
  chatBusy = false;
  chatAbort = null;
  syncComposer();
}

/** Sign out: forgets the list, the save queue and any standing fault. `forgetChats` does the rest. */
function clearHistory(): void {
  chats = [];
  queued.clear();
  clearFault();
}
