/**
 * Pairing: one pasted string, and this browser is set up and stays set up.
 *
 * ## What replaced what
 *
 * Setup used to be six fields — server URL, two API keys that are deliberately
 * different values, two host lists and a switch. A paired browser holds ONE
 * secret and asks the server for the rest.
 *
 * It asks again, by itself, whenever a key it holds stops working. That is the
 * half that matters after day one: rotating `INGEST_API_KEY` on the server is a
 * redeploy, not a tour of every laptop. @see `refreshSettings`.
 *
 * ## What the pairing string is
 *
 * `<origin, base64url>.<secret>`. The origin rides inside it because the
 * alternative is a second field, and a second field is half of what this is
 * deleting. `.` never occurs in base64url output, so the split is unambiguous.
 *
 * ## Why this does not hand the server the allowlists
 *
 * It proposes the READ list ONCE, at pairing, and Chrome's own permission
 * prompt names every host before anything is granted, which is a better
 * disclosure than a text box the user typed blind. The click and type list is
 * never taken from the server: pairing empties it, and only this browser fills
 * it. After that the lists live here, in `chrome.storage.local`.
 * `refreshSettings` deliberately does NOT overwrite them: a server that could
 * widen the allowlist on a timer is exactly the asymmetry `commands.js` exists
 * to preserve, and an automatic refresh is a timer. Narrow them in Settings
 * whenever you like; no refresh undoes it.
 */

import { normaliseServer } from './match.js';
import { parseAllowList, originPatterns, narrowHost } from './commands.js';

/** The prefix a device secret carries, mirroring `pairing.ts` on the server. */
const SECRET_PREFIX = 'pfb_';

function fromBase64Url(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  return atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
}

/**
 * Splits a pasted pairing string, or null if it is not one.
 *
 * Pure and `chrome`-free so `test-match.mjs` can run it under plain node. The
 * server URL goes through `normaliseServer`, so a pairing string naming a plain
 * `http://` origin is refused here exactly as a typed one would be — the device
 * secret travels in an `Authorization` header and must not cross the network in
 * clear.
 */
export function parsePairing(raw) {
  const value = String(raw ?? '').trim();
  const dot = value.indexOf('.');
  if (dot < 1) return null;

  let origin;
  try {
    origin = fromBase64Url(value.slice(0, dot));
  } catch {
    return null;
  }

  const server = normaliseServer(origin);
  const secret = value.slice(dot + 1);
  if (!server || !secret.startsWith(SECRET_PREFIX)) return null;
  return { server, secret };
}

/**
 * What this browser tells the server about itself, for the dashboard's panel.
 *
 * Sent on every exchange. It is a REPORT, not a request: the server renders it
 * so the Assistant panel can explain why a queued command did nothing, and
 * enforces nothing from it. The lists themselves never leave this machine as
 * anything but this readout.
 */
export async function currentReport() {
  const stored = await chrome.storage.local.get(['allowHosts', 'actHosts', 'polling']);
  return {
    readHosts: parseAllowList(stored.allowHosts),
    actHosts: parseAllowList(stored.actHosts),
    polling: stored.polling === true,
    version: chrome.runtime.getManifest().version,
  };
}

/**
 * Exchanges a device secret for the current settings.
 *
 * Throws with the server's own message, because every caller displays it and
 * none of them can do anything else about it.
 */
export async function exchange(server, secret) {
  const response = await fetch(`${server}/api/admin/pair`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
    // The device secret is the whole credential; see the note in `chat.js`.
    credentials: 'omit',
    body: JSON.stringify({ reported: await currentReport() }),
  });

  // A misconfigured host can answer HTML, on which `.json()` throws something
  // unhelpful. Fall back to the status line — same handling as `relayTab`.
  const payload = await response.json().catch(() => null);

  /* A 403 on this route means exactly one thing — the pairing was revoked from
     the dashboard — and it never comes back. Left in storage, the dead secret
     and the keys it once fetched still satisfy `isPaired`, so the panel went on
     hiding the Connect card and re-pairing meant clearing extension storage by
     hand. Dropped here rather than in the panel because every path that talks to
     the server routes through this function: the health check, the heartbeat and
     the retry after a 401 all heal at once, and `chrome.storage.onChanged` puts
     the Connect card back without anybody pressing anything. */
  if (response.status === 403) {
    await chrome.storage.local.remove(['deviceSecret', 'key', 'commandKey', 'label', 'browserId', 'polling']);
  }

  if (!response.ok) throw new Error(payload?.error ?? `The server answered ${response.status}.`);
  if (!payload?.ingestKey || !payload?.commandKey) throw new Error('The server sent an incomplete setup.');
  return payload;
}

/**
 * Re-fetches the API keys after one of them stopped working.
 *
 * This is the whole reason pairing beats pasting keys: a rotated key on the
 * server heals itself here on the next 401 instead of silently breaking every
 * browser until somebody notices.
 *
 * Returns true when it wrote fresh keys. Never throws — every caller is already
 * in a failure path and a thrown error there just replaces one bad message with
 * a worse one.
 *
 * Host lists are pointedly NOT written. See the note at the top of this file:
 * an unattended call that could widen the allowlist is the thing the allowlist
 * is for.
 */
export async function refreshSettings() {
  const stored = await chrome.storage.local.get(['server', 'deviceSecret']);
  if (!stored.server || !stored.deviceSecret) return false;

  try {
    const settings = await exchange(stored.server, stored.deviceSecret);
    await chrome.storage.local.set({ key: settings.ingestKey, commandKey: settings.commandKey });
    return true;
  } catch {
    return false;
  }
}

/** How stale the dashboard's view of this browser is allowed to get. */
const HEARTBEAT_MS = 5 * 60_000;

/**
 * Tells the server this browser is still here, and what it currently allows.
 *
 * Reuses the settings exchange rather than adding an endpoint, because the
 * exchange already authenticates, already updates `lastSeenAt` and already
 * carries the report. Throttled to once every five minutes: the poll loop calls
 * this every thirty seconds and a heartbeat per poll would triple the queue's
 * request count to say nothing new.
 *
 * The timestamp is written BEFORE the request, not after, so a server that is
 * down does not turn one heartbeat per five minutes into one per poll.
 */
export async function heartbeat() {
  const { lastReportAt } = await chrome.storage.local.get('lastReportAt');
  if (lastReportAt && Date.now() - lastReportAt < HEARTBEAT_MS) return;

  await chrome.storage.local.set({ lastReportAt: Date.now() });
  await refreshSettings();
}

/**
 * Every origin this browser needs granted: the server, and each host the queue
 * may drive.
 *
 * The hosts matter as much as the server. A tab the extension opened itself is
 * not covered by `activeTab` — that grant needs a click on the toolbar button —
 * so without an explicit host permission every injection into the work tab
 * fails with an opaque "cannot access the contents of the page".
 */
export function neededOrigins(server, readHosts, actHosts) {
  const hosts = [...new Set([...parseAllowList(readHosts), ...parseAllowList(actHosts)])];
  return [`${server}/*`, ...hosts.flatMap(originPatterns)];
}

/**
 * The whole pairing flow, resumable.
 *
 * Written this way for the popup, where Chrome frequently closed the window as
 * `permissions.request()` opened its prompt and killed the handler mid-await.
 * The side panel does not close, so that is no longer the everyday case — but
 * every step still commits to storage BEFORE the step that can be interrupted,
 * and pressing Connect again picks up where it stopped rather than starting
 * over. A declined prompt, a closed panel and a reloaded extension all land in
 * the same place, which is worth more than the few lines it costs. That is also
 * why the device secret is stored before it has ever been used: an interrupted
 * handler must not lose the one string the user pasted.
 *
 * `onProgress` is optional; the panel passes one.
 */
export async function connect(raw, onProgress = () => {}) {
  const parsed = parsePairing(raw);
  if (!parsed) {
    return { ok: false, message: 'That does not look like a pairing code. Copy it again from the dashboard.' };
  }

  await chrome.storage.local.set({ server: parsed.server, deviceSecret: parsed.secret });

  onProgress(`Asking for access to ${parsed.server}…`);
  let granted;
  try {
    granted = await chrome.permissions.request({ origins: [`${parsed.server}/*`] });
  } catch (error) {
    return { ok: false, message: `Could not request access. ${error.message}`, resumable: true };
  }
  if (!granted) {
    return { ok: false, message: 'Access to your server was declined. Press Connect again to retry.', resumable: true };
  }

  onProgress('Fetching your settings…');
  let settings;
  try {
    settings = await exchange(parsed.server, parsed.secret);
  } catch (error) {
    return { ok: false, message: error.message, resumable: true };
  }

  /* The read list is written here, on the deliberate first exchange, and never by
     `refreshSettings`. This is the one moment the server gets to propose it, and
     the prompt below is where the user sees exactly what that means. `*` and
     bare suffixes are dropped, and `actHosts` is not read at all: those are
     typed into Settings by the owner or not at all. */
  const readHosts = parseAllowList((settings.readHosts ?? []).join(', ')).filter(narrowHost).join(', ');

  /* Split from the host lists below, and committed first, because these are the
     relay's credentials and the relay needs no site access at all: it captures
     the tab the user is looking at, on a gesture they made. Interrupt the
     pairing anywhere past this line and relaying works. */
  await chrome.storage.local.set({
    key: settings.ingestKey,
    commandKey: settings.commandKey,
    label: settings.label ?? '',
    browserId: settings.browserId ?? '',
  });

  if (!readHosts) {
    return { ok: true, message: 'Connected. Relay works now; add a host in Settings to let the dashboard drive.' };
  }

  onProgress('Asking for access to the sites the dashboard may read…');
  try {
    granted = await chrome.permissions.request({
      origins: neededOrigins(parsed.server, readHosts, ''),
    });
  } catch (error) {
    return { ok: false, message: `Connected, but could not request site access. ${error.message}`, resumable: true };
  }
  if (!granted) {
    /* Said, and then made true. This branch used to only say it: `polling` is
       written further down and never cleared here, so re-pairing a browser that
       was already polling declined the site prompt and went on polling — against
       an allowlist the server had just proposed, with the panel reporting remote
       control as off. Whatever the previous pairing allowed is not consent for
       what this one asked for and was refused. */
    await chrome.storage.local.set({ polling: false });
    return {
      ok: true,
      message: 'Connected. Site access was declined, so remote control stays off — press Connect again to grant it.',
    };
  }

  /* Written only now: the lists say which sites the dashboard may read and
     drive, and until Chrome has actually granted those origins that is a claim
     the browser cannot honour. Committed before the prompt, a declined prompt
     left the allowlist saying yes while every injection into it failed with one
     of Chrome's own opaque permission errors. `exchange` above is a plain fetch
     that re-proposes them, so nothing is lost by making them wait for it. */
  await chrome.storage.local.set({ allowHosts: readHosts, actHosts: '' });

  /* Armed here rather than left for the user to find, because a pairing they
     deliberately performed is the consent, and a switch that has to be hunted
     for after a successful setup is the second step this whole file exists to
     remove. The report goes back on the next exchange so the dashboard's panel
     agrees with reality. */
  await chrome.storage.local.set({ polling: true });

  /* Straight into a burst rather than waiting for the alarm. Chrome's alarm
     floor is thirty seconds, so without this the first command queued after
     pairing sits unclaimed for up to half a minute and the obvious conclusion
     is that pairing did not work. The panel's own switch has always done this;
     pairing arms polling without going through it. */
  chrome.runtime.sendMessage({ type: 'burst' }).catch(() => {});

  return { ok: true, message: `Connected. The dashboard may read: ${readHosts}.` };
}
