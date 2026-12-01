/**
 * The side panel's chat.
 *
 * The assistant itself lives on the server — this is a client for
 * `POST /api/admin/chat`, the same route the dashboard's Assistant panel talks
 * to. Nothing about the model, the tools or the record is decided here.
 *
 * ## Why the panel is worth having at all
 *
 * The assistant's browser tools drive THIS browser through the command queue.
 * Asking it something about the page you are looking at, from the dashboard,
 * means leaving that page. In the side panel the question and its subject are
 * on screen together, which is the whole point: read this advert, tell me what
 * it wants, save it.
 *
 * ## What it may do, and what it may not
 *
 * It authenticates with the device secret this browser was paired with, not the
 * dashboard password. The server gives that credential a narrower assistant —
 * the public content and the job/application/capture pipeline, and no way to
 * propose an edit or a deletion. So this file renders one kind of approval
 * card, for browser steps, and there is deliberately no code here that saves
 * anything. @see `PANEL_RESOURCES` in `api/admin/chat.ts`.
 *
 * Conversations are kept in the server's database through `/api/admin/chats`,
 * and the panel reopens on the last one (only its id is stored here). What the
 * assistant read is therefore in that database, so every row in the list has a
 * delete and there is a Clear all under them.
 *
 * A picked selection rides along with the next question as ordinary message
 * text. That is deliberate: the server learns nothing new, there is no second
 * wire format, and the selector stays in the transcript for later turns to
 * refer back to. @see `pick.js`.
 */

import { selectionMessage, selectionSummary } from './pick.js';

const el = (id) => document.getElementById(id);

/** Set by `initChat`, so the status line has one owner rather than two. */
let say = () => {};

/** Re-reads whether the server is there. Owned by the panel; called after a turn. */
let recheck = () => {};

/* -------------------------------------------------------------------------- */
/* pure bits                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Pulls whole server-sent events out of a buffer, and hands back what could not
 * be framed yet.
 *
 * The same rule as `sseFrames` in the server's `lib/chat.ts`, and it has to be:
 * both ends are reading a socket, where the split between one read and the next
 * falls wherever it falls. A frame ends at a blank line; everything after the
 * last one is incomplete and is prepended to the next chunk.
 */
export function sseFrames(buffer) {
  const clean = buffer.replace(/\r/g, '');
  const events = [];

  let rest = clean;
  for (let cut = rest.indexOf('\n\n'); cut >= 0; cut = rest.indexOf('\n\n')) {
    const block = rest.slice(0, cut);
    rest = rest.slice(cut + 2);

    const line = block.split('\n').find((l) => l.startsWith('data:'));
    const payload = line?.slice(5).trim();
    if (payload) events.push(payload);
  }
  return { events, rest };
}

/**
 * The href of a link span, or '' for anything that must not become one.
 *
 * Only `http:` and `https:` survive. Everything rendered here started as model
 * output about pages other people wrote, so `javascript:` and `data:` are not
 * hypothetical — they are the obvious thing to put in an advert that hopes to be
 * summarised into somebody's panel. Pure and exported; tested.
 */
export function safeHref(raw) {
  try {
    const url = new URL(String(raw ?? '').trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

/**
 * Splits one line into runs of plain text, code, bold and links.
 *
 * Not a markdown parser and not trying to be. The assistant is asked for
 * backticks around a field name or an id and asterisks around a label, and those
 * two are most of what turns up mid-sentence. Anything else is left as the
 * characters that were written, which is a better failure than a half parser
 * eating them.
 *
 * Links are the exception worth making, and were the sharpest thing missing: an
 * assistant whose whole job is reading job adverts answers with addresses, and
 * every one of them used to arrive as dead text to be selected and pasted by
 * hand. Both spellings are recognised — `[text](url)` and a bare address — and
 * an address that is not http or https is left as text. @see `safeHref`.
 *
 * Exported for `test-match.mjs`: it is a splitter over untrusted model output,
 * and the failure mode of getting it wrong quietly is a lost sentence.
 */
export function inlineSpans(text) {
  const spans = [];
  /* The bare-address branch must END on something that is not punctuation, so
     that "see https://example.com." is a link and a full stop rather than a
     link to a hostname with a stop glued on it. Doing it in the pattern rather
     than trimming afterwards keeps the match and the span the same span of
     characters, which is what lets the loop below stay a plain scan. */
  const pattern =
    /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]])/g;

  let at = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > at) spans.push({ type: 'text', text: text.slice(at, match.index) });

    if (match[1] !== undefined) {
      spans.push({ type: 'code', text: match[1] });
    } else if (match[2] !== undefined) {
      spans.push({ type: 'strong', text: match[2] });
    } else {
      /* A labelled link keeps its label; a bare one shows the address. Either
         way an href that does not survive `safeHref` degrades to the characters
         that were written rather than disappearing. */
      const href = safeHref(match[4] ?? match[5]);
      spans.push(href ? { type: 'link', text: match[3] ?? match[5], href } : { type: 'text', text: match[0] });
    }

    at = match.index + match[0].length;
  }
  if (at < text.length) spans.push({ type: 'text', text: text.slice(at) });
  return spans;
}

/* -------------------------------------------------------------------------- */
/* rendering                                                                   */
/* -------------------------------------------------------------------------- */

function node(tag, className, text) {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}

/** One line, with its inline runs. Built as nodes — never as HTML. */
function line(tag, text) {
  const made = node(tag);
  for (const span of inlineSpans(text)) {
    if (span.type === 'text') {
      made.append(span.text);
      continue;
    }
    if (span.type === 'link') {
      const link = node('a', null, span.text);
      link.href = span.href;
      link.target = '_blank';
      /* The panel is an extension page holding a device secret. A new tab that
         could reach back through `window.opener` is a hole in that for no gain,
         and `noreferrer` keeps the panel's own URL out of the site's logs. */
      link.rel = 'noopener noreferrer';
      link.title = span.href;
      made.append(link);
      /* The words are the model's, quoting pages other people wrote, so the
         address is shown beside them before it can be clicked. */
      if (span.href !== span.text && span.href !== `${span.text}/`) made.append(` (${span.href})`);
      continue;
    }
    made.append(node(span.type === 'code' ? 'code' : 'strong', null, span.text));
  }
  return made;
}

/**
 * The assistant's answer, as the small subset of markdown it is asked for:
 * fenced blocks, bulleted lines, and paragraphs.
 *
 * `textContent` everywhere. The model reports on job adverts and scraped pages
 * written by other people, so its output is untrusted text, and rendering it as
 * markup would be the injection this whole design exists to avoid.
 */
function markdown(text) {
  const holder = node('div', 'md');

  String(text)
    .split('```')
    .forEach((chunk, index) => {
      // Odd chunks are the ones between fences.
      if (index % 2) {
        holder.append(node('pre', null, chunk.replace(/^\w*\n/, '').replace(/\n$/, '')));
        return;
      }

      /* Numbered lines used to fall through to the paragraph branch, so "1. open
         the advert / 2. check the fit" arrived as three unrelated sentences with
         their numbers intact — which is exactly the shape of answer this
         assistant gives most often. `start` is read off the first item so a list
         beginning at 3 still says 3. */
      let list = null;
      let ordered = false;

      for (const raw of chunk.split('\n')) {
        const bullet = raw.match(/^\s*[-*]\s+(.*)$/);
        const numbered = bullet ? null : raw.match(/^\s*(\d{1,3})[.)]\s+(.*)$/);

        if (bullet || numbered) {
          const wants = Boolean(numbered);
          if (!list || ordered !== wants) {
            list = node(wants ? 'ol' : 'ul');
            if (wants) list.start = Number(numbered[1]);
            ordered = wants;
            holder.append(list);
          }
          list.append(line('li', bullet ? bullet[1] : numbered[2]));
          continue;
        }

        list = null;
        if (raw.trim()) holder.append(line('p', raw));
      }
    });

  return holder;
}

function bubble(role, text) {
  const made = node('div', `bubble ${role}`);
  made.append(role === 'model' ? markdown(text) : node('p', null, text));
  return made;
}

/**
 * Copy, on an answer.
 *
 * Attached after the answer has finished rather than built into the bubble: a
 * streamed bubble has its children replaced on every token, which would take
 * the button with them. So this is called in exactly the two places an answer
 * is complete — the end of a turn, and a redraw of a stored one.
 */
function addCopy(bubbleEl, text) {
  const copy = node('button', 'copy', 'Copy');
  copy.type = 'button';
  copy.title = 'Copy this answer';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = 'Copied';
      setTimeout(() => (copy.textContent = 'Copy'), 1500);
    } catch (error) {
      say(`Could not reach the clipboard. ${error.message}`, true);
    }
  });
  bubbleEl.append(copy);
}

/**
 * A screenshot the assistant took, thumbnailed, full width on click.
 *
 * Shown rather than named. "Took a screenshot" tells the reader nothing about
 * what the assistant is now looking at, and a screenshot is the one tool result
 * where the result itself is the explanation — particularly when the answer that
 * follows is about something the text extractor cannot see.
 */
function shotThumb(dataUrl) {
  const img = document.createElement('img');
  img.className = 'shot';
  img.src = dataUrl;
  img.alt = 'What the assistant saw on the page';
  img.title = 'Click to enlarge';
  img.addEventListener('click', () => img.classList.toggle('big'));
  return img;
}

/**
 * What a tool call is doing, in the words of what was asked for.
 *
 * The same function as `describeTool` in the server's `lib/chat.ts`, and it has
 * to be: the two surfaces show the same run of the same route, and a reader
 * moving between them should meet the same verbs. This is a separate unpacked
 * bundle with no path to that file, the arrangement `sseFrames` is already in.
 * Change one, change the other.
 */
/**
 * The pipeline's roles, as the person doing the work rather than the route
 * behind it. Mirrors `ROLE_AGENTS` in the server's `lib/chat.ts`.
 *
 * The panel is not offered `run_role`, so these are only ever drawn from a
 * stored conversation, or from a server that has widened what this caller may
 * do. Naming them anyway costs three lines and stops the row reading as
 * `run_role` if either happens.
 */
const ROLE_AGENTS = {
  assess: { name: 'Assessor', doing: 'reading the advert against the whole record' },
  draft: { name: 'Writer', doing: 'tailoring the document to this advert' },
  critique: { name: 'Recruiter', doing: 'reading the draft the way a recruiter would' },
};

export function describeTool(name, args = {}) {
  const at = (value) => String(value ?? '').slice(0, 200);
  const join = (...parts) => parts.filter(Boolean).join(' · ');

  switch (name) {
    case 'read_data':
      return { verb: 'Read', what: join(at(args.resource) || 'the record', at(args.path)), icon: 'read' };
    case 'fetch_url':
      return { verb: 'Fetch', what: at(args.url), icon: 'net' };
    case 'browser_open':
      return { verb: 'Open', what: at(args.url), icon: 'browser' };
    case 'browser_read':
      return args.save
        ? { verb: 'Capture', what: 'storing this page', icon: 'save' }
        : { verb: 'Read page', what: at(args.selector) || 'the main content', icon: 'browser' };
    case 'browser_look':
      return { verb: 'Look', what: 'a picture of the page', icon: 'camera' };
    case 'browser_scroll':
      return { verb: 'Scroll', what: at(args.selector) || 'down a screenful', icon: 'scroll' };
    case 'check_fit':
      return { verb: 'Measure', what: at(args.jobId) || 'the advert against the record', icon: 'gauge' };
    /* Named, not numbered: whoever did the work signs it. */
    case 'run_role': {
      const agent = ROLE_AGENTS[String(args.role ?? '')];
      const subject = at(args.jobId) || at(args.applicationId);
      return agent
        ? { verb: agent.name, what: join(agent.doing, subject), icon: 'spark' }
        : { verb: 'Run', what: join(at(args.role), subject), icon: 'spark' };
    }
    case 'propose_edit':
      return { verb: 'Draft edit', what: at(args.resource), icon: 'edit' };
    case 'propose_delete':
      return { verb: 'Draft removal', what: join(at(args.resource), at(args.id)), icon: 'trash' };
    case 'propose_job':
      return { verb: 'Draft advert', what: at(args.title), icon: 'job' };
    case 'propose_browser':
      return { verb: 'Plan steps', what: `${args?.steps?.length ?? 0} on this page`, icon: 'act' };
    case 'approved_steps':
      return { verb: 'Act', what: `${args?.steps?.length ?? 0} steps in this browser`, icon: 'act' };
    case 'ask_user':
      return { verb: 'Ask', what: at(args.question), icon: 'ask' };
    default:
      return { verb: name, what: '', icon: 'read' };
  }
}

/** 14:22:07. The clock, not the calendar: these rows are minutes old. */
const clockOf = (at) =>
  new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * How much of a tool result is kept in the transcript.
 *
 * A `browser_read` comes back with a whole page in it, and twenty of those in
 * `chrome.storage.local` is the quota. What the row is for is "did that work,
 * and what did it get" — the first screenful answers both.
 */
const DETAIL_CAP = 2_000;

/**
 * One thing the assistant did, as a row.
 *
 * The same anatomy as the Activity list above the transcript, down to the class
 * names: icon, verb, target, outcome, when. Two lists of things done to this
 * browser that looked nothing alike was one list too many, and the columns are
 * what make either of them scannable.
 *
 * Tolerates the older stored shape, which carried a `label` and no clock. A
 * stored conversation is not worth a migration, and not worth discarding.
 */
function activityRow(step) {
  const said = step.name ? describeTool(step.name, step.args) : { verb: step.label ?? '', what: '', icon: 'read' };
  const state = step.state === 'running' ? 'running' : step.state === 'fail' ? 'fail' : 'ok';

  const row = node('li', `act ${state}`);
  row.append(iconEl(`i-${said.icon}`), node('span', 'verb', said.verb));
  row.append(node('span', 'what', step.error ? `${said.what}: ${step.error}` : said.what));

  row.append(state === 'running' ? node('span', 'mark', '…') : iconEl(state === 'ok' ? 'i-check' : 'i-cross', 'mark'));

  if (step.ms) row.append(node('span', 'when', `${(step.ms / 1000).toFixed(1)}s`));
  if (step.at) row.append(node('span', 'when', clockOf(step.at)));

  /* What came back, one press away. A row that says only that a read happened
     cannot answer the question straight after it: what did it get. */
  if (step.detail) {
    const fold = node('details', 'got');
    fold.append(node('summary', null, 'What came back'), node('pre', null, step.detail));
    row.append(fold);
  }
  return row;
}

/* -------------------------------------------------------------------------- */
/* state                                                                       */
/* -------------------------------------------------------------------------- */

/** The conversation as the server sees it: plain text, no tools, no proposals. */
let turns = [];
let busy = false;
let abort = null;

/** Which stored conversation `turns` is. Null only before `initChat`. */
let chatId = null;

/** What the user last pointed at, or null. Mirrors `chrome.storage.session`. */
let selection = null;

const log = () => el('chatLog');

/**
 * Follow the transcript only while the reader is already at the bottom.
 *
 * A streamed answer rewrites its bubble on every token, and pinning the
 * scrollbar each time yanked the view away from anyone who had scrolled up to
 * re-read the paragraph the answer was about. Scrolled up means reading; leave
 * it alone until they come back down.
 */
function stick(mutate, force = false) {
  const pinned = force || log().scrollHeight - log().scrollTop - log().clientHeight < 40;
  mutate();
  if (pinned) log().scrollTop = log().scrollHeight;
}

function scroll(added, force = false) {
  stick(() => log().append(added), force);
}

/* -------------------------------------------------------------------------- */
/* the conversation store                                                      */
/* -------------------------------------------------------------------------- */

/**
 * History lives on the server, behind `/api/admin/chats`.
 *
 * It used to live in `chrome.storage.local`, which meant a history per profile
 * per machine: this panel and the dashboard could not see each other's work,
 * and a reinstalled extension started blank. The route stores a paired browser's
 * conversations under that pairing and nothing else, so what this panel can read
 * is still only what this panel wrote. @see `models/chat.ts` on the server.
 *
 * The part worth knowing is that a save is a request now, and requests fail. A
 * finished turn is never held up waiting for one, but a failed one stops the
 * panel where it stopped rather than letting more be typed on top of turns that
 * are going nowhere. @see `raiseFault`.
 */

/** Turns kept per conversation. The server reads the same last 20, so a
    conversation that scrolls past this is already only sending its tail. */
const TURN_CAP = 20;

/** The history list, as the server last described it. Rows, not transcripts. */
let chats = [];

/**
 * How many turns of the conversation on screen the server has.
 *
 * The index a failed save outlines from, and what lets the panel say "these
 * three" rather than "something did not save".
 */
let savedUpTo = 0;

/** What a failed save left behind, or null. @see `paintFault`. */
let fault = null;

/** Set while the history itself could not be read. Nothing can be asked until it can. */
let stalled = '';

/** The newest state waiting to be written, and the one writer that writes it. */
let queuedSave = null;
let flushing = false;

/**
 * The paired server and the secret to reach it with.
 *
 * The same two values `exchange` sends the question with. Read per call rather
 * than held, because pairing again while the panel is open changes both.
 */
async function paired() {
  const { server, deviceSecret } = await chrome.storage.local.get(['server', 'deviceSecret']);
  if (!server || !deviceSecret) {
    throw new Error('This browser is not paired with a dashboard yet, so there is nowhere to keep conversations.');
  }
  return { server, deviceSecret };
}

/**
 * One request to the history route.
 *
 * `credentials: 'omit'` for the same reason the question itself omits them: a
 * session cookie riding on top of the bearer is the combination the server's
 * `sameOriginOk` reads as a cross-site attempt, and this panel often runs in a
 * browser that is signed in to the dashboard as well.
 */
async function history(path, init = {}) {
  const { server, deviceSecret } = await paired();
  let response;

  try {
    response = await fetch(`${server}/api/admin/chats${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceSecret}` },
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch (error) {
    /* `fetch` rejects with the same TypeError for every network-layer failure,
       so name the candidates rather than passing "Failed to fetch" to somebody
       who then has to guess which one it was. */
    throw new Error(
      `Could not reach ${server}/api/admin/chats. ${error.message}. Either nothing is listening there, its certificate was rejected, or the address stored here is not the one you are running.`,
    );
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) throw new Error(body?.error ?? `The server answered ${response.status}.`);
  return body;
}

/**
 * The first thing asked, which is what somebody scanning the list looks for.
 *
 * Exported, with `ago`, for `test-match.mjs`: between them they are every word
 * of the history list, over a transcript whose first turn may be a picked
 * selection, a chip, or a pasted advert with no first line at all.
 */
export function titleOf(list) {
  const first = list.find((turn) => turn.role === 'user');
  const text = (first?.shown ?? first?.text ?? 'Untitled').split('\n')[0].trim();
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/**
 * The transcript as the server should see it.
 *
 * Two jobs, both of which are about the difference between what is worth
 * KEEPING and what is worth SENDING.
 *
 * Notes — what the tools did, what was proposed, what was approved — are kept so
 * that reopening a conversation shows what this browser was actually made to do,
 * which for a thing that clicks buttons on your behalf is the part most worth
 * having. They are not sent: the model already knows, it said it.
 *
 * Consecutive same-role turns are joined. A stopped or failed turn leaves its
 * question in the transcript with nothing after it, so the next question used to
 * arrive as a second user message in a row — which no model handles as well as
 * one message saying both things, and some reject outright.
 *
 * Exported for `test-match.mjs`: it decides what leaves the browser.
 */
export function wireTurns(list) {
  const out = [];
  for (const turn of list) {
    if (turn.role !== 'user' && turn.role !== 'model') continue;
    const last = out[out.length - 1];
    if (last?.role === turn.role) last.text += `\n\n${turn.text}`;
    else out.push({ role: turn.role, text: turn.text });
  }
  return out;
}

/**
 * Hands the conversation to the writer and returns immediately.
 *
 * `draft` marks a save made while an answer is still arriving. Those are a
 * bonus: the turn is not over, the end-of-turn save will carry the same text,
 * and a failed one is worth retrying rather than announcing. Only the save at
 * the end of a turn raises a fault, which is also what keeps the fault from
 * redrawing the transcript out from under a streaming answer.
 */
function save(draft = false) {
  // An empty conversation is not one. Pressing New chat twice leaves one row.
  if (!turns.length) return;
  queuedSave = {
    id: chatId,
    at: Date.now(),
    title: titleOf(turns),
    turns: turns.slice(-TURN_CAP),
    upTo: turns.length,
    draft,
  };
  void flush();
}

/** One writer, so two saves of the same conversation cannot land out of order. */
async function flush(force = false) {
  if (flushing || (fault && !force)) return;
  flushing = true;

  try {
    while (queuedSave) {
      const entry = queuedSave;
      queuedSave = null;

      try {
        await history('', {
          method: 'PUT',
          body: JSON.stringify({ chat: { id: entry.id, title: entry.title, at: entry.at, turns: entry.turns } }),
        });
        if (entry.id === chatId) savedUpTo = Math.max(savedUpTo, entry.upTo);
        noteSaved(entry);
      } catch (error) {
        /* Kept, so Try again resends this rather than whatever the conversation
           has become since. The upsert is by id, so a resend of one that did in
           fact land is written over itself rather than duplicated. */
        queuedSave = queuedSave ?? entry;
        if (!entry.draft) raiseFault(entry, error);
        return;
      }
    }
    clearFault();
  } finally {
    flushing = false;
  }
}

/** Keeps the history list agreeing with what was just written to it. */
function noteSaved(entry) {
  chats = [{ id: entry.id, title: entry.title, at: entry.at }, ...chats.filter((chat) => chat.id !== entry.id)];
}

/**
 * How often an answer still being written is committed.
 *
 * Longer than it was. This used to be a write to local storage and is now a
 * request carrying the whole transcript, so a second and a half would put
 * twenty of those behind one long answer to save the same paragraph twenty
 * times. Four seconds is still less than anyone spends deciding to close a
 * panel.
 */
const DRAFT_EVERY_MS = 4_000;

let drafting = 0;

/**
 * Saves an answer while it is still arriving.
 *
 * Closing the side panel destroys its document, which aborts the request the
 * answer is coming down — so an answer that took twenty seconds and was
 * interrupted at nineteen used to leave the question sitting there with nothing
 * under it, and no way to tell whether it had ever been asked. What had arrived
 * is now on disk, and comes back marked as unfinished.
 *
 * Throttled, because the alternative is a storage write per token.
 *
 * ponytail: this keeps the TEXT, not the TURN — the request itself still dies
 * with the panel. Surviving that means running the turn in the service worker
 * and streaming it to the panel over a port, which is a real refactor and, in
 * MV3, still not a guarantee: a worker with an in-flight fetch and no connected
 * port is not reliably kept alive either. Worth doing only if "the answer
 * finished while I was away" turns out to matter more than "I did not lose what
 * it had said".
 */
function saveDraft() {
  if (Date.now() < drafting) return;
  drafting = Date.now() + DRAFT_EVERY_MS;
  save(true);
}

/** Clears the board. Nothing is lost, the old conversation is already stored. */
function startChat() {
  abort?.abort();
  chatId = crypto.randomUUID();
  turns = [];
  savedUpTo = 0;
  /* Which conversation is open is this panel's own business rather than
     history, so it stays local. It is a scroll position, not a transcript. */
  chrome.storage.local.set({ chatId }).catch(() => {});
  redraw();
}

/**
 * Puts a stored conversation on screen, fetching its transcript.
 *
 * The list arrives as titles and dates, so opening one is a second request.
 * Twenty transcripts downloaded every time this panel opens, to draw twenty
 * lines of text, is what that split avoids.
 */
async function openChat(id) {
  if (busy) {
    say('Still answering. Press Stop first.');
    return;
  }
  if (fault) {
    say('The conversation on screen is not saved. Deal with that before opening another.', true);
    return;
  }

  showHistory(false);
  log().replaceChildren(node('p', 'empty-chat', 'Loading this conversation…'));

  let chat;
  try {
    chat = (await history(`?id=${encodeURIComponent(id)}`)).chat;
  } catch (error) {
    log().replaceChildren(bubble('error', `That conversation could not be loaded. ${error.message}`));
    log().append(tryAgainRow(() => openChat(id)));
    return;
  }

  chatId = chat.id;
  turns = chat.turns ?? [];
  savedUpTo = turns.length;
  await chrome.storage.local.set({ chatId }).catch(() => {});
  redraw();
  el('ask').focus();
}

async function deleteChat(id) {
  try {
    await history(`?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (error) {
    say(`That conversation could not be deleted. ${error.message}`, true);
    return;
  }

  chats = chats.filter((chat) => chat.id !== id);
  if (queuedSave?.id === id) queuedSave = null;

  // Deleting the one on screen leaves the screen showing something that is no
  // longer anywhere. Start clean rather than let it be re-saved on the next turn.
  if (id === chatId) {
    clearFault();
    startChat();
  }
  await renderHistory();
}

/* --- a save that did not happen -------------------------------------------- */

function raiseFault(entry, error) {
  fault = {
    id: entry.id,
    title: entry.title,
    from: entry.id === chatId ? savedUpTo : 0,
    message: error.message,
  };
  paintFault();
  syncSend();
}

function clearFault() {
  if (!fault) return;
  fault = null;
  for (const marked of log().querySelectorAll('.unsaved')) marked.classList.remove('unsaved');
  el('fault')?.remove();
  syncSend();
}

/**
 * Draws the stop: the turns the server has not got, outlined, and one row
 * saying so.
 *
 * Called again after `redraw`, which clears the log and takes both halves of
 * this with it.
 */
function paintFault() {
  el('fault')?.remove();
  if (!fault) return;

  const mine = fault.id === chatId;
  if (mine) {
    for (const drawn of log().querySelectorAll('[data-turn]')) {
      if (Number(drawn.dataset.turn) >= fault.from) drawn.classList.add('unsaved');
    }
  }

  const row = node('div', 'fault');
  row.id = 'fault';
  row.setAttribute('role', 'alert');
  row.append(
    node(
      'p',
      null,
      mine
        ? 'This conversation is not saved. The outlined turns are only in this panel, so nothing more can be asked until they are stored or thrown away.'
        : `The conversation "${fault.title}" could not be saved, so the panel has stopped.`,
    ),
    node('p', 'why', fault.message),
  );

  const retry = node('button', 'ghost', 'Try saving again');
  retry.type = 'button';
  retry.addEventListener('click', () => {
    retry.disabled = true;
    retry.textContent = 'Saving…';
    void flush(true);
  });
  row.append(retry);

  scroll(row);
}

/** One button on its own row. The shape a failed read settles into. */
function tryAgainRow(onClick) {
  const row = node('div', 'fault');
  const button = node('button', 'ghost', 'Try again');
  button.type = 'button';
  button.addEventListener('click', onClick);
  row.append(button);
  return row;
}

/* --- the list ------------------------------------------------------------- */

function iconEl(name, className) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  if (className) svg.setAttribute('class', className);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}

/** Coarse on purpose: which conversation this was, not when precisely. */
export function ago(at) {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/**
 * The list, re-read from the server each time it is opened.
 *
 * One small request for twenty titles. It is also the only thing that notices a
 * conversation deleted from the dashboard, or had on another machine, which is
 * the whole point of the history being somewhere other than this browser.
 */
async function renderHistory() {
  const holder = el('historyList');
  holder.replaceChildren(node('p', 'empty-chat', 'Loading…'));

  try {
    chats = (await history('')).chats ?? [];
    stalled = '';
  } catch (error) {
    stalled = error.message;
    syncSend();
    holder.replaceChildren(bubble('error', `Your conversations could not be read. ${error.message}`));
    holder.append(tryAgainRow(() => renderHistory()));
    return;
  }

  syncSend();
  holder.replaceChildren();

  if (!chats.length) {
    holder.append(node('p', 'empty-chat', 'Nothing earlier yet. Conversations land here as you have them.'));
    return;
  }

  for (const chat of chats) {
    const row = node('div', `history-row${chat.id === chatId ? ' current' : ''}`);

    const open = node('button', 'open');
    open.type = 'button';
    open.append(node('span', 'what', chat.title), node('span', 'when', ago(chat.at)));
    open.title = chat.title;
    open.addEventListener('click', () => openChat(chat.id));

    const drop = node('button', 'drop');
    drop.type = 'button';
    drop.title = 'Delete this conversation';
    drop.append(iconEl('i-cross'));
    drop.addEventListener('click', () => deleteChat(chat.id));

    row.append(open, drop);
    holder.append(row);
  }

  /* Two presses rather than a `confirm()`: this deletes everything, and a side
     panel is a place where one stray click is cheap to make.

     The arming EXPIRES, which it did not use to. A button that stays armed
     until the list is redrawn turns "I clicked that by accident and wandered
     off" into a delete-everything the next time the same spot is clicked, which
     is a worse trap than the one the two presses were guarding against. Four
     seconds is long enough to mean it and short enough not to outlive the
     intent. */
  const clear = node('button', 'ghost clear', 'Clear all');
  clear.type = 'button';
  let armedUntil = 0;
  let disarm;
  clear.addEventListener('click', async () => {
    if (Date.now() > armedUntil) {
      armedUntil = Date.now() + 4_000;
      clear.textContent = 'Delete all of them?';
      clearTimeout(disarm);
      disarm = setTimeout(() => {
        armedUntil = 0;
        clear.textContent = 'Clear all';
      }, 4_000);
      return;
    }
    clearTimeout(disarm);
    try {
      await history('?all=1', { method: 'DELETE' });
    } catch (error) {
      say(`They could not be deleted. ${error.message}`, true);
      return;
    }
    chats = [];
    queuedSave = null;
    clearFault();
    startChat();
    await renderHistory();
  });
  holder.append(clear);
}

/** The list and the transcript share the one growing slot. */
function showHistory(on) {
  el('historyList').hidden = !on;
  el('chatLog').hidden = on;
  el('history').setAttribute('aria-expanded', String(on));
  if (on) renderHistory();
}

function emptyState() {
  const holder = node('div', 'empty-chat');
  holder.append(node('p', null, 'Ask about the page in front of you, or about what the site says.'));

  for (const text of [
    'What is this page asking for?',
    'Fill this form in with my details',
    'Save this page as a capture',
    'What is in the job inbox?',
  ]) {
    const chip = node('button', 'chip', text);
    chip.type = 'button';
    chip.addEventListener('click', () => ask(text));
    holder.append(chip);
  }
  return holder;
}

/**
 * A list of tool rows, from stored state rather than from the stream.
 *
 * The same markup the live stream builds, so a reopened conversation and a
 * running one look alike. @see the `tool` branch in `exchange`.
 */
function toolList(items) {
  const holder = node('ul', 'tools');
  for (const item of items ?? []) holder.append(activityRow(item));
  return holder;
}

/** One stored note: what the tools did, or what was proposed and decided. */
function noteNode(turn) {
  if (turn.kind === 'tools') return toolList(turn.items);
  if (turn.kind !== 'proposal') return null;
  /* `||`: an unanswered proposal is stored with `settled: ''`, and a restored
     card must not come back with a live Run button. */
  return proposalCard(turn.proposal, turn.settled || 'Left unanswered.');
}

function redraw() {
  log().replaceChildren();
  el('newChat').disabled = !turns.length;
  if (!turns.length) {
    log().append(emptyState());
    return;
  }
  /* `shown` is the question without the selection block bolted onto it. The
     model needs the whole thing; the reader wrote one line and should see one
     line. */
  turns.forEach((turn, index) => {
    if (turn.role === 'note') {
      const made = noteNode(turn);
      if (!made) return;
      made.dataset.turn = String(index);
      log().append(made);
      return;
    }
    const made = bubble(turn.role === 'model' ? 'model' : 'user', turn.shown ?? turn.text);
    if (turn.role === 'model') {
      addCopy(made, turn.text);
      /* Said plainly rather than left to be noticed. An answer that stops
         mid-sentence reads as an answer, and acting on half of one is worse
         than knowing there was more. */
      if (turn.partial) made.append(node('p', 'cut', 'This answer was cut off before it finished.'));
    }
    made.dataset.turn = String(index);
    log().append(made);
  });

  /* A redraw clears the log, and the outline over the unsaved turns with it. */
  paintFault();
  log().scrollTop = log().scrollHeight;
}

/* -------------------------------------------------------------------------- */
/* the picked selection                                                        */
/* -------------------------------------------------------------------------- */

function renderSelection() {
  el('selection').hidden = !selection;
  el('selectionText').textContent = selection ? selectionSummary(selection) : '';
  el('selectionText').title = selection?.selector ?? '';
  // A picked element is on its own enough to ask about.
  syncSend();
}

async function dropSelection() {
  selection = null;
  renderSelection();
  await chrome.storage.session.remove('selection').catch(() => {});
}

/**
 * Hands the picker to the tab in front of the user.
 *
 * Run in the background worker rather than here, so the button and the keyboard
 * shortcut are one implementation, and so a successful pick points the command
 * queue at the same tab. @see `pick.js`.
 */
async function pick() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return;

  el('pick').disabled = true;
  say('Click something on the page. Esc to cancel.');
  try {
    const result = await chrome.runtime.sendMessage({ type: 'pick', tabId: tab.id });
    say(result?.message ?? 'The picker did not answer.', !result?.ok);
  } catch (error) {
    say(`Could not reach the background worker. ${error.message}`, true);
  } finally {
    el('pick').disabled = false;
  }
}

/**
 * Outlines the element a proposed step names, in the page itself.
 *
 * A CSS selector or a ref is not something a person can check by reading it, so
 * "approve these steps" was being asked of somebody with no way to see what the
 * steps pointed at. Hovering a step draws a box round it in the tab the queue is
 * pointed at; an empty selector clears it.
 *
 * Fire and forget, and deliberately: this is a hover, the page may have moved
 * on, and a failure to draw a box is not worth a message on screen.
 */
function showTarget(selector) {
  chrome.runtime.sendMessage({ type: 'highlight', selector }).catch(() => {});
}

/* -------------------------------------------------------------------------- */
/* one exchange                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Send and Stop are the same slot, not two buttons side by side — only one of
 * them is ever the thing to press. The box itself stays enabled: an answer can
 * take twenty seconds, and losing the ability to draft the next question for
 * all of it is a worse trade than the silent Enter it costs.
 */
function composerBusy(on) {
  busy = on;
  el('send').hidden = on;
  el('stop').hidden = !on;
  el('pick').disabled = on;
  /* The transcript is an aria-live log and a streamed answer rewrites its
     bubble on every token, so a screen reader was re-reading the whole answer
     from the top a hundred times over. `aria-busy` is the flag for exactly
     this: hold the announcement until the answer has finished arriving. */
  log().setAttribute('aria-busy', String(on));
  syncSend();
}

/**
 * Nothing to send, or nothing that can be sent yet.
 *
 * A save that failed and a history that would not load both close the box, for
 * the same reason: another question is another turn nothing is keeping.
 */
function syncSend() {
  const stopped = Boolean(fault) || Boolean(stalled);
  el('send').disabled = busy || stopped || !(el('ask').value.trim() || selection);
  el('ask').disabled = stopped;
}

/**
 * Points the command queue at the tab the user is looking at.
 *
 * A checkbox rather than a rule, because the two ways to use this panel
 * genuinely conflict: "answer about what I am looking at" wants the active tab
 * every turn, and "keep browsing that site for me" wants the tab the assistant
 * opened. A visible switch is smaller than a heuristic and is right more often.
 */
async function pointAtThisTab(pinned) {
  /* A pinned tab outranks the checkbox and the active tab both. Picking is an
     explicit act naming one tab; answering it against a different one is not a
     preference to honour.

     Passed in rather than read off `selection`, because `ask` drops the
     selection as it sends — synchronously, before this runs — and reading it
     here found null every time. */
  const tabId = pinned ?? selection?.tabId;
  if (tabId !== undefined) {
    await chrome.runtime.sendMessage({ type: 'adopt', tabId }).catch(() => {});
    return;
  }

  if (!el('followTab').checked) return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return;
  await chrome.runtime.sendMessage({ type: 'adopt', tabId: tab.id }).catch(() => {});
}

/**
 * The approval card for a proposed browser sequence. The only card there is.
 *
 * `settled` renders it read-only, with the decision printed under the steps —
 * which is how a reopened conversation shows what was approved. The steps stay
 * on screen either way: this is the record of what this browser was asked to do
 * to somebody else's page, and replacing it with the word "Approved" threw away
 * the only part worth keeping.
 *
 * `record` is the stored note, stamped in place so the decision survives the
 * panel being closed.
 */
function proposalCard(proposal, settled, record) {
  if (proposal.kind === 'ask') return askCard(proposal, settled, record);

  const card = node('div', 'proposal');
  card.append(
    node('span', 'placard', 'Proposed browser actions'),
    node('p', null, proposal.reason),
    node('p', 'where', proposal.url || '(no page reported yet)'),
  );

  const steps = node('ol');
  for (const [index, step] of proposal.steps.entries()) {
    /* Whatever the step carries, for every verb. `select` types into a combobox
       and `press` names a key, so a card showing text for `type` alone had the
       owner approving a value they never saw. */
    const carried = step.text ? ` -> "${step.text}"` : '';
    const item = node('li', null, `${index + 1}. ${step.action} ${step.selector}${carried}`);
    /* Hovering a step outlines the element it names, in the page itself. A
       selector is not something a person can check by reading it; the outline
       is. @see `showTarget`. */
    if (step.selector && !settled) {
      item.addEventListener('mouseenter', () => showTarget(step.selector));
      item.addEventListener('mouseleave', () => showTarget(''));
    }
    steps.append(item);
  }
  card.append(steps);

  if (settled) {
    card.append(node('p', 'settled', settled));
    return card;
  }

  const approve = node('button', 'primary', 'Run these steps');
  const decline = node('button', 'ghost', 'No');
  approve.type = 'button';
  decline.type = 'button';

  /* Both decisions check `busy` BEFORE announcing themselves. They used to
     print the outcome and then call `exchange`, which returns silently while a
     turn is in flight — so the card said it had been approved and nothing ran,
     and declining also pushed a turn that was never sent. */
  const settle = (word) => {
    showTarget('');
    if (record) record.settled = word;
    card.querySelector('.row')?.replaceWith(node('p', 'settled', word));
    save();
  };

  approve.addEventListener('click', () => {
    if (busy) {
      say('Still answering — press Stop first.');
      return;
    }
    settle('Approved. Running in this browser…');
    exchange(proposal.steps);
  });

  decline.addEventListener('click', () => {
    if (busy) {
      say('Still answering — press Stop first.');
      return;
    }
    settle('Declined.');
    turns.push({ role: 'user', text: 'I declined that. Do not repeat it unless I ask.' });
    save();
    exchange();
  });

  const row = node('div', 'row');
  row.dataset.waiting = 'steps';
  row.append(approve, decline);
  card.append(row);
  return card;
}

/**
 * A question from the assistant, with its answers as controls.
 *
 * The only card here that approves nothing: picking sends the answer as the
 * next question. Checkboxes when more than one may be chosen and radios when
 * one may, because those are the two things a browser already knows how to do,
 * keyboard and screen reader included, and a row of buttons that has to learn
 * "selected" is a worse version of both.
 *
 * Same shape and same words as the dashboard's card. @see `AskProposal`.
 */
function askCard(proposal, settled, record) {
  const card = node('div', 'proposal ask');
  card.append(node('span', 'placard', 'A question for you'), node('p', 'question', proposal.question));
  if (proposal.reason) card.append(node('p', null, proposal.reason));

  const name = `ask-${Math.random().toString(36).slice(2)}`;
  const inputs = [];

  const list = node('div', 'options');
  for (const option of proposal.options ?? []) {
    const label = node('label', 'option');
    const input = document.createElement('input');
    input.type = proposal.multi ? 'checkbox' : 'radio';
    input.name = name;
    input.value = option.label;
    input.disabled = Boolean(settled);
    inputs.push(input);

    const words = node('span');
    words.append(node('span', 'what', option.label));
    if (option.detail) words.append(node('span', 'detail', option.detail));

    label.append(input, words);
    list.append(label);
  }
  card.append(list);

  const other = document.createElement('input');
  other.type = 'text';
  other.placeholder = 'Something else…';
  other.className = 'other';
  other.disabled = Boolean(settled);
  if (proposal.other !== false) card.append(other);

  if (settled) {
    card.append(node('p', 'settled', settled));
    return card;
  }

  const answer = node('button', 'primary', 'Answer');
  const skip = node('button', 'ghost', 'Skip');
  answer.type = 'button';
  skip.type = 'button';

  const settle = (word) => {
    if (record) record.settled = word;
    for (const input of [...inputs, other]) input.disabled = true;
    card.querySelector('.row')?.replaceWith(node('p', 'settled', word));
    save();
  };

  answer.addEventListener('click', () => {
    if (busy) {
      say('Still answering — press Stop first.');
      return;
    }
    const picked = inputs.filter((input) => input.checked).map((input) => input.value);
    const typed = proposal.other === false ? '' : other.value.trim();
    const said = [...picked, typed].filter(Boolean).join('; ');

    if (!said) {
      say('Pick an option, or type an answer.', true);
      return;
    }
    settle(`Answered: ${said}`);
    ask(said);
  });

  skip.addEventListener('click', () => {
    if (busy) {
      say('Still answering — press Stop first.');
      return;
    }
    /* Not "do not raise it again": a question refused is not a proposal
       refused, and telling it never to ask is telling it to guess instead. */
    settle('Left unanswered.');
    turns.push({ role: 'user', text: 'I am not answering that. Use your judgement, and say what you assumed.' });
    save();
    exchange();
  });

  const row = node('div', 'row');
  row.append(answer, skip);
  card.append(row);
  return card;
}

/**
 * Posts one turn and reads the reply as it is written.
 *
 * The question is already the last thing in `turns` before this is called — by
 * `ask`, or by a previous attempt at the same turn — which is what makes both
 * the retry and the approval path a bare `exchange()` with nothing to resupply.
 *
 * `steps` is present only when a browser sequence has just been approved: the
 * server runs it before asking the model anything, so the answer that comes
 * back describes what happened rather than what was planned.
 */
async function exchange(steps, pinned) {
  /* The fault stops here as well as at the composer: Try again and the browser
     approval path both reach this function without passing the box. */
  if (busy || fault || stalled) return;

  const stored = await chrome.storage.local.get(['server', 'deviceSecret', 'instructions']);
  if (!stored.server || !stored.deviceSecret) {
    scroll(bubble('error', 'Connect this browser first — paste the pairing code from your dashboard.'));
    return;
  }

  /* The same guard `relayTab` runs, and for the same reason. A host grant that
     was never given, was revoked in Chrome's own settings, or was given for a
     different origin than the one now stored, blocks the request before it
     leaves the browser — where `fetch` rejects with a bare "Failed to fetch"
     and no way to tell those apart from a server that is simply down. */
  if (!(await chrome.permissions.contains({ origins: [`${stored.server}/*`] }))) {
    scroll(
      bubble(
        'error',
        `This browser has no access grant for ${stored.server}. Open the settings below and press Save to request it, or pair again.`,
      ),
    );
    return;
  }

  composerBusy(true);
  abort = new AbortController();

  /* Which conversation this answer belongs to. Starting a new one, or deleting
     this one, aborts the turn — and the partial reply that comes back must not
     be filed under whatever is on screen by then. */
  const mine = chatId;

  /* The queue is polled on a thirty-second alarm when idle, so a browser tool
     queued by this turn would sit there for up to half a minute — which reads
     as a hung assistant. The burst is kicked off before the request rather than
     after the command lands. */
  /* Never when running approved steps: they were proposed for the page the
     queue was on, not for whichever tab is in front when the button is pressed. */
  if (!steps) await pointAtThisTab(pinned);
  chrome.runtime.sendMessage({ type: 'burst' }).catch(() => {});

  const status = node('p', 'status-line', steps ? 'Running in this browser…' : 'Thinking…');
  scroll(status);

  const tools = node('ul', 'tools');
  const answer = bubble('model', '');
  const rows = new Map();

  /* What the tools did, kept as data alongside the nodes that show it, so the
     same run can be written to the transcript and redrawn later. */
  const ran = new Map();

  /** The answer's place in the transcript, taken as soon as it starts arriving. */
  let held = null;

  let reply = '';
  let failed = '';

  try {
    const response = await fetch(`${stored.server}/api/admin/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stored.deviceSecret}` },
      cache: 'no-store',
      /* No cookie, ever. This request authenticates with the bearer above, and
         a session cookie riding along on top of it is exactly the combination
         the server's `sameOriginOk` treats as a cross-site attempt. */
      credentials: 'omit',

      signal: abort.signal,
      body: JSON.stringify({
        /* Notes dropped, consecutive same-role turns joined. @see `wireTurns`. */
        messages: wireTurns(turns),
        ...(steps ? { approved: { steps } } : {}),
        /* Standing instructions live in this browser, not on the server, so
           each paired browser can carry its own and the dashboard keeps the
           ones it was given. Sent every turn because the server holds no
           state between them. */
        ...(stored.instructions ? { instructions: stored.instructions } : {}),
      }),
    });

    /* A request refused before the turn started answers in JSON, not events —
       the rate limiter, a revoked pairing and a missing API key all land here. */
    if (!response.headers.get('content-type')?.includes('text/event-stream')) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.error ?? `The server answered ${response.status}.`);
    }
    if (!response.body) throw new Error('The assistant sent an empty reply.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const framed = sseFrames(buffer);
      buffer = framed.rest;

      for (const payload of framed.events) {
        let event;
        try {
          event = JSON.parse(payload);
        } catch {
          continue; // one event lost, not a failed turn
        }

        if (event.t === 'text') {
          if (!reply) {
            status.remove();
            scroll(answer);
            /* The answer joins the transcript as soon as it starts, marked
               unfinished, so that closing the panel mid-sentence keeps what had
               arrived. @see `saveDraft`. */
            held = { role: 'model', text: '', partial: true };
            if (chatId === mine) turns.push(held);
          }
          reply += event.v;
          held.text = reply;
          if (chatId === mine) saveDraft();
          stick(() => answer.replaceChildren(markdown(reply)));
        } else if (event.t === 'tool') {
          if (!tools.isConnected) scroll(tools);

          /* One step, written twice: once when the call starts and once when it
             comes back. That is the point of streaming them at all — "reading
             the page" is worth seeing while the page is being read. */
          const step = ran.get(event.i) ?? {
            name: event.name,
            args: event.args ?? {},
            at: Date.now(),
            ms: 0,
            state: 'running',
            detail: '',
            error: '',
          };

          step.args = event.args ?? step.args;
          if (event.done) {
            step.state = event.error ? 'fail' : 'ok';
            step.ms = event.ms ?? 0;
            step.error = event.error ?? '';
            step.detail = (event.error ?? JSON.stringify(event.result ?? null, null, 2)).slice(0, DETAIL_CAP);
          }
          ran.set(event.i, step);

          const drawn = activityRow(step);
          const previous = rows.get(event.i);
          if (previous) previous.replaceWith(drawn);
          else tools.append(drawn);
          rows.set(event.i, drawn);

          /* A screenshot is the one tool result worth showing rather than
             naming: "took a screenshot" tells the reader nothing about what the
             assistant is now looking at. @see the `shot` verb in `commands.js`. */
          if (event.done && !event.error && event.result?.image) {
            stick(() => drawn.append(shotThumb(event.result.image)));
          }
        } else if (event.t === 'proposal') {
          /* Browser steps, or a question. The server does not offer this caller
             the tools that make the others, so anything else means a server
             newer than this extension, and saying so beats a blank. */
          if (event.v?.kind === 'browser' || event.v?.kind === 'ask') {
            /* Recorded in the transcript before it is shown, so the steps and
               the decision survive the panel being closed. */
            const record = { role: 'note', kind: 'proposal', proposal: event.v, settled: '' };
            turns.push(record);
            save();
            scroll(proposalCard(event.v, '', record));
          } else {
            scroll(bubble('error', 'That change has to be approved in the dashboard.'));
          }
        } else if (event.t === 'error') {
          failed = event.v;
        }
      }
    }
  } catch (error) {
    /* `fetch` rejects with a TypeError for every network-layer failure and the
       message is the same for all of them, so name the candidates rather than
       passing "Failed to fetch" straight through to somebody who then has to
       guess. */
    failed =
      error.name === 'AbortError'
        ? 'Stopped.'
        : error.name === 'TypeError'
          ? `Could not reach ${stored.server}/api/admin/chat. ${error.message}. Either nothing is listening there, its certificate was rejected, or the address stored here is not the one you are running.`
          : error.message;
  } finally {
    status.remove();
    composerBusy(false);
    abort = null;

    /* A turn is the best evidence there is about the server, in both
       directions, and it costs one small request to turn that into the readout
       above. Not awaited: the answer is already on screen. */
    recheck();
  }

  /* What the tools did goes into the transcript BEFORE the answer, which is the
     order it happened in and the order `redraw` will put it back in. Written
     once, at the end, rather than on every event: a row changes state twice and
     a save per change is a storage write per token. */
  if (ran.size && chatId === mine) {
    /* Before the answer, and before any proposal card — the tools ran first, and
       a redraw that showed them afterwards would be telling a lie about the
       order. */
    const at = turns.findIndex(
      (turn) => turn === held || (turn.role === 'note' && turn.kind === 'proposal' && !turn.settled),
    );
    const record = { role: 'note', kind: 'tools', items: [...ran.values()] };
    if (at < 0) turns.push(record);
    else turns.splice(at, 0, record);
  }

  /* The answer is already in the transcript; finishing it is dropping the flag
     that says it was still arriving. An answer cut off by a stop, a dead
     connection or a closed panel keeps the flag and comes back marked. */
  if (reply && chatId === mine && held) {
    held.text = reply;
    if (!failed) delete held.partial;
    addCopy(answer, reply);
  }

  if ((ran.size || reply) && chatId === mine) {
    drafting = 0;
    save();
  }

  if (failed && chatId === mine) {
    scroll(bubble('error', failed));

    /* The question is still the last thing in `turns` — a partial answer is
       never appended to it — so this asks exactly what was asked before, with
       nothing to retype. */
    const retry = node('button', 'ghost', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      retry.remove();
      exchange(steps, pinned);
    });
    scroll(retry);
  }
}

/**
 * A new question. The only entry point that adds to the transcript.
 *
 * A selection rides along with exactly one question and is then dropped. It is
 * already in the transcript by then, so later turns can still refer to it —
 * re-sending a few thousand characters of page text on every round of every
 * following turn would be paid for over and over to say nothing new.
 */
function ask(text) {
  const question = String(text).trim();
  const picked = selection;
  if (busy) {
    say('Still answering. Press Stop first.');
    return;
  }
  if (fault) {
    say('The conversation is not saved yet. Store it or throw it away before asking anything else.', true);
    return;
  }
  if (stalled) {
    say(`Conversations cannot be stored right now, so nothing new is being started. ${stalled}`, true);
    return;
  }
  if (!question && !picked) return;

  const asked = question || 'Tell me about this selection.';
  const full = picked ? `${selectionMessage(picked)}\n\n${asked}` : asked;

  showHistory(false);
  if (!turns.length) log().replaceChildren();

  /* A new question retires any steps still waiting. It may point the queue at
     another tab, and the steps were proposed for the page their card names. */
  for (const turn of turns) {
    if (turn.kind === 'proposal' && !turn.settled && turn.proposal?.kind !== 'ask') turn.settled = 'Left unanswered.';
  }
  for (const row of log().querySelectorAll('[data-waiting="steps"]')) row.replaceWith(node('p', 'settled', 'Left unanswered.'));

  turns.push({ role: 'user', text: full, ...(picked ? { shown: `${asked}\n↳ ${picked.selector}` } : {}) });
  save();

  scroll(bubble('user', picked ? `${asked}\n↳ ${picked.selector}` : asked), true);
  el('ask').value = '';
  /* Clicking Send moves focus onto a button that is about to be hidden, which
     drops focus to the body and makes the next Enter do nothing. */
  el('ask').focus();
  if (picked) dropSelection();
  exchange(undefined, picked?.tabId);
}

/* -------------------------------------------------------------------------- */
/* wiring                                                                      */
/* -------------------------------------------------------------------------- */

export async function initChat(status, onTurnFinished) {
  say = status;
  recheck = onTurnFinished;

  const [session, local] = await Promise.all([
    chrome.storage.session.get('selection'),
    chrome.storage.local.get('chatId'),
  ]);

  /* A clean board first, and the stored conversation once the server has been
     asked for it. Which one was open is still local: that is a scroll position,
     not a transcript. */
  chatId = crypto.randomUUID();
  turns = [];
  selection = session.selection ?? null;
  redraw();
  renderSelection();

  el('pick').addEventListener('click', pick);
  el('clearSelection').addEventListener('click', dropSelection);

  /* The keyboard shortcut picks without going through this panel, so the chip
     follows storage rather than the button. */
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !changes.selection) return;
    selection = changes.selection.newValue ?? null;
    renderSelection();
  });

  const { followTab } = await chrome.storage.local.get('followTab');
  el('followTab').checked = followTab !== false;
  el('followTab').addEventListener('change', () => {
    chrome.storage.local.set({ followTab: el('followTab').checked });
  });

  el('ask').addEventListener('input', syncSend);
  syncSend();

  el('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    ask(el('ask').value);
  });

  /* Enter sends, Shift+Enter is a newline. A chat box that needs the mouse to
     send is a chat box nobody uses twice.

     Up on an EMPTY box brings the last question back, the way a shell does. The
     question this panel is used for is usually one word away from the right one
     — a different field name, a different page — and retyping it because there
     was a typo in it is the sort of small tax that decides whether a thing gets
     used. Only when empty, so it can never eat something half written. */
  el('ask').addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' && !el('ask').value) {
      const last = [...turns].reverse().find((turn) => turn.role === 'user');
      if (!last) return;
      event.preventDefault();
      el('ask').value = last.shown ? last.shown.split('\n↳ ')[0] : last.text;
      el('ask').setSelectionRange(el('ask').value.length, el('ask').value.length);
      syncSend();
      return;
    }

    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    ask(el('ask').value);
  });

  el('stop').addEventListener('click', () => abort?.abort());

  /* No longer destructive, and that is the point of the store: the conversation
     being left is already saved, so this is "put it away", not "throw it out". */
  el('newChat').addEventListener('click', () => {
    startChat();
    showHistory(false);
    el('ask').focus();
  });

  el('history').addEventListener('click', () => showHistory(el('historyList').hidden));

  // The panel opens for one reason. Put the cursor where that reason is typed.
  el('ask').focus();

  /* Last, and after every handler above is attached. A history that will not
     load leaves a Try again on screen, and that button is no use if the wiring
     behind it never happened. */
  await restoreHistory(local.chatId);
}

/**
 * Moves whatever the previous version left in this browser onto the server, and
 * reopens the conversation that was last on screen.
 *
 * The local copy is the only copy, so the key goes only once every conversation
 * in it has been accepted. A move that fails part way leaves it alone and runs
 * again next time; the upsert is by id, so the ones that already landed are
 * written over themselves rather than duplicated.
 */
async function restoreHistory(last) {
  try {
    await migrateLocalHistory();
    chats = (await history('')).chats ?? [];
    stalled = '';
  } catch (error) {
    stalled = error.message;
    syncSend();
    log().replaceChildren(bubble('error', `Your conversations could not be loaded. ${error.message}`));
    log().append(tryAgainRow(() => restoreHistory(last)));
    return;
  }

  syncSend();
  /* A missing id is the normal first run; a stale one is a conversation since
     deleted or fallen off the end, and both want a clean board. */
  if (last && chats.some((chat) => chat.id === last)) await openChat(last);
  else redraw();
}

async function migrateLocalHistory() {
  const { chats: local } = await chrome.storage.local.get('chats');
  if (!Array.isArray(local) || !local.length) return;

  for (const chat of local) {
    if (!chat?.id || !chat.turns?.length) continue;
    await history('', {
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
  await chrome.storage.local.remove('chats');
}
