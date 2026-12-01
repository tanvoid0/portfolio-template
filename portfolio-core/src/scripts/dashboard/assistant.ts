/**
 * The assistant screen.
 *
 * The model reads through `/api/admin/chat` and answers; anything that would
 * CHANGE something comes back as a proposal instead, and is rendered here as a
 * card with a line diff and two buttons. Approving is what performs the change,
 * and it performs it through the ordinary admin route — the same PUT the
 * content screen uses, the same DELETE the jobs screen uses. The assistant
 * never gains a write path of its own, which is why a wrong proposal costs a
 * wasted click rather than a restore from backup.
 *
 * `chatTurns` is the conversation as the model sees it: plain text, no tool
 * calls. An approval is appended to it as a note WITHOUT a round trip, so the
 * next question is asked in a conversation that knows what was accepted.
 */

import { $, initShell } from '../shell';
import { loadBrowsers } from './browsers';
import {
  chatAbort,
  clearHistory,
  newChat,
  openChannel,
  openHistory,
  paintFault,
  refreshHistory,
} from './assistant/conversations';
import { askChat } from './assistant/exchange';
import { forgetInstructions, initInstructions } from './assistant/storage';
import { wireTranscript } from './assistant/transcript';

/** Grows with the question until `max-h-48` takes over and it scrolls instead. */
function growInput(input: HTMLTextAreaElement): void {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

function initAssistant(): void {
  const form = $<HTMLFormElement>('[data-chat-form]');
  const input = $<HTMLTextAreaElement>('[data-chat-input]');

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    growInput(input);
    askChat(text);
  });

  /* Enter sends, Shift and Enter breaks the line — the bargain every chat box
     makes, and the reason this is a textarea rather than an input. */
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    form.requestSubmit();
  });
  input.addEventListener('input', () => growInput(input));

  $('[data-chat-new]').addEventListener('click', () => {
    newChat();
    input.focus();
  });

  $('[data-chat-stop]').addEventListener('click', () => chatAbort?.abort());

  /* The drawer, opened from two places: the gear, and the browsers pill, which
     is a shortcut to the one section inside it people go looking for. */
  const drawer = $<HTMLDetailsElement>('[data-chat-drawer]');
  const openDrawer = (button: HTMLElement) => {
    drawer.open = !drawer.open;
    button.setAttribute('aria-expanded', String(drawer.open));
  };

  for (const selector of ['[data-chat-settings]', '[data-browser-pill]']) {
    const button = $(selector);
    button.addEventListener('click', () => openDrawer(button));
  }

  /* Below `lg` the history has no column of its own, so it takes the screen the
     way the Page Relay panel's does rather than sitting in a strip above the
     conversation that shortens it. */
  const side = $('[data-chat-side]');
  const toggle = $('[data-chat-history-toggle]');
  toggle.addEventListener('click', () => {
    const shown = side.classList.toggle('hidden') === false;
    side.classList.toggle('flex', shown);
    toggle.setAttribute('aria-expanded', String(shown));
  });

  initInstructions();

  /* Two ways to catch up with the other client, and no socket in either.
     A tab hears the moment another tab writes; anything the channel cannot
     reach, the side panel included, is caught when somebody looks.
     @see `refreshHistory` for why there is no third way. */
  openChannel();
  document.addEventListener('visibilitychange', () => void refreshHistory());

  /* Handlers only. The history itself is loaded from `onReady`, which is the
     first moment there is a CSRF token to load it with — see
     `initAssistantScreen`. A Try again button is no use if the handlers behind
     it were never attached, which is why this half still runs first. */
}

/**
 * Signing out, which no longer erases the transcripts.
 *
 * It used to, and had to: they were in this browser, so signing out was the
 * moment they stopped being here. They are in the database now, and deleting
 * somebody's history every time they close a laptop is not a privacy measure,
 * it is data loss. Conversations go from the list, one at a time, deleted by
 * somebody who meant to.
 *
 * The standing instructions are still local, so this is still the only thing
 * that clears those.
 */
function forgetChats(): void {
  chatAbort?.abort();
  clearHistory();

  forgetInstructions();

  newChat();
}


export function initAssistantScreen(): void {
  // Before anything is drawn: the transcript calls back into modules that import it.
  wireTranscript({ askChat, paintFault });
  initAssistant();

  initShell({
    /* Both of these need a signed-in session, and `onReady` is where there is
       one: `initShell` sets the CSRF token as it resolves the session, and
       anything that writes before that point sends an empty one.

       That is not hypothetical. The history load carries a migration of the
       old `localStorage` transcripts, which is a PUT, and running it from
       `initAssistant` put it in front of the token every time: every migrating
       browser answered 403 and reported, wrongly, that the conversations could
       not be READ. */
    onReady: async () => {
      await openHistory();
      await loadBrowsers();
    },
    /* The transcripts belong to the server now. What is still in this browser
       is the standing instructions, and this is the moment those go. */
    onSignOut: forgetChats,
  });
}
