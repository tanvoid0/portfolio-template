/**
 * The keyboard shortcuts, and the polling clock.
 *
 * The shortcut exists because opening the panel and clicking a button is two
 * actions for something you do on every interesting page. It does the whole
 * relay with no UI, so the outcome is reported on the toolbar badge — a tick or
 * a cross, cleared after a few seconds.
 *
 * Deliberately NOT a listener on tab updates or navigation: nothing here fires
 * without a keystroke or a queued command. The extension still reads only the
 * page you ask it to.
 */

import { relayTab } from './relay.js';
import { adoptTab, pollOnce, markTarget, parseAllowList, HOLD_SECONDS } from './commands.js';
import { pickOnTab } from './pick.js';

/**
 * The command-queue clock.
 *
 * `chrome.alarms` rather than `setInterval`, because a service worker is torn
 * down when idle and a timer inside it dies with it. An alarm wakes the worker
 * back up, which is the only scheduling that survives.
 *
 * Thirty seconds is the floor Chrome enforces on alarm periods, and thirty
 * seconds per step is unusable for anything interactive — a four-step browse
 * would take two minutes. So the alarm is the FLOOR, not the rate: it starts a
 * session, and the session then HOLDS its request open at the server until work
 * appears. Idle costs one held request every twenty seconds; an active session
 * gets each command within a quarter-second of it being queued.
 *
 * Polling stays off until switched on in the panel, and `pollOnce` refuses to
 * act at all on an empty host allowlist.
 */
const POLL_ALARM = 'command-poll';

/**
 * How long a session keeps going after the last command it found.
 *
 * Shorter than the 30s alarm period on purpose. At 90s the alarm re-entered a
 * session that had not finished, so the guard below kept one alive forever and
 * the queue was polled without pause around the clock — the back-off existed on
 * paper and never once happened. Twenty seconds leaves a clear gap between
 * sessions, and a sequence in progress keeps extending it anyway.
 */
const BURST_IDLE_MS = 20_000;

let bursting = false;

/**
 * Stay on the queue while there is work, then stop and leave it to the alarm.
 *
 * Each pass HOLDS: the server keeps the request open rather than answering an
 * empty queue straight away, so this loop spends its time waiting inside one
 * request instead of asking again every second and a half. The old version could
 * leave a command sitting for its whole sleep after being queued a moment too
 * late — which, against a two-second model round trip, was most of the reason
 * the assistant felt remote from the browser it was driving.
 *
 * A held pass that finds nothing returns after about twenty seconds, which ends
 * the session and hands back to the alarm. One that finds something loops
 * straight round, so the steps of a sequence run back to back.
 *
 * Guarded by `bursting` so the alarm firing mid-session does not start a second
 * loop racing the first for the same queue.
 */
async function burst() {
  if (bursting) return;
  bursting = true;

  /* Once per burst rather than on a timer of its own: this only matters while
     the worker is awake, and the worker is awake exactly when it is polling. */
  await reloadOnEdit().catch(() => {});

  try {
    let until = Date.now() + BURST_IDLE_MS;
    while (Date.now() < until) {
      const { status, didWork, ok, blocked } = await pollOnce(HOLD_SECONDS).catch((error) => ({
        status: `poll failed: ${error.message}`,
        didWork: false,
        ok: true,
      }));

      /* A browser that CANNOT run anything looked exactly like one with nothing
         to do, because both come back `didWork: false` and the break below is
         above every line that says anything. Nothing reached the badge, nothing
         reached the console, and the owner was waiting for a prompt that was
         never going to arrive: the refusal happens before the server is even
         asked, so no card is filed and the dashboard goes on reporting a live
         pairing.

         So the refusals that need a person say so, and say so persistently. An
         empty queue is still silence, which is right, and "polling is off" is a
         deliberate choice rather than a fault, so `pollOnce` does not mark it.
         @see `pollOnce` for which refusals carry `blocked`. */
      if (blocked) await stick(`Page Relay: ${status}`);
      else if (!didWork) await unstick();

      if (!didWork) break; // the hold expired with an empty queue; let the alarm take over

      until = Date.now() + BURST_IDLE_MS;
      console.log(`[page-relay] ${status}`);

      /* A command that failed is the one thing here worth interrupting for. The
         queue runs whether or not the panel is open, and its failures used to be
         written only to a list nobody was looking at — so a browser that had
         quietly refused every command for an hour looked exactly like one that
         had been given nothing to do. The badge is already the channel for
         "something happened with no UI in front of it". */
      if (!ok) await flash(false, `Page Relay: ${status}`);
    }
  } finally {
    bursting = false;
  }
}

/* -------------------------------------------------------------------------- */
/* picking up its own edits, while it is being worked on                       */
/* -------------------------------------------------------------------------- */

/** The files worth watching. Everything the browser actually executes. */
const WATCHED = [
  'manifest.json', 'background.js', 'commands.js', 'match.js', 'pair.js',
  'panel.html', 'panel.js', 'panel.css', 'pick.js', 'relay.js', 'chat.js',
  'scrapers/linkedin-job.js', 'scrapers/linkedin.js', 'scrapers/page.js',
];

/**
 * Reloads this extension when its own source changes on disk.
 *
 * An unpacked extension does not hot-reload: Chrome loads the folder once and
 * every later edit sits there doing nothing until somebody presses the reload
 * button in `chrome://extensions`. While working on the acting
 * verbs that means repeated trips to that page, and sometimes a command was queued against
 * code that had not been loaded yet — which produces a failure describing a bug
 * that was already fixed, and is a genuinely expensive way to lose twenty
 * minutes.
 *
 * `chrome.runtime.reload()` re-reads the folder, so the whole fix is noticing.
 * `fetch` on an extension URL reads the file as it is on disk now, so a hash
 * over the executable files is enough; there is no file-watching API in a
 * service worker and none is needed.
 *
 * ## The two guards, both of which matter
 *
 * Development installs only, detected by the absence of `update_url` in the
 * manifest — Chrome adds that key for anything installed from a store. A
 * published extension's files cannot change under it, so this would be pure
 * cost there, and a reload loop in somebody else's browser is not a thing to
 * risk for a convenience.
 *
 * And a missing baseline RECORDS rather than reloads. The reload clears session
 * storage, so the worker that comes back has no fingerprint — treating that as
 * "changed" would reload again, and again. First run after a reload therefore
 * writes what it sees and stops.
 */
async function reloadOnEdit() {
  if (chrome.runtime.getManifest().update_url) return;

  const texts = await Promise.all(
    WATCHED.map((file) =>
      fetch(chrome.runtime.getURL(file), { cache: 'no-store' })
        .then((response) => response.text())
        .catch(() => ''),
    ),
  );

  /* A cheap non-cryptographic hash. This is comparing a folder against itself a
     moment ago, not defending against anyone, and SHA-256 over 200KB every poll
     would be real work to answer a question this settles. */
  let hash = 2_166_136_261;
  const all = texts.join('\0');
  for (let at = 0; at < all.length; at++) {
    hash = Math.imul(hash ^ all.charCodeAt(at), 16_777_619);
  }
  const fingerprint = `${all.length}:${hash >>> 0}`;

  const { sourceFingerprint } = await chrome.storage.session.get('sourceFingerprint');
  if (!sourceFingerprint) {
    await chrome.storage.session.set({ sourceFingerprint: fingerprint });
    return;
  }
  if (sourceFingerprint === fingerprint) return;

  console.log('[page-relay] source changed on disk, reloading');
  await chrome.storage.session.set({ sourceFingerprint: fingerprint });
  chrome.runtime.reload();
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== POLL_ALARM) return;
  await burst();
});

/**
 * Arms or disarms the clock.
 *
 * Not exported: nothing imports a service worker, and the panel does not call
 * this — it writes `polling` to storage and the listener at the bottom of this
 * file reacts, which is the only route that also works when the setting is
 * changed from a second window.
 */
async function setPolling(on) {
  if (on) await chrome.alarms.create(POLL_ALARM, { periodInMinutes: 0.5 });
  else await chrome.alarms.clear(POLL_ALARM);
}

/* The panel asks for a burst the moment polling is switched on, so the first
   command does not sit in the queue for up to thirty seconds waiting for the
   clock. Also how the "Check now" button works. */
chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  /* The side panel points the queue at the tab the user is looking at. It goes
     through here because the panel has no business writing the queue's own
     state, and because one place doing it keeps the button and the keyboard
     shortcut honest with each other.

     Answered AFTER the write lands, not before: adopting is a storage round
     trip now, and a panel told "ok" that then queues a command immediately
     would be racing the very write it was promised. */
  if (message?.type === 'adopt') {
    adoptTab(message.tabId).then(() => respond({ ok: true }));
    return true; // the response is async
  }

  /* Picking runs here rather than in the panel so that one implementation
     serves both the button and the keyboard shortcut, and so a successful pick
     points the queue at that tab in the same breath — the selection and the tab
     the assistant will act on must not be able to disagree. */
  if (message?.type === 'pick') {
    pickOnTab(message.tabId).then(async (result) => {
      if (result.ok) await adoptTab(message.tabId);
      respond(result);
    });
    return true; // the response is async
  }

  /* Hovering a proposed step outlines what it points at, in the page. Here
     rather than in the panel because the tab it draws in is the queue's work
     tab, and that id lives in this worker. Answered without waiting: it is a
     hover, and nothing on screen is blocked on the box appearing. */
  if (message?.type === 'highlight') {
    chrome.storage.local.get('allowHosts').then(({ allowHosts }) => {
      markTarget(message.selector, parseAllowList(allowHosts));
    });
    respond({ ok: true });
    return false;
  }

  /* Answered the moment the burst is STARTED, not when it finishes. A burst
     runs for at least `BURST_IDLE_MS`, so awaiting it left "Check the queue now"
     dead for twenty seconds — and returned instantly whenever a burst was
     already running, which is one button reporting two wildly different things
     and neither of them the truth. What a burst actually did lands in `recent`,
     which the panel already watches and redraws from. */
  if (message?.type !== 'burst') return false;
  burst();
  respond({ ok: true });
  return false;
});

/* Clicking the toolbar button opens the side panel.
   There is no manifest key for this: `action.default_popup` is how a manifest
   declares what a click opens, and the panel is the thing that replaced it. The
   behaviour is set once and persists, so install and update are enough. */
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

/* And a fallback for a `setPanelBehavior` that did not take, because the
   failure it leaves behind is a toolbar button that does nothing at all. When
   the behaviour IS set, Chrome opens the panel itself and this never fires. */
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
});

/**
 * Re-arms the clock if it should be armed and is not.
 *
 * A reload, an update and a browser restart all CLEAR this extension's alarms
 * while leaving `polling` in storage saying the queue is being watched. This
 * used to hang off `chrome.runtime.onStartup`, which covers only the last of
 * the three — so pressing the reload button in `chrome://extensions` left a
 * browser that reported itself Connected, polled nothing, and failed nothing.
 * Every queued command sat `pending` with no error anywhere to explain it, and
 * that is indistinguishable from an extension that never picked the command up.
 *
 * The one thing all three cases have in common is a service worker starting
 * from scratch, so the re-arm runs there instead — see the call at the foot of
 * this file.
 *
 * Idempotent by checking first: a worker is woken often, and re-creating the
 * alarm on every wake pushes its next firing another thirty seconds out, which
 * is a starved clock rather than a re-armed one.
 *
 * Exported for the test. A fix that exists only inside a top-level side effect
 * is one nothing can check.
 */
export async function armPolling() {
  const { polling, allowHosts } = await chrome.storage.local.get(['polling', 'allowHosts']);

  /* The invariant the panel's switch enforces, enforced once more where every
     start passes through. `polling: true` with an empty read list is a browser
     that reports itself under remote control and refuses every command before
     the server is asked — and a build that could write that state has already
     shipped, so the storage of a browser paired against it still says so. Repair
     it here rather than only stopping the next one: a switch nothing can honour
     should read as off, which is what the panel then shows. */
  if (polling && !parseAllowList(allowHosts).length) {
    await chrome.storage.local.set({ polling: false });
    return;
  }

  if (polling && !(await chrome.alarms.get(POLL_ALARM))) await setPolling(true);
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;

  /* A changed allowlist is reported on the next poll rather than up to five
     minutes later. The report only rides on a settings exchange, which
     `heartbeat` throttles to one every five minutes — so fixing an empty host
     list in the panel left the dashboard showing the old empty one, telling the
     owner their fix had not worked and inviting them to fix it again. Clearing
     the throttle's timestamp is the whole of it: the next `pollOnce` heartbeats
     before it checks anything, so a blocked browser reports its new lists too. */
  if (changes.allowHosts || changes.actHosts || changes.polling) {
    await chrome.storage.local.remove('lastReportAt');
  }

  if (!changes.polling) return;
  await setPolling(changes.polling.newValue === true);
});

/** Badge, then clear. The colour carries the outcome; the text confirms it fired. */
async function flash(ok, tooltip) {
  await chrome.action.setBadgeBackgroundColor({ color: ok ? '#137333' : '#c5221f' });
  await chrome.action.setBadgeText({ text: ok ? '✓' : '!' });
  // Title is where the actual reason goes — a badge cannot carry a sentence.
  await chrome.action.setTitle({ title: tooltip });

  /* A service worker can be torn down before a timer fires, so this is a
     best-effort tidy-up rather than a guarantee. A stale tick on the badge is
     harmless; the next relay overwrites it. */
  setTimeout(() => {
    chrome.action.setBadgeText({ text: '' }).catch(() => {});
    chrome.action.setTitle({ title: 'Open Page Relay' }).catch(() => {});
  }, 4000);
}

/**
 * The same badge, and it stays.
 *
 * `flash` is right for something that happened: it fired, it is over, four
 * seconds is enough to catch it. A browser that cannot run anything is not an
 * event, it is a state, and it lasts until somebody changes a setting. A badge
 * that clears itself after four seconds is, for that, the same as no badge at
 * all, which is what the owner was looking at while waiting for a prompt.
 *
 * The tooltip carries the reason, because a badge cannot carry a sentence and
 * the reason is the whole of what needs doing.
 */
async function stick(tooltip) {
  await chrome.action.setBadgeBackgroundColor({ color: '#c5221f' });
  await chrome.action.setBadgeText({ text: '!' });
  await chrome.action.setTitle({ title: tooltip });
}

/** Cleared by the first poll that gets through, so a fix shows as a fix. */
async function unstick() {
  const current = await chrome.action.getTitle({}).catch(() => '');
  if (!String(current).startsWith('Page Relay:')) return;
  await chrome.action.setBadgeText({ text: '' }).catch(() => {});
  await chrome.action.setTitle({ title: 'Open Page Relay' }).catch(() => {});
}

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  /* The shortcut is the reliable way to pick. A keyboard command grants
     `activeTab`, so it works on a host the allowlist has never heard of —
     where the panel's own button depends on a grant that may have lapsed. */
  if (command === 'pick-element') {
    /* Opened BEFORE the pick, not after. `open` needs a user gesture and the
       shortcut is one — but a pick can sit waiting for a click for a minute,
       and by then the gesture is long spent and the call throws. Opening first
       also means the panel is already there to show the chip. */
    if (tab?.windowId !== undefined) await chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});

    const result = await pickOnTab(tab?.id);
    if (result.ok) await adoptTab(tab.id);
    await flash(result.ok, result.message);
    return;
  }

  if (command !== 'relay-page') return;
  const result = await relayTab(tab);
  await flash(result.ok, result.message);
});

/* Every start of this worker: a fresh install, an update, a reload from
   `chrome://extensions`, a browser restart, or Chrome simply waking it up. The
   alarm survives none of the first four. @see `armPolling` */
armPolling();
