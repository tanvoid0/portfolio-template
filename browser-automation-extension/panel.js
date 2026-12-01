/**
 * The side panel: ask the assistant about the page in front of you, relay that
 * page, and see what the queue has been doing on your behalf.
 *
 * This was a popup until the assistant arrived, and the move is the point: a
 * popup closes the moment you click the page it is about, which makes "read
 * this advert and tell me what it wants" a tour of two tabs. A side panel sits
 * beside the page and stays open, so the question and its subject are on screen
 * together. @see `chat.js`, which owns everything below the header.
 *
 * Pressing Relay injects a reader into the active tab, takes the object it
 * returns, and POSTs it to `/api/admin/ingest`. There is no message passing in
 * that path: `chrome.scripting.executeScript` hands back the injected file's
 * last expression directly, which is the entire protocol. The work lives in
 * `relay.js` because `background.js` does the same thing for the keyboard
 * shortcut and two copies would drift.
 *
 * The other half of this screen is the command queue. That is the only part
 * that ever runs without you asking, which is why its switch, its state and its
 * history are here rather than buried — "I did not realise that was on" is the
 * failure mode worth designing against.
 *
 * Nothing runs on any page until you ask. The extension declares no content
 * scripts and no site host permissions up front: `activeTab` grants access to
 * one tab, on a click, and it lapses. Hosts the queue may drive are granted
 * separately, per host, from the list you type in Settings.
 */

import { scraperFor, normaliseServer } from './match.js';
import { relayTab } from './relay.js';
import { parseAllowList, originPatterns } from './commands.js';
import { connect, exchange, neededOrigins } from './pair.js';
import { initChat, ago } from './chat.js';

const el = (id) => document.getElementById(id);
const ui = {
  connect: el('connect'),
  pairing: el('pairing'),
  pair: el('pair'),
  pill: el('pill'),
  target: el('target'),
  capture: el('capture'),
  status: el('status'),
  polling: el('polling'),
  remoteState: el('remoteState'),
  checkNow: el('checkNow'),
  recent: el('recent'),
  clearRecent: el('clearRecent'),
  settings: el('tools'),
  settingsBtn: el('settingsBtn'),
  server: el('server'),
  key: el('key'),
  save: el('save'),
  forget: el('forget'),
  commandKey: el('commandKey'),
  allowHosts: el('allowHosts'),
  actHosts: el('actHosts'),
  instructions: el('instructions'),
  followTab: el('followTab'),
  followWhat: el('followWhat'),
  pending: el('pending'),
  shots: el('shots'),
  reloadExt: el('reloadExt'),
  needs: el('needs'),
};

let fading;

/**
 * The one status line, shared by every part of this panel.
 *
 * A confirmation ages badly: "Saved." still sitting there ten minutes later
 * reads as the outcome of whatever was done since, and the panel stays open all
 * session. Errors keep their place until something supersedes them — an
 * explanation of what did not happen is not noise to be timed out.
 */
function say(message, isError = false) {
  ui.status.textContent = message;
  ui.status.classList.toggle('error', isError);
  clearTimeout(fading);
  if (message && !isError) fading = setTimeout(() => say(''), 5000);
}

const SETTING_KEYS = ['server', 'key', 'commandKey', 'allowHosts', 'actHosts', 'polling', 'instructions'];

/**
 * Everything the readout depends on. A superset of `SETTING_KEYS`, which is
 * only the fields Settings edits — the pairing writes two more that no form
 * owns, and a readout that did not watch them would keep saying "Not connected"
 * after a successful pair.
 */
const WATCH_KEYS = [...SETTING_KEYS, 'deviceSecret', 'label'];

/** Paired means: a device secret to exchange, and keys it has already fetched. */
const isPaired = (stored) => Boolean(stored.deviceSecret && stored.key && stored.server);

/**
 * What the last reach for the server found, or '' for "fine, or not asked yet".
 *
 * Kept beside the settings rather than derived from them, because it is the one
 * thing on this screen that storage cannot answer: a browser can be perfectly
 * configured and pointed at a server that is not running. Without it, a server
 * that is down reads as a panel that is broken.
 */
let health = '';

/* --- state readout -------------------------------------------------------- */

/**
 * The pill and the sentence under the switch.
 *
 * Both are derived from storage rather than tracked separately, so a setting
 * changed in another window cannot leave this one describing a world that no
 * longer exists.
 */
function renderState(stored) {
  const read = parseAllowList(stored.allowHosts);
  const act = parseAllowList(stored.actHosts);
  const paired = isPaired(stored);
  const armed = stored.polling === true && Boolean(stored.commandKey) && read.length > 0;

  /* The setup card and the rest of the panel are mutually exclusive: an unpaired
     browser can do nothing, so offering it a composer is a lie — one it used to
     tell, because this hid the card and nothing else. Asking a question with no
     pairing got as far as an error bubble, which is a worse way to learn you are
     not connected than not being offered the box.

     Settings stays reachable. It is collapsed, it is the escape hatch for a
     browser that cannot pair, and hiding it would leave nothing to do here at
     all. @see the `unpaired` rules in `panel.css`. */
  ui.connect.hidden = paired;
  document.body.classList.toggle('unpaired', !paired);

  /* What is missing before this browser could be driven at all, phrased as the
     thing to go and do. Empty when nothing is: an armed browser and one switched
     off deliberately are both fine, and only one of these states is a job. */
  const missing = !read.length
    ? 'no host is listed for it to read'
    : !stored.commandKey
      ? 'it has no command key'
      : '';

  ui.pill.textContent =
    health || (armed ? 'Remote control on' : missing ? 'Needs you' : paired ? 'Manual only' : 'Not connected');
  ui.pill.dataset.tone = health || missing ? 'off' : armed ? 'on' : paired ? 'idle' : 'off';

  if (!paired) {
    ui.remoteState.textContent = 'Not connected. Paste a pairing code above.';
    return;
  }

  if (!armed) {
    /* Off because somebody chose it, and off because it CANNOT be on, are two
       different states, and this line reported both as the first. A browser that
       will refuse every command until a host is listed therefore read as a calm,
       deliberate Off, and the owner waited for a prompt that was never coming:
       the refusal happens before the server is asked, so no command is taken, no
       card is filed, and the dashboard goes on reporting a live pairing.
       Naming the missing thing is the whole of the fix. */
    ui.remoteState.textContent = missing
      ? `Nothing will run: ${missing}. Remote control cannot be switched on until that is fixed, and until it is, neither the dashboard nor the assistant here can read a page in this browser.`
      : stored.polling
        ? 'Switched on, but idle: it still needs a command key and at least one host to read.'
        : 'Off by choice. Neither the dashboard nor the assistant here can read a page in this browser.';
    return;
  }

  ui.remoteState.textContent =
    `Reading: ${read.join(', ')}. ` +
    (act.length ? `Clicking and typing: ${act.join(', ')}.` : 'Clicking and typing: nowhere.');
}

/** The last few commands this browser ran, newest first. */
function renderRecent(entries) {
  if (!entries?.length) {
    ui.recent.replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: 'Nothing yet.' }));
    return;
  }

  ui.recent.replaceChildren(
    ...entries.map((entry) => {
      /* The same `.act` row the transcript's tool list is drawn with. One
         anatomy for both, because they are two views of the same thing: what
         was done, to what, whether it worked, when. @see `panel.css`. */
      const row = document.createElement('li');
      row.className = `act ${entry.ok ? 'ok' : 'fail'}`;

      const mark = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      mark.setAttribute('class', 'mark');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', entry.ok ? '#i-check' : '#i-cross');
      mark.append(use);

      const verb = document.createElement('span');
      verb.className = 'verb';
      verb.textContent = entry.action;

      const what = document.createElement('span');
      what.className = 'what';
      // The error is the useful half when there is one; the target otherwise.
      /* Three things, in the order they answer questions: what it was aimed at,
         what came back, and — when it failed — why. The middle one is new. A
         `read` that returned a header and a `read` that returned the whole
         advert used to render as the same row, which made the list decorative:
         it could tell you a command ran and never whether it worked. */
      what.textContent = entry.detail || entry.target || '';
      what.title = what.textContent;

      const got = document.createElement('span');
      got.className = 'sum';
      got.textContent = entry.summary || '';
      got.title = got.textContent;

      /* When, not just what. Every row was already stamped and none of them said
         so, which left "did that navigate happen just now or on Tuesday" as the
         one question this list could not answer — and it is the first question
         asked when the dashboard reports something the browser did not do. */
      const when = document.createElement('span');
      when.className = 'when';
      const at = Date.parse(entry.at ?? '');
      when.textContent = Number.isNaN(at) ? '' : ago(at);
      when.title = Number.isNaN(at) ? '' : new Date(at).toLocaleString();

      /* The mark rides at the end with the clock, where the transcript's rows
         put it, rather than in front of the verb. */
      row.append(verb, what, got, mark, when);
      return row;
    }),
  );
}

/* --- hosts the server has asked for --------------------------------------- */

/**
 * Grants a host, in the only order that leaves nothing half-done.
 *
 * Chrome's prompt goes FIRST. It can only be raised from a real click, it is
 * the grant that actually matters, and a host written into the list without it
 * fails later on "no access grant for …" — which reads as a bug in the
 * extension rather than as an unanswered prompt. Refused there, the lists are
 * left exactly as they were.
 *
 * `acting` is what the CARD SAID, not what the caller would like. A request to
 * read grants the read list and only it. Granting both from a card that says a
 * host "wants to be read" collapses the two-list split this extension's own
 * header calls the whole security model: one click, and a site the user agreed
 * to let it look at may click and type as well. The lists stay separate
 * underneath — a host typed into Settings by hand still goes wherever it was
 * typed — and a card that asked about both still answers both as one, because
 * there is no honest way to render one Allow button and grant half of it.
 *
 * `originPatterns`, not `https://${host}/*`, because that is what the allowlist
 * itself matches. Typing the same host into Settings covers subdomains, and
 * localhost over http; a card granting less left those failing later on a
 * missing permission, which reads as a bug rather than as a narrower grant.
 */
async function allowHost(host, acting) {
  const granted = await chrome.permissions
    .request({ origins: originPatterns(host) })
    .catch(() => false);
  if (!granted) return false;

  const stored = await chrome.storage.local.get(['allowHosts', 'actHosts']);
  const add = (raw) => {
    const hosts = parseAllowList(raw);
    return hosts.includes(host) ? raw : `${String(raw ?? '').trim()}\n${host}`.trim();
  };

  const allowHosts = add(stored.allowHosts);
  const actHosts = acting ? add(stored.actHosts) : String(stored.actHosts ?? '');
  await chrome.storage.local.set({ allowHosts, actHosts });

  /* Settings is filled once, at init. Without this a Save after an Allow writes
     the lists as they were BEFORE the grant back over both of them, undoing it
     silently. Only these two boxes are touched — the rest of the form may hold
     edits the user has not saved yet. */
  ui.allowHosts.value = allowHosts;
  ui.actHosts.value = actHosts;
  return true;
}

/** Drops one host's request, whichever way it was answered. */
async function clearPending(host) {
  const { pendingHosts = [] } = await chrome.storage.local.get('pendingHosts');
  await chrome.storage.local.set({ pendingHosts: pendingHosts.filter((row) => row.host !== host) });
}

function renderPending(rows = []) {
  ui.pending.replaceChildren();
  ui.pending.hidden = !rows.length;
  if (!rows.length) return;

  const heading = document.createElement('h2');
  heading.className = 'label';
  heading.textContent = rows.length === 1 ? 'A site is waiting for you' : 'Sites are waiting for you';
  ui.pending.append(heading);

  for (const row of rows) {
    const line = document.createElement('p');
    line.className = 'target';

    /* The host is named on its own, in the element's text rather than in a
       template string, because it is a string the SERVER chose. Everything
       here is textContent for that reason. */
    const host = document.createElement('strong');
    host.textContent = row.host;

    const wants = row.verbs.includes('interaction')
      ? ' wants to be read, clicked and typed into.'
      : ' wants to be read.';
    line.append('Your server asked for ', host, wants);

    const buttons = document.createElement('div');
    buttons.className = 'row';

    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'primary';
    yes.textContent = `Allow ${row.host}`;
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      const granted = await allowHost(row.host, row.verbs.includes('interaction'));
      if (granted) await clearPending(row.host);
      else yes.disabled = false;
    });

    const no = document.createElement('button');
    no.type = 'button';
    no.textContent = 'Deny';
    no.addEventListener('click', () => clearPending(row.host));

    buttons.append(yes, no);
    ui.pending.append(line, buttons);
  }
}

/**
 * What the queue cannot do without you, and where.
 *
 * Distinct from the host card above: that one asks permission, this one reports
 * a gate — a file to attach, a password to type, a Submit to press. The control
 * itself is already outlined in the page by `flagForOwner`, so this card names
 * the reason and the address rather than trying to describe an element in
 * prose.
 */
function renderNeeds(rows = []) {
  ui.needs.replaceChildren();
  ui.needs.hidden = !rows.length;
  if (!rows.length) return;

  const heading = document.createElement('h2');
  heading.className = 'label';
  heading.textContent = rows.length === 1 ? 'This one is yours' : 'These are yours';
  ui.needs.append(heading);

  for (const row of rows) {
    const line = document.createElement('p');
    line.className = 'target';
    /* textContent throughout: the reason is this extension's own wording, but
       the target came off a page and the URL came off the queue. */
    const what = document.createElement('strong');
    what.textContent = row.reason;
    line.append(what, ` — the ${row.action} on ${row.target} is outlined in the page.`);

    /* The address, which was captured and then thrown away. A gate is a thing
       to go and do, and "attach your CV" that does not say on which page is a
       prompt nobody can act on from the panel showing it. */
    if (row.url) {
      const where = document.createElement('span');
      where.className = 'where';
      where.textContent = row.url;
      where.title = row.url;
      line.append(document.createElement('br'), where);
    }

    /* One button per gate, not one for the card. Clearing the list wholesale
       was right while there was only ever one row in it; a run that stops at a
       file upload and then at a Submit has two, and marking the first done
       silently dropped the second — the only record that it was waiting. */
    const done = document.createElement('button');
    done.type = 'button';
    done.textContent = 'Done';
    done.addEventListener('click', async () => {
      const { needsYou = [] } = await chrome.storage.local.get('needsYou');
      await chrome.storage.local.set({ needsYou: needsYou.filter((other) => other.at !== row.at) });
    });

    ui.needs.append(line, done);
  }
}

async function refresh() {
  const stored = await chrome.storage.local.get([...WATCH_KEYS, 'recent', 'pendingHosts', 'needsYou']);
  renderState(stored);
  renderRecent(stored.recent);
  renderPending(stored.pendingHosts);
  renderNeeds(stored.needsYou);
  /* Read from `chrome.permissions`, not from storage. This switch has no stored
     preference behind it — the grant IS the state, and revoking it in Chrome's
     own settings page has to be what this box then shows. */
  chrome.permissions.contains({ origins: ['<all_urls>'] }).then((has) => {
    ui.shots.checked = has;
  });
  return stored;
}

/* --- this tab ------------------------------------------------------------- */

/**
 * What pressing Relay would send.
 *
 * Re-read whenever the active tab changes or navigates. A popup was rebuilt on
 * every open and never had to; a panel stays open across a whole session, and a
 * readout naming the tab you were on ten minutes ago is worse than none — it is
 * the last chance to notice the wrong reader was picked before anything leaves
 * the browser.
 */
async function renderTarget() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const scraper = tab?.url ? scraperFor(tab.url) : null;

  /* The switch says what the NEXT question will be about, by name. A checkbox
     reading "answer about the tab I am on" states a rule and leaves the reader
     to work out which tab that currently is — which is exactly the thing worth
     being sure of before pressing Enter on "apply to this". */
  let where = '';
  try {
    where = tab?.url ? new URL(tab.url).hostname : '';
  } catch {
    where = '';
  }
  ui.followWhat.textContent =
    ui.followTab.checked && where ? `Answering about: ${where}` : 'Answer about the tab I am on';

  if (!scraper) {
    ui.target.textContent = 'This tab cannot be relayed.';
    ui.capture.disabled = true;
    return;
  }

  /* Read the label off the entry rather than building a sentence from
     `source`, which produced "a linkedin-job profile" the moment a second
     reader existed. */
  ui.capture.disabled = false;
  ui.target.textContent = `${where} — will relay ${scraper.label ?? 'the page text'}.`;
}

/* `chat.js` owns what the switch DOES; this owns what it says. A second listener
   rather than a call across the two, because `chat.js` is imported by this file
   and importing it back is a cycle for one line of wording. */
ui.followTab.addEventListener('change', () => renderTarget());

chrome.tabs.onActivated.addListener(() => renderTarget());
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.url && tab.active) renderTarget();
});

/* --- is the server actually there ----------------------------------------- */

/**
 * Reaches the server once, and says which of the three ways it can be
 * unavailable actually happened.
 *
 * `fetch` cannot tell them apart on its own: a missing host grant, a server
 * that is not running and a rejected certificate all arrive as the same bare
 * "Failed to fetch", which is what sent somebody looking for a bug in the panel
 * instead of starting their server.
 *
 * The settings exchange is the probe rather than a new endpoint, because it is
 * the only request that proves everything the panel depends on at once: the
 * grant, the host, and that this pairing is still accepted. It is also the
 * heartbeat, so this is not an extra kind of traffic — just an earlier one.
 */
async function checkServer() {
  const stored = await chrome.storage.local.get(['server', 'deviceSecret']);
  if (!stored.server || !stored.deviceSecret) return;

  /* Written straight to the pill rather than through `health`, which carries a
     tone as well: this is a moment, not a state, and the `refresh()` at the end
     of every path below puts the real answer back. */
  ui.pill.textContent = 'Checking…';

  if (!(await chrome.permissions.contains({ origins: [`${stored.server}/*`] }))) {
    health = 'No access grant';
    await refresh();
    say(`This browser has no access grant for ${stored.server}. Open Settings and press Save to request it.`, true);
    return;
  }

  try {
    const settings = await exchange(stored.server, stored.deviceSecret);

    /* The round trip is paid for either way, so keep what it returned: a key
       rotated on the server heals on opening the panel rather than waiting for
       something to fail with a 401 first. The host lists are pointedly not
       written — see the note at the top of `pair.js`. */
    await chrome.storage.local.set({ key: settings.ingestKey, commandKey: settings.commandKey });

    // Reachable and still accepted. Clear whatever the last look said.
    if (health) {
      health = '';
      say('');
    }
  } catch (error) {
    /* A TypeError is the network layer: nothing answered. Anything else is the
       server answering with a refusal, and its own words are better than ours. */
    const unreachable = error.name === 'TypeError';
    health = unreachable ? 'Server unreachable' : 'Server refused';
    say(
      unreachable
        ? `${stored.server} is not answering. Is it running, and is that the address you are running it on?`
        : `${stored.server} refused this browser. ${error.message}`,
      true,
    );
  }
  await refresh();
}

/* --- settings ------------------------------------------------------------- */

/**
 * The gear, and the only way in by hand now that the summary is hidden.
 *
 * The panel stays a `<details>` because four paths below open it for the user —
 * a missing key, an empty host list, a relay that cannot go anywhere — and
 * `ui.settings.open = true` is the whole of that. The button reports the state
 * the element ended up in rather than one it tracks itself, so those four
 * paths keep the gear honest without knowing it exists.
 */
ui.settingsBtn.addEventListener('click', () => {
  ui.settings.open = !ui.settings.open;
});

ui.settings.addEventListener('toggle', () => {
  ui.settingsBtn.setAttribute('aria-expanded', String(ui.settings.open));
});

async function loadSettings() {
  const stored = await chrome.storage.local.get(SETTING_KEYS);
  ui.server.value = stored.server ?? '';
  ui.key.value = stored.key ?? '';
  ui.commandKey.value = stored.commandKey ?? '';
  ui.allowHosts.value = stored.allowHosts ?? '';
  ui.actHosts.value = stored.actHosts ?? '';
  ui.instructions.value = stored.instructions ?? '';
  ui.polling.checked = stored.polling === true;
  return stored;
}

ui.save.addEventListener('click', async () => {
  const server = normaliseServer(ui.server.value);
  if (!server) {
    say('Enter your server URL, e.g. https://your-site.com', true);
    return;
  }

  /* Only an unpaired browser is asked for a key. A paired one was handed both of
     them by the exchange and re-fetches either the moment it stops working, so
     demanding one here guarded nothing and cost the wrong thing: the fields are
     hidden once paired, and this check then refused to save a HOST LIST — the
     one setting on this form that is genuinely the owner's to type — over a
     credential the browser already had. */
  const stored = await chrome.storage.local.get(WATCH_KEYS);
  if (!isPaired(stored) && !ui.key.value.trim()) {
    say('Enter the ingest key.', true);
    return;
  }

  const allowHosts = ui.allowHosts.value.trim();
  const actHosts = ui.actHosts.value.trim();

  /* A host that may be clicked but not read is a contradiction: every acting
     verb reads the page it is acting on first, so the narrower list has to be
     a subset of the wider one. Caught here rather than at run time, where it
     would surface as a confusing "not on the read allowlist" on a host the
     user believes they authorised. */
  const readable = parseAllowList(allowHosts);
  const stray = readable.includes('*')
    ? []
    : parseAllowList(actHosts).filter((host) => !readable.includes(host));
  if (stray.length) {
    say(`List ${stray.join(', ')} under hosts to read as well, or remove it.`, true);
    return;
  }

  /* Emptying the read list disarms remote control, in the same write.
     The switch below refuses to ARM on an empty list, but this handler writes
     the same key and had no such guard, so clearing the box under a switch that
     was already on produced `polling: true` with nothing allowed. In that state
     `pollOnce` refuses before the server is ever asked: no command is taken, no
     card is filed, and the dashboard goes on reporting a live browser while
     every queued command sits pending. It is also the one state the Allow card
     cannot rescue, since that card is raised by a command this browser never
     fetches. Disarm rather than refuse the save: turning everything off is a
     legitimate thing to want, and it should say so rather than be blocked. */
  const disarmed = stored.polling === true && !readable.length;

  /* Store BEFORE asking for the permission, not after. A permission prompt can
     take focus and, in a popup, used to close the window outright — which
     killed this handler mid-await, so anything after the request never ran.
     Saving first means a dismissed prompt costs the permission, which the
     capture path already re-checks and can ask for again, rather than silently
     losing the key the user just typed. */
  await chrome.storage.local.set({
    server,
    key: ui.key.value.trim(),
    commandKey: ui.commandKey.value.trim(),
    allowHosts,
    actHosts,
    ...(disarmed ? { polling: false } : {}),
    /* Capped to the same 2000 the server truncates at, so what is stored is
       what gets sent. A box that silently keeps more than it uses is one the
       user edits and cannot tell whether the edit took. */
    instructions: ui.instructions.value.trim().slice(0, 2_000),
  });
  ui.server.value = server;
  await refresh();

  // Requested here rather than declared in the manifest because none of these
  // origins is known until this moment. Asking for the handful the user just
  // typed is a far smaller grant than the `https://*/*` a manifest would carry.
  let granted;
  try {
    granted = await chrome.permissions.request({ origins: neededOrigins(server, allowHosts, actHosts) });
  } catch (error) {
    say(`Saved, but could not request access. ${error.message}`, true);
    return;
  }
  if (!granted) {
    say('Saved, but access was declined — press Save again to grant it.', true);
    return;
  }

  ui.settings.open = false;
  say(disarmed ? 'Saved. No hosts are listed, so remote control switched off.' : 'Saved.', disarmed);
  await checkServer();
});

/**
 * Ends the pairing at this end.
 *
 * `exchange` already drops a revoked one on its next 403, which covers the
 * common case with nobody pressing anything. It cannot cover the other one: a
 * browser pointed at a server that is not answering never gets a 403, so
 * `isPaired` stays true, the Connect card stays hidden, and there is no way
 * back without clearing extension storage by hand.
 *
 * `polling` goes with the keys. A switch left on with nothing behind it is a
 * browser claiming to be under remote control that is not.
 *
 * `chats` and `recent` go with them, and that is not tidiness. A stored
 * conversation holds the approval cards it showed, and an approved fill card
 * lists the owner's name, address, phone and salary expectation as the text of
 * its steps. Leaving those on disk after "disconnect this browser" would keep
 * the contents of the private record in a browser profile that no longer has
 * any claim on it — which is the opposite of what the button says it did.
 *
 * The server-side record is untouched — this browser cannot revoke it, and
 * would not be trusted to. Revoke it from the dashboard as well if the reason
 * for disconnecting was that the secret leaked.
 */
ui.forget.addEventListener('click', async () => {
  const sure = confirm('Disconnect this browser? Connecting it again needs a fresh pairing code from your dashboard.');
  if (!sure) return;

  await chrome.storage.local.remove([
    'deviceSecret',
    'key',
    'commandKey',
    'label',
    'browserId',
    'polling',
    'chats',
    'chatId',
    'recent',
  ]);
  health = '';
  ui.settings.open = false;
  say('Disconnected. Paste a new pairing code to connect again.');
  await refresh();
});

/**
 * Reloads this extension, from here rather than from `chrome://extensions`.
 *
 * An unpacked extension picks up an edit only when it is reloaded, and the
 * place to do that is a page nobody has open, two clicks and a scroll away from
 * whatever they were doing. The watcher in `background.js` does this on its own
 * when the source changes, so this is for the other case: something is wedged
 * and the honest first move is to restart it.
 *
 * Nothing follows this line — the worker running it is about to be torn down.
 */
ui.reloadExt.addEventListener('click', () => {
  say('Reloading…');
  chrome.runtime.reload();
});

/* --- screenshots ---------------------------------------------------------- */

/**
 * The one grant wide enough to photograph a page.
 *
 * `chrome.tabs.captureVisibleTab` takes `<all_urls>` or `activeTab` and nothing
 * else — not a host permission for the page in question, which is what the rest
 * of this extension runs on. `activeTab` arrives with a user gesture on a
 * particular tab, and the queue's work tab is one this extension opened in the
 * background, so it never has it. That left `shot` implemented, queueable, and
 * unable to succeed once.
 *
 * So it is offered here, off, and described as what Chrome actually grants
 * rather than as "screenshots": read access to every page this browser loads,
 * which is wider than either host list. Same rule as everything else — the
 * server can queue a `shot` and be told no; only this click grants.
 *
 * `permissions.request` FIRST, before any `await`: it needs the user gesture,
 * and a gesture does not survive an await. @see the same trap in `pair.js`.
 */
ui.shots.addEventListener('change', () => {
  const wanted = ui.shots.checked;
  const answer = wanted
    ? chrome.permissions.request({ origins: ['<all_urls>'] })
    : chrome.permissions.remove({ origins: ['<all_urls>'] });

  answer
    .then((done) => {
      // Dismissing Chrome's prompt leaves the box saying something untrue.
      ui.shots.checked = wanted ? done : !done;
      if (wanted && done) say('Screenshots allowed. Every page in this browser is now readable.');
      else if (wanted) say('Chrome did not grant it, so nothing changed.', true);
      else say('Screenshots switched off.');
    })
    .catch(() => {
      ui.shots.checked = !wanted;
      say('Chrome refused to change that permission.', true);
    });
});

/* --- remote control ------------------------------------------------------- */

ui.polling.addEventListener('change', async () => {
  const on = ui.polling.checked;

  if (on) {
    const stored = await chrome.storage.local.get(SETTING_KEYS);

    /* Refuse to arm the queue with nothing to constrain it. `pollOnce` already
       bails on an empty allowlist, but a switch reporting itself ON while
       silently doing nothing is its own bug — and the reverse mistake, an ON
       switch that DID run against every host, is the one that matters. */
    if (!parseAllowList(stored.allowHosts).length) {
      ui.polling.checked = false;
      ui.settings.open = true;
      say('List at least one host before letting the dashboard drive this browser.', true);
      return;
    }
    if (!stored.commandKey) {
      ui.polling.checked = false;
      ui.settings.open = true;
      say('The command key is needed before the dashboard can drive this browser.', true);
      return;
    }
  }

  await chrome.storage.local.set({ polling: on });
  await refresh();
  say(on ? 'Remote control on. Checking the queue…' : 'Remote control off.');

  // Straight into a burst, so the first queued command does not sit waiting for
  // the thirty-second alarm to come round.
  if (on) chrome.runtime.sendMessage({ type: 'burst' }).catch(() => {});
});

/**
 * Empties the activity list.
 *
 * Fifty rows are kept across runs, so a failure from an hour ago sat above the
 * run being watched now and read as current. Nothing else could clear it short
 * of Disconnect, which throws away the pairing too.
 *
 * Inside a `<summary>`, so both defaults have to go: the click would otherwise
 * toggle the disclosure it sits in.
 */
ui.clearRecent.addEventListener('click', (event) => {
  event.preventDefault();
  event.stopPropagation();
  chrome.storage.local.set({ recent: [] });
});

/**
 * Starts a burst. Deliberately does not wait for one to finish.
 *
 * A burst runs until the queue has been quiet for `BURST_IDLE_MS`, so awaiting
 * it froze this button for twenty seconds and then claimed the queue had been
 * "checked" — which was either stale or, when a burst was already in flight,
 * never true at all. The outcome of each command lands in `recent` as it
 * happens, and the storage listener below redraws that list, so the honest
 * report is the list filling in rather than a sentence.
 */
ui.checkNow.addEventListener('click', async () => {
  say('Checking the queue…');
  try {
    await chrome.runtime.sendMessage({ type: 'burst' });
  } catch (error) {
    say(`Could not reach the background worker. ${error.message}`, true);
  }
});

// The burst writes its outcomes to storage as it goes, so the list fills in
// while the panel is open rather than only on the next open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.recent) renderRecent(changes.recent.newValue);
  // The whole point of asking on the go: the card has to arrive while the
  // panel is open and the owner is watching, not on the next time it is opened.
  if (changes.pendingHosts) renderPending(changes.pendingHosts.newValue);
  if (changes.needsYou) renderNeeds(changes.needsYou.newValue);
  if (WATCH_KEYS.some((key) => changes[key])) refresh();
});

/* --- pairing -------------------------------------------------------------- */

/**
 * One paste, and this browser is set up.
 *
 * `connect` commits each step to storage before the step that can be
 * interrupted, and pressing Connect a second time resumes rather than starting
 * over. The field is only cleared on success, which is what makes that possible
 * for a user who never reads the message.
 */
ui.pair.addEventListener('click', async () => {
  const code = ui.pairing.value.trim();
  if (!code) {
    say('Paste the pairing code from your dashboard first.', true);
    return;
  }

  ui.pair.disabled = true;
  try {
    const result = await connect(code, say);
    say(result.message, !result.ok);
    if (result.ok) ui.pairing.value = '';
    await refresh();
  } finally {
    ui.pair.disabled = false;
  }
});

/* --- relay ---------------------------------------------------------------- */

ui.capture.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  ui.capture.disabled = true;
  try {
    // Same code path the keyboard shortcut takes. Keeping one implementation is
    // the point: two copies would drift, and the shortcut has no UI in which a
    // divergence would ever be noticed.
    const result = await relayTab(tab, say);
    if (result.needsSettings) ui.settings.open = true;
    say(result.message, !result.ok);
  } finally {
    ui.capture.disabled = false;
  }
});

/* --- open ----------------------------------------------------------------- */

(async () => {
  await loadSettings();

  /* No auto-opening of Settings for an unconfigured browser: the Connect card
     IS the setup path, and unfolding six fields underneath it invites somebody
     to fill them in by hand instead. Settings stays shut until it is wanted. */
  await refresh();
  /* `checkServer` goes in so that a turn refreshes this readout as a side
     effect. A server that came back while the panel sat open would otherwise
     keep saying it was down until somebody reopened the panel — which is the
     one moment the readout is worse than nothing. */
  await initChat(say, checkServer);

  /* After `initChat`, not before: it restores the follow-tab switch from
     storage, and this readout quotes that switch. Drawn first, it announced the
     checkbox's markup default rather than the setting. */
  await renderTarget();

  ui.pill.addEventListener('click', checkServer);

  /* Last, and not awaited by anything above it: the panel must paint and be
     usable before a request that may sit there timing out. */
  checkServer();
})();
