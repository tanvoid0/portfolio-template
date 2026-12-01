/**
 * What this browser keeps for itself: the standing instructions, and the
 * transcripts an older version left in localStorage waiting to be moved.
 */

import { $, api, toast } from '../../shell';
import { CHATS_URL } from './wire';
import type { Conversation } from './wire';

export { readInstructions, migrateLocalHistory, initInstructions, forgetInstructions };

/** Where history used to live. Read once, to move it, and then removed. */
const CHAT_KEY = 'dashboard.chats';

/**
 * The standing instructions this dashboard sends with every question.
 *
 * Alongside the transcripts and for the same reason: the assistant is told
 * these before it is told anything else, so they are as revealing as a
 * transcript about what the owner is doing, and `data-logout` erases both.
 *
 * The consequence worth naming is that they are per browser rather than per
 * person, so a second machine starts empty. Moving them into the record would
 * fix that and would mean a migration, a shape validator and a publish step for
 * a paragraph of preferences. If it ever matters, that is the way.
 */
const CHAT_INSTRUCTIONS_KEY = 'dashboard.instructions';
const CHAT_INSTRUCTIONS_LIMIT = 2_000;

/**
 * Held in memory and mirrored to storage, not read back out of it.
 *
 * Private browsing and a full quota both make the write throw, and a box whose
 * contents are only sent when the browser felt like saving them is the one
 * failure this cannot have: the reader typed an instruction, watched it sit
 * there, and would have no way to tell it was being dropped.
 */
let chatInstructions = '';

const readInstructions = (): string => chatInstructions;

function loadInstructions(): void {
  try {
    chatInstructions = (localStorage.getItem(CHAT_INSTRUCTIONS_KEY) ?? '').slice(0, CHAT_INSTRUCTIONS_LIMIT);
  } catch {
    chatInstructions = '';
  }
}

/**
 * Moves whatever the previous version left in this browser into the database,
 * once.
 *
 * The local copy is the only copy, so the key is removed only after every
 * conversation in it has been accepted. A move that fails part way leaves it
 * alone and runs again next time; the upsert is by id, so the ones that already
 * landed are written over themselves rather than duplicated.
 */
async function migrateLocalHistory(): Promise<void> {
  let stored: Conversation[] = [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(CHAT_KEY) ?? '[]');
    stored = Array.isArray(raw) ? (raw as Conversation[]) : [];
  } catch {
    return; // no storage, or a shape from a version older than this one
  }

  const worth = stored.filter((c) => c && typeof c.id === 'string' && Array.isArray(c.turns) && c.turns.length);
  if (!worth.length) {
    try {
      localStorage.removeItem(CHAT_KEY);
    } catch {
      // Nothing was stored in the first place.
    }
    return;
  }

  for (const chat of worth) {
    await api(CHATS_URL, {
      method: 'PUT',
      body: JSON.stringify({
        chat: {
          id: chat.id,
          title: chat.title || 'Moved conversation',
          at: chat.at || Date.now(),
          turns: chat.turns,
        },
      }),
    });
  }

  try {
    localStorage.removeItem(CHAT_KEY);
  } catch {
    // It will be sent again next time, and an upsert by id costs nothing.
  }
  toast(`${worth.length} conversation${worth.length === 1 ? '' : 's'} moved into the database.`);
}

/** The instructions box: filled from storage, and saved back as it is typed. Called by `initAssistant`. */
function initInstructions(): void {
  /* Saved as it is typed rather than behind a button. There is nothing to
     validate and nothing to publish, and a box that silently keeps a draft it
     never sends is the one failure this cannot have. */
  const instructions = $<HTMLTextAreaElement>('[data-chat-instructions]');
  loadInstructions();
  instructions.value = chatInstructions;

  instructions.addEventListener('input', () => {
    chatInstructions = instructions.value.slice(0, CHAT_INSTRUCTIONS_LIMIT).trim();
    try {
      if (chatInstructions) localStorage.setItem(CHAT_INSTRUCTIONS_KEY, chatInstructions);
      else localStorage.removeItem(CHAT_INSTRUCTIONS_KEY);
    } catch {
      // Private browsing, or the quota. This turn still carries it; the next
      // session starts empty, which is the honest outcome of storage refusing.
    }
  });
}

/** Sign out: drops the instructions from storage and from the box. Called by `forgetChats`. */
function forgetInstructions(): void {
  try {
    localStorage.removeItem(CHAT_INSTRUCTIONS_KEY);
  } catch {
    // Nothing was stored in the first place.
  }

  chatInstructions = '';
  const instructions = document.querySelector<HTMLTextAreaElement>('[data-chat-instructions]');
  if (instructions) instructions.value = '';
}
