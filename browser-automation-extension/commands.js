/**
 * The polling loop: ask the server for a job, do it, say what happened.
 *
 * ## The allowlists are the whole security model
 *
 * The server can queue anything it likes. This file decides whether to obey, by
 * checking the host against lists stored locally. The server is told what they
 * hold, so the dashboard can show it, and cannot widen them. Pairing proposes
 * the first read list, and everything after that is the user's.
 *
 * That asymmetry is deliberate and load-bearing. Assume that whatever fills the
 * queue is compromised one day: the server, the dashboard password or a paired
 * browser's secret. Without a local allowlist it could point this browser at any
 * URL (your mail, your bank, your admin panels) and read back the rendered page
 * using YOUR cookies. With one it gets the hosts on the lists. `COMMAND_API_KEY`
 * alone cannot queue: it takes commands, reads them and reports results.
 *
 * Empty allowlist means nothing runs. That is the default, and it is why
 * polling is off until you deliberately turn it on.
 *
 * ## Why there are TWO lists
 *
 * Reading a page you may already read is recoverable. Clicking is how an
 * application gets submitted, a message sent, an offer accepted — and typing is
 * how the thing that gets submitted is composed. So `click` and `type` are
 * checked against a SECOND list, which starts empty and stays empty unless you
 * fill it in. A host you are happy to have read is not thereby a host you are
 * happy to have acted upon, and collapsing the two would make the safe decision
 * (add a site to be read) silently grant the dangerous one.
 *
 * ## What is refused whatever either list says
 *
 * Typing into a password, payment-card or one-time-code field. There is no host
 * for which that is the right thing to automate, no setting that enables it,
 * and the check runs in the page against the field's own attributes rather than
 * against anything the server said. @see `REFUSED_FIELD_SOURCE`.
 */

import { scraperFor, normaliseServer, FALLBACK } from './match.js';

/**
 * The two tabs this file works with, in `chrome.storage.session`.
 *
 * `workTabId` is the tab commands drive — normally one this extension opened,
 * so a queued sequence never hijacks what the user is doing. `ownTabId` is that
 * opened tab specifically, kept apart from it because adopting the user's tab
 * used to overwrite the only id there was: the next `navigate` then decided it
 * had no tab of its own and opened another, and the panel re-adopts the active
 * tab on every question, so that was a fresh background tab per navigation and
 * none of them ever closed.
 *
 * ## Why not two module variables, which is what these were
 *
 * A service worker is torn down whenever it goes idle, and that takes every
 * variable in this file with it. So a sequence with a pause in the middle came
 * back to `workTabId === null` and failed every read and act verb with "Nothing
 * has been navigated to yet." — about a tab that was still sitting there, open,
 * on the right page. Pressing reload in `chrome://extensions` did the same
 * thing more visibly, which is how it was finally caught.
 *
 * `session` rather than `local`: a tab id is worth exactly as long as the
 * browser holding the tab, and session storage is cleared on restart, which is
 * precisely when these ids stop meaning anything.
 */
const TAB_IDS = 'workTabs';

async function tabIds() {
  const stored = (await chrome.storage.session.get(TAB_IDS))[TAB_IDS];
  return { workTabId: null, ownTabId: null, ...(stored ?? {}) };
}

/**
 * Writes queued behind each other, because this is a read-modify-write.
 *
 * `{ ...(await tabIds()), ...patch }` reads, awaits, and writes back the whole
 * object, and it is not the only thing calling it: `adoptTab` fires from a panel
 * message while `ensureWorkTab` is mid-navigate, and the second read can land
 * before the first write. The loser's patch is then written over — which, when
 * the patch was `{ ownTabId: null }` for a tab that has just closed, resurrects
 * a dead id that every later verb tries to use.
 *
 * A chained promise rather than a lock: the race only exists inside one service
 * worker (session storage dies with it), so serialising this worker's own
 * writes is the whole of it.
 */
let tabWrites = Promise.resolve();

async function setTabIds(patch) {
  tabWrites = tabWrites
    .catch(() => {})
    .then(async () => {
      await chrome.storage.session.set({ [TAB_IDS]: { ...(await tabIds()), ...patch } });
    });
  return tabWrites;
}

/**
 * Points the queue at a tab the user chose.
 *
 * Reading, clicking and typing then happen in the tab they are looking at —
 * still only where both allowlists say, which is unchanged by this. Navigation
 * deliberately does NOT follow: `ensureWorkTab` opens a fresh tab rather than
 * steering theirs away from the page they were reading.
 */
export async function adoptTab(tabId) {
  if (typeof tabId !== 'number') return;
  await setTabIds({ workTabId: tabId });
}

/**
 * Whether a note about this extension's own tab still describes a real one.
 *
 * The id alone is not proof and cannot be. Chrome hands out small integers and
 * reuses them freely across a restart, so a remembered 47 is as likely to be
 * somebody's banking tab as the tab this extension left on an application form.
 * The URL it was left on is what settles it: a tab that both answers to the id
 * AND is still showing the page this extension navigated it to is that tab.
 *
 * Exported, and split out of `recallOwnTab`, because it is the entire
 * correctness of remembering a tab across a reload and it is the one part of it
 * that can be run without a browser.
 */
export function isRecalledTab(note, tab) {
  if (typeof note?.tabId !== 'number' || !note.url) return false;
  return tab?.id === note.tabId && tab?.url === note.url;
}

/**
 * The extension's own tab, noted somewhere an extension reload cannot clear.
 *
 * `chrome.storage.session` is emptied when the extension reloads. The TAB is
 * not: it is still sitting there, on the half-filled application it was being
 * driven through. So the next `navigate` found no `ownTabId`, opened a SECOND
 * tab, and left the first exactly where it was — and after three or four
 * reloads in one session there are three or four tabs on the same URL and no
 * way for a person looking at the window to tell which one the queue is
 * driving. That was the state this file was handed in.
 *
 * `local` rather than `session` for this one note, guarded by
 * `isRecalledTab` because `local` also survives the browser restart that makes
 * a tab id meaningless.
 *
 * `workTabId` deliberately does NOT get this treatment. Adoption is a live
 * gesture at a tab somebody is looking at now, and carrying one across a
 * restart is the hijack the rest of this file spends its length avoiding.
 */
const OWN_TAB = 'ownTab';

async function rememberOwnTab(tabId, url) {
  await chrome.storage.local.set({ [OWN_TAB]: { tabId, url } });
}

async function recallOwnTab() {
  const note = (await chrome.storage.local.get(OWN_TAB))[OWN_TAB];
  if (typeof note?.tabId !== 'number') return null;
  const tab = await chrome.tabs.get(note.tabId).catch(() => null);
  return isRecalledTab(note, tab) ? tab : null;
}

/**
 * A tab already showing exactly this URL.
 *
 * The second way back, for when there is no note to recall: a tab open on the
 * page being asked for is that page by definition, so steering it there costs
 * the person looking at it nothing. It is also, in practice, the tab a previous
 * run abandoned. Exact match rather than same-origin — reusing a tab because it
 * happens to be on the same site is how "read this advert" loses the advert.
 */
async function tabOn(url) {
  if (!url) return null;
  const open = await chrome.tabs.query({}).catch(() => []);
  return open.find((tab) => tab.url === url) ?? null;
}

export function parseAllowList(raw) {
  return String(raw ?? '')
    .split(/[\s,]+/)
    .map((host) => host.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);
}

/** Hosts that never leave the machine, and so may be reached over plain http. */
const isLocal = (host) => host === 'localhost' || host === '127.0.0.1';

/**
 * Whether a URL may be visited.
 *
 * Matched on a dot boundary, so `evil-linkedin.com` does not pass because
 * `linkedin.com` is listed, and neither does `linkedin.com.attacker.test`.
 *
 * Plain http is refused except on localhost — the same rule `normaliseServer`
 * applies to the server URL, and for a stronger reason here: this browser is
 * carrying the user's logged-in sessions, and a page fetched over http is a page
 * anything on the path can rewrite before the reader ever sees it.
 *
 * It used to be allowed, which was worse than either answer: `originPatterns`
 * only ever granted `https://`, so an http URL passed this check and then failed
 * on a missing host permission — a refusal on the wrong grounds, naming a fix
 * that would not have helped.
 */
export function hostAllowed(rawUrl, allowList) {
  if (!allowList.length) return false;
  let host;
  try {
    const url = new URL(rawUrl);
    host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(host))) return false;
  } catch {
    return false;
  }

  /* `*` is every https host, and it is a deliberate thing to type. Listing sites
     one at a time is right when a browser is driven on someone else's behalf; on
     a personal machine it is a settings trip per employer, and the trip is what
     gets abandoned halfway. The protocol rule above still applies to it: plain
     http stays refused off localhost, because a page anything on the path can
     rewrite is a worse risk than an unlisted host and a wildcard is not consent
     for it. */
  if (allowList.includes('*')) return true;

  return allowList.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/**
 * Whether a host somebody else named is narrow enough to be offered to the
 * owner. A list entry covers every subdomain, so `com` is the whole suffix, and
 * `*` is everything. Both can still be typed into Settings by hand.
 */
export function narrowHost(host) {
  if (host === 'localhost') return true;
  if (host.includes('*')) return false;
  const labels = host.replace(/\.$/, '').split('.');
  return labels.length > 1 && labels.every(Boolean);
}

/**
 * The origin patterns a listed host needs before anything can be injected into
 * it. Matches `hostAllowed`, which is the point: a host that passes the
 * allowlist and then has no grant fails with an error about the wrong thing.
 */
export function originPatterns(host) {
  // Chrome's own pattern for it. `https://*.*/*` is not a valid match pattern
  // and asking for one makes the whole permission request throw.
  if (host === '*') return ['https://*/*'];
  if (isLocal(host)) return [`http://${host}/*`, `https://${host}/*`];
  return [`https://${host}/*`, `https://*.${host}/*`];
}

/**
 * Fields this extension will not type into, as a regex source string.
 *
 * A source string rather than a `RegExp` because it has to cross into the page:
 * `chrome.scripting.executeScript` serialises its arguments, and a compiled
 * regex does not survive the trip. The injected function rebuilds it.
 *
 * Matched against the input's `type`, `name`, `id`, `autocomplete`,
 * `aria-label` and `placeholder` — whichever the page happens to use. Broad on
 * purpose: a false positive costs one refused field and a clear message, and a
 * false negative types a password into a form. `password` matches anywhere, so
 * `userPassword` is caught, and so does any `cc-` token, which is how
 * `autocomplete` names every card field.
 *
 * There used to be a second, exported `fieldRefusal` beside this holding the
 * same rule against a descriptor, with the whole test suite pointed at it — and
 * nothing in production ever called it. `refusedField` inside `pageOp` was the
 * one that ran. It is now the one the suite lifts out of this file's source and
 * asserts against, and the copy nobody called is gone.
 */
export const REFUSED_FIELD_SOURCE =
  'password|(^|[^a-z])cc-[a-z]|(^|[^a-z])(passwd|passcode|pwd|pin|otp|mfa|2fa|totp|one[-_ ]?time|verification[-_ ]?code|security[-_ ]?code|cvv|cvc|csc|card[-_ ]?number|cardnumber|creditcard|iban|sort[-_ ]?code|account[-_ ]?number|ssn|social[-_ ]?security|national[-_ ]?insurance)([^a-z]|$)';

/** Resolves once the tab finishes loading, or rejects on timeout. */
function waitForLoad(tabId, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('The page did not finish loading in time.'));
    }, timeoutMs);

    function listener(id, info) {
      if (id !== tabId || info.status !== 'complete') return;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      /* A LinkedIn route change swaps the DOM after `complete` fires, so give
         the page a moment to settle before a reader looks at it. Crude, and
         cheaper than watching for a mutation to stop. */
      setTimeout(resolve, 1200);
    }

    chrome.tabs.onUpdated.addListener(listener);
  });
}

/**
 * The tab this extension navigates in, made if there is not one already.
 *
 * An adopted tab is never navigated: it belongs to the user, and sending it
 * somewhere else is how "read this advert" loses the advert. But adopting one
 * must not make the extension forget the tab it already owns, or every
 * navigation opens another — so the lookup is on `ownTabId`, which adoption does
 * not touch. Reused until the user closes it, at which point `tabs.get` fails
 * and one more is made.
 */
async function ensureWorkTab(target) {
  const { ownTabId } = await tabIds();
  if (ownTabId !== null) {
    const existing = await chrome.tabs.get(ownTabId).catch(() => null);
    if (existing) {
      await setTabIds({ workTabId: ownTabId });
      return existing;
    }
  }

  /* Nothing in session storage, which after a reload means forgotten rather
     than never had. Both ways back before making another one: the note `local`
     kept, and failing that a tab already open on the very page being asked for.
     Making a new tab is the last resort, not the first move. */
  const recovered = (await recallOwnTab()) ?? (await tabOn(target));
  if (recovered) {
    await setTabIds({ ownTabId: recovered.id, workTabId: recovered.id });
    return recovered;
  }

  // Created in the background so a polling loop never steals focus mid-typing.
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  await setTabIds({ ownTabId: tab.id, workTabId: tab.id });
  return tab;
}

/**
 * The work tab, checked against `allowList` as it stands NOW.
 *
 * Re-checked at every use rather than only at navigate time: a page can
 * redirect itself somewhere else after loading, and the allowlist governs what
 * gets read and acted on, not merely what gets requested. It can also redirect
 * after this look and before the injection, so `pageOp` asks again from inside
 * the page and `scrapeAllowed` asks again once a scraper has run.
 */
async function currentWorkTab(allowList, verb, ask = true) {
  const { workTabId } = await tabIds();

  /* Nothing in session storage does NOT mean nothing was navigated to. The
     extension reloads itself whenever its own source changes on disk, that
     clears `chrome.storage.session`, and the tab it was driving carries on
     sitting there on a half-filled application. Every read and act verb then
     refused with "Nothing has been navigated to yet" about a tab in plain
     sight, which is how a run dies in the middle.
    
     `ensureWorkTab` grew the same recovery, but it only runs for `navigate`,
     so recovering there alone left every other verb broken and made the fix
     look complete when it was half of one. Here is where all of them route
     through. */
  const known = workTabId ?? (await recallOwnTab())?.id ?? null;
  if (known === null) throw new Error('Nothing has been navigated to yet.');
  if (known !== workTabId) await setTabIds({ ownTabId: known, workTabId: known });

  const tab = await chrome.tabs.get(known).catch(() => null);
  if (!tab?.url) throw new Error('The work tab is gone.');

  if (!hostAllowed(tab.url, allowList)) {
    /* `ask: false` for callers that are not a queued command. `refuse` is not a
       pure error path — it files an approval request the panel raises as a card
       — and `markTarget` runs on every mouseenter and mouseleave over a proposed
       step. Reading down a list of steps used to raise "allow this host?" for a
       host nothing had been approved on, from a pointer that approved nothing. */
    if (!ask) throw new Error(`${new URL(tab.url).hostname} is not on this browser's ${verb} allowlist.`);
    await refuse(tab.url, verb);
  }
  return tab;
}

/**
 * Refuses a host, and RAISES IT rather than only saying no.
 *
 * Before this, a host missing from a list produced an error in the queue's
 * result and nothing else: the owner had to notice a failed command, read the
 * message, open Settings and type the host in. Measured on a live run, the
 * first attempt to reach an application form died on exactly that, and the
 * second — a `type` — died on the other list, which had never been filled in at
 * all.
 *
 * So the refusal now also files a REQUEST, which the panel raises as a card
 * with the host named and Allow and Deny under it. The command still fails;
 * nothing is retried behind anyone's back.
 *
 * What has not changed, and is the reason this is shaped as it is: the server
 * cannot write these lists. It can now ASK — by queueing work for a host it has
 * not been given — and asking is not getting. Every widening still passes
 * through a person clicking Allow in this browser, and through Chrome's own
 * permission prompt after that.
 *
 * @see `panel.js` — the card, and what Allow actually grants
 */
export async function refuse(rawUrl, verb) {
  const { hostname } = new URL(rawUrl);
  /* Never put on a card: one click would allow a whole suffix, or every site. */
  if (!narrowHost(hostname)) {
    throw new Error(
      `${hostname} is not on this browser's ${verb} allowlist, and it is too broad to be offered for approval.`,
    );
  }
  const { pendingHosts = [] } = await chrome.storage.local.get('pendingHosts');

  const already = pendingHosts.find((row) => row.host === hostname);
  if (already) {
    // One row per host, but remember every verb that has been turned away on
    // it: approving after a refused `type` should not leave reads still broken.
    if (!already.verbs.includes(verb)) already.verbs.push(verb);
    already.askedAt = new Date().toISOString();
  } else {
    pendingHosts.unshift({ host: hostname, verbs: [verb], askedAt: new Date().toISOString() });
  }

  // Bounded: a server queueing junk must not fill this browser's storage with
  // an unbounded list of hosts nobody will ever approve.
  await chrome.storage.local.set({ pendingHosts: pendingHosts.slice(0, 12) });

  throw new Error(
    `${hostname} is not on this browser's ${verb} allowlist. Asked for approval — open the panel to allow or deny it.`,
  );
}

/**
 * Injects `fn` into the work tab and unwraps whatever it returned. The list the
 * caller checked goes along as the last argument, for `pageOp` to check again
 * where the page is.
 */
async function inPage(tabId, fn, args, allowList) {
  const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: fn, args: [...args, allowList] });
  const outcome = injection?.result;
  if (!outcome) throw new Error('The page returned nothing.');
  if (outcome.error) throw new Error(outcome.error);
  return outcome;
}

/* -------------------------------------------------------------------------- */
/* everything that happens inside a page                                       */
/* -------------------------------------------------------------------------- */

/**
 * Every operation this extension performs in a page, as ONE injected function.
 *
 * ## Why one
 *
 * `chrome.scripting.executeScript` serialises the function it is given, so an
 * injected function closes over nothing and cannot call a helper that lives
 * outside it. Four separate functions therefore meant four copies of the same
 * element resolver — the piece that must behave identically whether a step is
 * clicking, typing or drawing a box round its target, and the piece most
 * damaging to get subtly different in one of them.
 *
 * It arrives as a value, returns a plain object, and carries either an answer or
 * an `error` string. Nothing else crosses.
 *
 * ## Refs, and why they beat a CSS selector
 *
 * `read` hands back a numbered list of the things on the page that can be
 * clicked or typed into, and the number is the address: `@r7`. A later step
 * naming `@r7` gets exactly the element that was listed, because the list itself
 * is kept on the page.
 *
 * A CSS selector is a GUESS reconstructed from a description, and on a modern
 * site it is usually a guess about a generated class name that changes on the
 * next deploy. "Nothing on the page matches" was by a distance the most common
 * failure here, and every instance of it was this: the model was asked to
 * describe an element in a language it could only approximate.
 *
 * Selectors still work, and have to — the picker produces one, and a ref does
 * not survive a reload. A target starting with `@` is a ref; anything else goes
 * to `querySelector` as before.
 */
function pageOp(op, target, value, refusedSource, allowedHosts) {
  const REFS = '__pageRelayRefs';
  const GEN = '__pageRelayRefGen';
  const MARK = '__pageRelayMark';

  const clean = (raw) => String(raw ?? '').replace(/\s+/g, ' ').trim();

  /* The allowlist again, from inside the document about to be read or touched.
     The worker looked at the tab before borrowing the foreground and waiting for
     paint, and a page that redirects in between would otherwise be clicked,
     typed into or read on whatever origin it landed on. `hostAllowed`'s rule,
     restated because this function can close over nothing. No list refuses. */
  const host = location.hostname.toLowerCase();
  const secure =
    location.protocol === 'https:' || (location.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1'));
  if (!secure || !(allowedHosts ?? []).some((a) => a === '*' || host === a || host.endsWith(`.${a}`))) {
    return {
      error: `The page is now on ${host || 'an address with no host'}, which is not on this browser's list for this step, so nothing was done.`,
    };
  }

  /**
   * Sets a property the way a real edit does.
   *
   * A framework installs its own `value`/`checked` tracker as an OWN property of
   * the element, so a plain assignment runs THEIR setter, updates the tracker,
   * and the framework concludes nothing changed — the field snaps back a tick
   * later while the step has already reported success. Going through the
   * prototype's setter is what makes React, Vue and friends see a real edit.
   */
  const setNative = (el, prop, val) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), prop)?.set;
    if (setter) setter.call(el, val);
    else el[prop] = val;
  };

  /** The element a target names, or null. Refs first, then plain CSS. */
  const find = (raw) => {
    const wanted = String(raw ?? '');
    if (!wanted) return null;

    if (wanted.startsWith('@')) {
      /* `@r4821-7` is the seventh control of the read that called itself 4821.
         The number in front is a generation, not a count — see where it is
         minted — and it is what makes a stale ref FAIL rather than quietly hit
         whatever now sits at index 7: the list is rebuilt whole on every read,
         so a page that gained one field renumbers every ref after it, and
         `isConnected` cannot see that — the element now at that index is
         perfectly connected. Filling a form is exactly when this bites,
         because a form longer than one proposal is read twice.

         Bare `@r7` and `@7` are still accepted and read against the current
         list: the picker produces one, and so does a model writing its own. */
      const parts = wanted.replace(/^@r?/, '').split('-');
      const index = Number(parts.pop());
      const generation = parts.length ? Number(parts[0]) : window[GEN];
      if (!index || generation !== window[GEN]) return null;

      const found = (window[REFS] ?? [])[index - 1];
      // A ref into a page that has since navigated points at a detached node.
      return found?.isConnected ? found : null;
    }
    try {
      return document.querySelector(wanted);
    } catch {
      return null;
    }
  };

  /**
   * Frames this page embeds from another origin.
   *
   * Every injection on this path targets the top frame only, so a form inside
   * one of these is invisible to all of it: `read` comes back with no fields
   * and a click reports that nothing matches. Both look exactly like an empty
   * page rather than a form sitting one frame over, which is the whole failure.
   * An embedded ATS is the common case, with the company's own careers page as
   * the outer frame.
   *
   * Reaching INTO the frame is the other answer and deliberately not this one.
   * It needs a `webNavigation` grant the manifest does not ask for, and the
   * allowlist is checked against the TAB's url, so injecting into a frame would
   * act on an origin nobody approved. Naming the frame costs no new permission
   * and lands somewhere better: the src is normally the form's own URL, and
   * navigating to it puts that host through the allowlist and the owner's grant
   * like any other host.
   *
   * The `src` ATTRIBUTE reads across origins even though the document behind it
   * does not, which is the only reason this can be done from in here.
   */
  const foreignFrames = () => {
    const found = new Set();
    for (const frame of document.querySelectorAll('iframe[src]')) {
      let url;
      try {
        url = new URL(frame.getAttribute('src'), location.href);
      } catch {
        continue;
      }
      /* Same-origin frames are left out. They are just as unreachable from
         here, but navigating away from the page to reach one is the wrong
         advice. */
      if (url.origin === location.origin) continue;

      /* The protocol rule is `hostAllowed`'s, restated because `pageOp` is
         stringified and can close over nothing. It has to be the same rule: a
         frame named here is a URL the model is being told to `navigate` to, and
         naming an http one hands back a destination that path is bound to
         refuse. That is the "refusal on the wrong grounds, naming a fix that
         would not have helped" `hostAllowed` already learned once, arriving
         from the other end. */
      const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) continue;

      /* This is also what rules out `about:blank`, `data:` and `javascript:`,
         none of which are somewhere to send anybody. */

      /* A frame with no area is not a form, and this is not cosmetic. A page can
         embed a large job board beside a 0x0 tracking pixel, and naming the
         pixel would have handed back a url whose whole purpose is to fire an
         identity sync the moment anything visits it. Telling the model to
         navigate there is worse than saying nothing.

         Measured rather than matched against a list of ad hosts, for the
         reason `reachable` in `jobs.ts` derives its places instead of
         tabulating them. Note this is NOT `operable`'s test: both frames
         report one client rect, so only the box has the answer. */
      const box = frame.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) continue;

      /* Never truncated. A url is atomic in a way the field list's `href` is
         not: this one is handed back for the model to NAVIGATE to, and half of
         one is a destination that does not exist.

         A Greenhouse embed carries a `validityToken` and can run to several
         hundred characters, so a short cap cuts it mid-token. Long is not the
         same as tracking. Anything past 2,000 is beyond what a browser will reliably
         take, so it is dropped whole rather than served broken. */
      if (url.href.length > 2_000) continue;
      found.add(url.href);
      if (found.size >= 5) break;
    }
    return [...found];
  };

  const missing = (raw) => {
    /* A stale ref went stale for its own reasons. Blaming a frame for it would
       send the model off to another URL when what it needs is to read again.

       The second half of the message is there because reading again is NOT
       always the fix, and this used to say it was. A client-rendered form
       re-mounts when its tab changes visibility, and `doExtract` borrows the
       foreground to read a page that came back undrawn and then hands the tab
       straight back — so on LinkedIn's apply modal every ref that read returned
       was already detached by the time the next command ran, and reading again
       produced another set that went stale the same way. Measured: three refs
       out of one read, all three refused, and the three ids out of that same
       read all worked first time. An id lives on the element rather than in
       this file’s bookkeeping, so it survives the re-mount that kills a ref.
       The read already reports one for every control that has one; this is the
       moment somebody needs to be told to use it. */
    if (String(raw ?? '').startsWith('@')) {
      return {
        error:
          `${raw} is not on this page any more. Read the page again for current refs, or, if the ` +
          `page re-renders and they keep going stale, target the id from that read instead: ` +
          `input[id="…"] survives a re-render where a ref does not.`,
      };
    }
    const frames = foreignFrames();
    return {
      error: frames.length
        ? `Nothing on the page matches "${raw}". This page embeds another origin (${frames.join(', ')}) and only the top frame can be reached from here, so navigate to that URL and work in it directly.`
        : `Nothing on the page matches "${raw}".`,
    };
  };

  /**
   * What a person would call this thing, in the order they would read it.
   *
   * `value` is read from a BUTTON only. On a text field the value is whatever
   * the user last typed there — including whatever their password manager
   * filled in — and this string is handed to a language model in the next
   * breath. `pick.js` guards the same case with `secret()`; this path had no
   * guard at all, so an ordinary `<label for>`ed password box, which carries no
   * aria-label and no placeholder, reported its contents as its name.
   */
  const nameOf = (node) => {
    const buttonLabel =
      node.tagName === 'INPUT' && /^(submit|button|reset)$/.test(String(node.type || '').toLowerCase())
        ? node.value
        : '';
    return clean(
      node.getAttribute?.('aria-label') ||
        node.innerText ||
        buttonLabel ||
        node.placeholder ||
        node.getAttribute?.('title') ||
        node.name ||
        '',
    ).slice(0, 120);
  };

  /**
   * What a FIELD is called, which is usually written in a `<label>` beside it
   * rather than on the field itself.
   *
   * `nameOf` cannot look there — it serves buttons and links too — and without
   * this a radio group reads as six controls all called the same thing, because
   * the only name they carry is the `name` attribute they share.
   */
  const labelOf = (node) => {
    const tied = node.id ? document.querySelector(`label[for=${JSON.stringify(node.id)}]`) : null;
    return clean(tied?.innerText || node.closest?.('label')?.innerText || '') || nameOf(node);
  };

  /**
   * What kind of control this is, without the lie the DOM tells about buttons.
   *
   * `HTMLButtonElement.type` is `submit` whenever the attribute is unset, which
   * is most buttons on most pages — a real read of a LinkedIn advert reported
   * its search-expander and its Apply button as submits. That matters now that
   * the model is asked to reason about which controls send a form: a list where
   * everything says `submit` says nothing. A button submits only inside a form,
   * so that is what is reported.
   */
  const typeOf = (node) => {
    /* An explicit `role` beats the tag's own idea of itself. A react-select
       combobox — which is what an ATS uses for country, notice period and every
       yes/no question — is an `<input type="text">` carrying
       `role="combobox"`, and calling that a text box is how a fill types a
       country name into a widget that then commits nothing. Checked before
       `node.type` because for these two `node.type` is the generic answer. */
    const role = String(node.getAttribute?.('role') || '').toLowerCase();
    if (role === 'combobox' || role === 'listbox') return role;

    const declared = String(node.type || role || '').toLowerCase();
    if (node.tagName === 'BUTTON' && declared === 'submit' && !node.form) return 'button';
    return declared;
  };

  /**
   * Whether a control is one a person could actually operate.
   *
   * `getClientRects` is not enough on its own. A react-select field ships a
   * second, anonymous `<input required aria-hidden="true" tabindex="-1">` at
   * `opacity: 0` purely so the browser's own validation has something to fail
   * on — and it has a 435x21 box, so it passes a rects test and arrives in the
   * field list with no label, no id and a `required` flag. On an ATS form
   * that can be several fields: unlabelled,
   * and exactly the sort of thing a model fills in because it is there.
   *
   * `aria-hidden` is the page saying outright that this is not for a person, so
   * that is what is believed — on the control or on anything containing it.
   */
  const drawn = (node) =>
    node.getClientRects().length > 0 &&
    !node.closest?.('[aria-hidden="true"]') &&
    getComputedStyle(node).visibility !== 'hidden' &&
    Number(getComputedStyle(node).opacity) !== 0;

  /**
   * The visible thing a person would click to reach `node`, if `node` itself is
   * not drawn.
   *
   * A radio or checkbox on a styled form is almost never the circle you can
   * see. The input is `opacity: 0` or an off-screen square, and the circle is
   * drawn by CSS on its label. Measured on a live LinkedIn Easy Apply form:
   * three questions, four radios, and `read` reported one text box, because
   * every radio failed the drawn test. The form then refused to advance with
   * "Please make a selection" against a control the pipeline could neither see
   * nor click, and there was nothing in the read to explain why.
   *
   * That pattern is not a LinkedIn quirk, it is how every styled radio on the
   * web is built, so barring it bars every yes/no screening question on every
   * ATS. The visibility rule is still right: it exists to stop a verb acting on
   * something nobody could act on. A hidden input with a VISIBLE label is not
   * that. Clicking the label is the ordinary human gesture, and it is what the
   * browser itself forwards to the input.
   */
  const standIn = (node) =>
    node.labels
      ? [...node.labels].find(drawn) ??
        (node.id ? [...document.querySelectorAll(`label[for="${CSS.escape(node.id)}"]`)].find(drawn) : null) ??
        null
      : null;

  /* A control is operable when it is drawn, or when something visible stands in
     for it. Kept to inputs that a label can actually forward a click to: a
     hidden text box with a visible label is still a text box nobody can type
     into by hand, and the file rule above refuses those on its own terms. */
  const operable = (node) => drawn(node) || Boolean(standIn(node));

  /**
   * A field the page put there to catch a robot.
   *
   * The usual honeypot is hidden, and `operable` already drops those. Workday's
   * is not: it is a perfectly visible text box labelled "Enter website. This
   * input is for robots only", sitting in the field list looking like every
   * other one. Filling it is how a human-driven application gets scored as
   * automated — which is the one outcome this whole pipeline exists to avoid.
   *
   * Matched on phrases rather than on the word "robot" alone, because "Robotics
   * experience" is a real question on a real engineering form.
   */
  const TRAP =
    /honey\s?pot|for robots|robots only|leave (this|the) (field|box|input) (blank|empty)|do not fill (this|in)/i;

  const isTrap = (node) =>
    TRAP.test([labelOf(node), node.name, node.id, node.placeholder, node.getAttribute?.('aria-label')].filter(Boolean).join(' '));

  /**
   * Whether caller-supplied characters may be written into `node`, and why not.
   *
   * One copy for every verb that types. `type` carried this inline and `select`
   * did not — and `select` types: a combobox whose list only renders once it has
   * been filtered gets the wanted string written straight into the live input.
   * So a `select` at a react-select field named `security-code` was the one
   * unchecked path into a field this extension refuses to touch.
   *
   * The ONLY copy of the rule. There was a second, exported one in the worker
   * carrying the whole test suite, and nothing called it. `test-match.mjs` now
   * lifts this block out of the source and asserts against it, so the rule that
   * is tested and the rule that runs are the same characters.
   *
   * It must not depend on the server, the queue or the panel being honest,
   * which is why it lives in here and answers to no setting.
   */
  const refusedField = (node) => {
    const kind = String(node.type || '').toLowerCase();
    if (kind === 'password') return 'that is a password field';
    if (kind === 'file') return 'a file input cannot be typed into';
    if (kind === 'hidden') return 'that field is hidden from the user';
    if (isTrap(node)) return 'that field is a trap for robots, and the page asks for it to be left empty';

    /* The attribute as well as the property: the property reads '' for a token
       the browser does not know, and `cc-anything` is refused. */
    const haystack = [kind, node.name, node.id, node.autocomplete, node.getAttribute('autocomplete'), node.getAttribute('aria-label'), node.placeholder]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    /* Guarded on the source being non-empty: `new RegExp('')` matches
       everything, so a caller that passed no rule would refuse every field
       rather than none.

       Which makes an omitted rule fail OPEN, and that is exactly how it broke.
       `pageOp` is serialised into the page by `executeScript`, so it cannot
       close over the module constant and every call site has to hand it over.
       Seven of the nine passed `''`, which was harmless while a read reported
       only what a field was CALLED. `valueOf` made a read report what it SAID,
       and the read was one of the seven: a one-time code, a sort code or a
       national insurance number, all of them `type="text"`, went into the queue
       row and the transcript and the model with the rule that names them never
       compiled. Every call site passes the rule now. A new one that forgets is
       caught by `test-match.mjs`, which reads this file's own source. */
    return refusedSource && new RegExp(refusedSource, 'i').test(haystack)
      ? 'that field looks like a password, payment or one-time-code field'
      : null;
  };

  /**
   * A question with its own answers subtracted out of it.
   *
   * Split out of `asksOf` and left pure so it can be run without a browser,
   * which is the only way anything in this function gets a check.
   *
   * Answers are removed longest first. "Yes" is a substring of "Yes, with
   * conditions", so removing the short one first leaves ", with conditions"
   * behind, reads as part of the question, and is worse than saying nothing.
   */
  const questionFrom = (groupText, answers) => {
    let text = ` ${clean(groupText)} `;
    for (const answer of [...answers].filter(Boolean).sort((a, b) => b.length - a.length)) {
      text = text.split(answer).join(' ');
    }
    return clean(text).slice(0, 160);
  };

  /**
   * The question a choice belongs to, which its own label never says.
   *
   * A radio's label is the ANSWER. Three questions on LinkedIn's apply modal
   * come back as six controls labelled `Yes No Yes No Yes No`, and the only way
   * to tell which "Yes" answers which question is to count them. Counting is
   * correct right up until the page grows a field, and then it is silently
   * wrong. Two questions on one form can be distinguishable only by position.
   *
   * Found structurally rather than by looking for a `<fieldset>`: the tightest
   * ancestor holding every control that shares this one's `name` is the group,
   * whether the page said so with a fieldset, with `role="group"`, or with the
   * bare divs a component library actually emits. Then the group's text minus
   * the answers is the question.
   *
   * Only for radios and checkboxes. A text box's label already IS its question.
   */
  const asksOf = (node) => {
    const kind = String(node.type || '').toLowerCase();
    if ((kind !== 'radio' && kind !== 'checkbox') || !node.name) return '';

    const selector = `[name=${JSON.stringify(node.name)}]`;
    const siblings = document.querySelectorAll(selector).length;
    if (siblings < 2) return ''; // a lone checkbox is its own question

    let scope = node.parentElement;
    while (scope && scope.querySelectorAll(selector).length < siblings) scope = scope.parentElement;
    if (!scope) return '';

    const asked = questionFrom(scope.innerText, [...scope.querySelectorAll(selector)].map(labelOf));

    /* A group whose container carries nothing but its answers leaves this
       empty, and empty is the honest answer: position stays the only clue, as
       it was before, rather than a wrong question being asserted. */
    return asked;
  };

  /**
   * What a field currently holds.
   *
   * Absent until now, and that absence is why every fill this session had to be
   * checked against a screenshot shrunk too small to read. A `type` verb
   * reports the value it wrote, which is only ever a claim about what it wrote.
   * The next read is the one thing that can contradict it, and it had nothing
   * to say: it reported what each control was CALLED and never what it SAID.
   *
   * Not reported for anything `refusedField` refuses. That rule exists to stop
   * a password being typed in; a read handing the same password back out, into
   * a queue row and a model's context and the server's log, would defeat it
   * from the other direction. One rule, both directions.
   */
  const valueOf = (node) => {
    if (refusedField(node)) return '';

    /* A choice's `value` is the token it would SUBMIT, not what it currently
       says: "on" for a bare checkbox, or a form element URN on LinkedIn. Seen
       live as `{ checked: false, value: "on" }`, which reads as a field holding
       the word "on" and is worse than saying nothing. `checked` is the whole
       answer for these, and it is reported unconditionally. */
    const kind = String(node.type || '').toLowerCase();
    if (kind === 'radio' || kind === 'checkbox') return '';

    if (node.tagName === 'SELECT') return clean(node.selectedOptions?.[0]?.textContent || '').slice(0, 120);
    return clean(node.value ?? '').slice(0, 120);
  };

  /* --- reading ---------------------------------------------------------- */

  if (op === 'read') {
    const root = target
      ? find(target)
      : document.querySelector('main') ?? document.querySelector('article') ?? document.body;
    if (!root) return missing(target);

    const text = clean(root.innerText);

    /* The ref list is rebuilt on every read and kept on the page, so the numbers
       a later step uses are the numbers this read handed out. Hidden controls
       are left out: they are not addressable by a person either, and offering
       them is how a plan ends up clicking something invisible. */
    const visible = Array.from(
      document.querySelectorAll('input, textarea, select, button, [role="button"], a[href], summary'),
    ).filter(operable);

    /* Fields first, then everything else, and only then the cap. The cap used to
       take document order, so a careers page with a thirty-link header and a
       cookie banner spent half its budget before the first input — and anything
       past eighty has no ref at all, which is to say it cannot be filled. A ref
       is an opaque address, so reordering costs nothing. */
    const isField = (node) => /^(input|textarea|select)$/i.test(node.tagName);
    const controls = [...visible.filter(isField), ...visible.filter((node) => !isField(node))].slice(0, 80);

    window[REFS] = controls;

    /* Seeded per document rather than counted from one, because `window` is
       fresh after a navigation: two pages would each call their first read
       generation 1, and a ref left over from the page before would match the
       page after and resolve to whatever now sits at that index — the exact
       silent mis-aim the generation exists to stop. A four-digit seed makes
       that a one-in-nine-thousand coincidence instead of a certainty. */
    if (window[GEN] === undefined) window[GEN] = Math.floor(Math.random() * 9000) + 1000;
    window[GEN] += 1;

    /* Reported on the read as well as on the failure, so the model learns the
       form is elsewhere BEFORE it spends an approved step clicking into a page
       that cannot answer. An empty `fields` list below is otherwise
       indistinguishable from a page that genuinely has no controls. */
    const frames = foreignFrames();

    return {
      url: location.href,
      pageTitle: clean(document.title),
      heading: clean(document.querySelector('h1')?.innerText),
      ...(frames.length ? { frames } : {}),
      /* A hidden tab is not rendered, so anything a page hydrates lazily is
         simply absent from this read — and absent looks exactly like a page
         that never had it. @see the same flag in `scrapers/linkedin-job.js`. */
      ...(document.visibilityState === 'visible' ? {} : { hidden: true }),
      /* Truncated here rather than on the server: this text goes to a language
         model in the next breath, and a whole page of it is mostly navigation. */
      text: text.slice(0, value),
      truncated: text.length > value,
      /* `ref` is the address; everything else is how to recognise it. Kept short
         — this list is re-sent to the model on every round of the turn.

         `autocomplete` is here because it is the ONE field signal that is a
         standard token rather than the site's own prose: `family-name`, `tel`,
         `postal-code`, `address-line1`. A label is whatever the site felt like
         writing, in whatever language it wrote it in. `options` is here because
         without it a `select` step is a guess at the exact wording, and a wrong
         guess costs the whole rest of an approved sequence. */
      fields: controls.map((node, index) => ({
        ref: `@r${window[GEN]}-${index + 1}`,
        tag: node.tagName.toLowerCase(),
        type: typeOf(node),
        name: node.name || '',
        id: node.id || '',
        label: labelOf(node).slice(0, 120),
        /* The question, for a control whose label is only an answer. @see
           `asksOf` — without it a form fill is decided by counting. */
        ...(asksOf(node) ? { asks: asksOf(node) } : {}),
        /* What it says now, so the read after a fill can contradict the fill.
           `checked` unconditionally for a choice, because false is the answer
           that matters there and omitting it reads as "not asked". */
        ...(valueOf(node) ? { value: valueOf(node) } : {}),
        ...(node.type === 'radio' || node.type === 'checkbox' ? { checked: Boolean(node.checked) } : {}),
        ...(node.autocomplete ? { autocomplete: node.autocomplete } : {}),
        /* Where a link GOES, which is the one thing about a link worth knowing
           and was the one thing never reported. Without it the only way to
           follow "Apply on company website" was to click it blind — and that
           link is `target="_blank"`, so the click opened a tab this extension
           does not own, the work tab stayed on the advert, and `doClick`
           reported success for a navigation nobody could reach. Handed back
           instead, the destination can be navigated to by name, which is also
           the path that names the host to the owner before anything loads. */
        ...(node.tagName === 'A' && node.href ? { href: String(node.href).slice(0, 300) } : {}),
        ...(node.required ? { required: true } : {}),
        /* Named in the list as well as refused at the point of typing: a step
           proposing this is a step the owner should decline, and the panel can
           only show what the read reported. */
        ...(isTrap(node) ? { trap: true } : {}),
        ...(node.tagName === 'SELECT'
          ? { options: [...node.options].slice(0, 15).map((option) => clean(option.textContent)) }
          : {}),
        ...(node.disabled ? { disabled: true } : {}),
      })),
    };
  }

  /* --- pointing at something the human has to approve -------------------- */

  if (op === 'mark') {
    document.getElementById(MARK)?.remove();
    if (!target) return { cleared: true };

    const node = find(target);
    if (!node) return missing(target);

    /* A hidden control gets its nearest ancestor that has a size.
       The commonest gate of all is a résumé upload, and every one of them is a
       styled button with the real `input[type=file]` hidden behind it — so
       outlining the input itself draws a 0x0 box in the corner of the page,
       which is worse than drawing nothing: it says "look here" about a place
       with nothing to look at. The ancestor is the thing the user would click. */
    let sized = node;
    let rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      for (let up = node.parentElement; up; up = up.parentElement) {
        const outer = up.getBoundingClientRect();
        if (outer.width && outer.height) {
          sized = up;
          rect = outer;
          break;
        }
      }
    }

    /* Scrolled to only when it is not already on screen — a box that jumps the
       page on every hover is worse than no box — and scrolled BEFORE the box is
       measured for. `position: fixed` is viewport-relative and does not follow a
       scroll, so drawing first and scrolling after left the outline pinned where
       the target used to be, in the one case the outline exists for: a control
       off screen. `instant` because a page with `scroll-behavior: smooth` would
       otherwise still be animating when the rect below is read. */
    if (rect.top < 0 || rect.bottom > innerHeight) {
      sized.scrollIntoView({ block: 'center', behavior: 'instant' });
      rect = sized.getBoundingClientRect();
    }

    const box = document.createElement('div');
    box.id = MARK;
    box.style.cssText =
      'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #b26a00;' +
      'background:rgba(178,106,0,.16);border-radius:3px;' +
      `top:${rect.top}px;left:${rect.left}px;width:${rect.width}px;height:${rect.height}px`;
    document.body.append(box);

    /* Removes itself. The panel clears this on mouseleave, but the panel can be
       closed mid-hover, and an outline nothing can get rid of is a defaced page. */
    setTimeout(() => document.getElementById(MARK)?.remove(), 15_000);
    return { marked: nameOf(node) };
  }

  /* --- waiting ----------------------------------------------------------- */

  if (op === 'waitFor') {
    return new Promise((resolve) => {
      const deadline = Date.now() + Math.min(Number(value) || 10_000, 30_000);
      const look = () => {
        if (find(target)) return resolve({ appeared: target });
        if (Date.now() > deadline) return resolve({ error: `"${target}" did not appear in time.` });
        setTimeout(look, 200);
      };
      look();
    });
  }

  /* --- acting ------------------------------------------------------------ */

  const node = find(target);

  if (op === 'scroll') {
    // No target scrolls the window, which is what "scroll down" usually means.
    if (!target) {
      scrollBy({ top: Number(value) || innerHeight * 0.8, behavior: 'instant' });
      return { scrolled: 'the page' };
    }
    if (!node) return missing(target);
    node.scrollIntoView({ block: 'center' });
    return { scrolled: nameOf(node) };
  }

  if (!node) return missing(target);

  /* Refused for what it IS, before the guard below asks whether it is drawn.
     Clicking a file input opens the operating system's own picker, which is a
     modal window this extension cannot see, cannot fill and cannot dismiss —
     `doClick` then waits out its load timeout behind it. A file is chosen by
     the person, the way a password is typed by the person.

     Above the visibility guard because an ATS hides the real control behind a
     styled button: an ATS's résumé input is `opacity: 0` under Upload Resume, so
     the guard answered the one refusal this whole gate exists for with "not
     visible" — true, useless, and not the reason. The owner reading the card
     needs to be told a file is wanted. Applies to every acting verb now rather
     than to `click` alone, which only ever meant that `type` said something
     different about the same control. */
  if (String(node.type || '').toLowerCase() === 'file') {
    return { error: 'Refused: a file has to be chosen by you.' };
  }

  /* What the read refuses to report, the acting verbs refuse to touch.
     `operable` filtered the field list and nothing consulted it on the way back
     in, so every verb below could reach a control a person cannot see. Two ways
     that happened, both silent:

      - by CSS selector, at a control `read` had already dropped, so the model
        was told the field did not exist and clicked it anyway;
      - by ref, after an SPA step change. `find()` rejects a stale GENERATION
        and a DETACHED node, and a wizard that hides step one rather than
        removing it defeats both — the node is still connected, the generation
        is still current, and the click lands on the previous step's control.

     `scroll` is above this on purpose: scrolling towards something not yet
     drawn is how a page is made to draw it. `mark` resolves its own node
     earlier for the same reason, since the whole point of the outline is to
     point at a control the owner then has to find. */
  if (!operable(node)) {
    return {
      error:
        `Refused: "${target}" is on this page but not visible, so it is not a control anyone could be ` +
        `acting on. Read the page again and work from the fields it reports.`,
    };
  }

  if (op === 'click') {
    /* Click what a person would click. An `opacity: 0` radio behind a styled
       label is reached by clicking the label, and `node.click()` on the input
       does work, but it skips the label's own handlers, which is where a
       framework often parks the state change. Scroll to whichever one is
       actually on screen, for the same reason. @see `standIn`. */
    const target = drawn(node) ? node : (standIn(node) ?? node);
    target.scrollIntoView({ block: 'center' });
    target.click();
    return {
      clicked: nameOf(node) || node.tagName.toLowerCase(),
      tag: node.tagName.toLowerCase(),
      ...(target === node ? {} : { via: 'label' }),
    };
  }

  /**
   * Drives a combobox: an input with a list behind it rather than a real
   * <select>, which is what an ATS uses for country, notice period and every
   * yes/no question on the form.
   *
   * Every line here was settled against a live react-select on a Greenhouse
   * form, and three of them contradict what the ARIA pattern suggests:
   *
   *  - `.click()` on the control does NOTHING. It opens on a real pointer
   *    press, so the gesture is dispatched rather than the convenience method.
   *    This is the same lesson as the tick boxes above, in the other direction.
   *  - `aria-controls` and `aria-owns` are both null, so the listbox cannot be
   *    reached the way the pattern says it can. What does scope the options to
   *    THIS combobox is that each option's id contains the input's own.
   *  - Success is the control's text CHANGING, not matching the label that was
   *    clicked. A dial-code picker offers "United States +1" and then
   *    displays "+1"; matching on the label reported a correctly filled field
   *    as a failure, and the model would have set it twice.
   *
   * It polls rather than reading once, for the same reason `type` reads back at
   * all: React re-renders the control a tick or more after the click, and a
   * single read caught the value it held before.
   */
  async function driveCombobox(node, wanted) {
    const control = node.closest('[class*="control"]') || node.parentElement;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    const press = (element) => {
      for (const kind of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        const Ev = kind.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
        element.dispatchEvent(new Ev(kind, { bubbles: true, cancelable: true, view: window, button: 0 }));
      }
    };

    /* Scoped by id first. Two comboboxes cannot both be open, so the loose
       fallback is safe — but an id match is exact, and free. */
    const options = () => {
      const own = node.id ? [...document.querySelectorAll(`[role="option"][id*="${node.id}"]`)] : [];
      return own.length ? own : [...document.querySelectorAll('[role="option"]')];
    };

    const settle = async (test, ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if (test()) return true;
        await wait(60);
      }
      return false;
    };

    const before = clean(control.textContent);
    node.scrollIntoView({ block: 'center' });
    node.focus();
    if (node.getAttribute('aria-expanded') !== 'true') press(control);
    let open = await settle(() => options().length > 0, 2_000);

    /* A list that renders nothing until it is filtered — an async source, or one
       long enough that the widget refuses to draw it whole. Typing is safe here
       in a way it is not on its own: this filters, and the click below is still
       what chooses. */
    if (!open && node.tagName === 'INPUT') {
      /* This is the one branch of `select` that writes characters into a live
         field, so it answers to the same rule `type` does. */
      const refusal = refusedField(node);
      if (refusal) {
        return { error: `Refused: ${refusal}. Its list did not open, and filtering it means typing into it.` };
      }
      setNative(node, 'value', wanted);
      node.dispatchEvent(new Event('input', { bubbles: true }));
      open = await settle(() => options().length > 0, 2_000);
    }
    if (!open) {
      return { error: `${labelOf(node)} did not open its list, so nothing could be chosen from it.` };
    }

    const listed = options();
    const lower = wanted.toLowerCase();
    const hit =
      listed.find((o) => clean(o.textContent).toLowerCase() === lower) ??
      listed.find((o) => clean(o.textContent).toLowerCase().startsWith(lower)) ??
      listed.find((o) => clean(o.textContent).toLowerCase().includes(lower));

    /* The options only exist while the list is open, so a read cannot have
       listed them in advance. This error IS the field's option list, and the
       one chance the model gets to name a label the widget actually holds. */
    if (!hit) {
      return {
        error: `"${wanted}" is not one of the options. They are: ${listed
          .slice(0, 25)
          .map((o) => clean(o.textContent))
          .join(', ')}`,
      };
    }

    const label = clean(hit.textContent);

    /* Already the answer, which the widget says exactly rather than by how it
       renders. Read-back below is change-detection, so clicking this would set
       the right value, see nothing change, and report a failure over a field
       that was correct — and the model would retry it forever. Guessing from
       the displayed text instead would be worse: a dial-code control shows
       "+1", which is a substring of both "United States +1" and
       "Anguilla +1". */
    if (hit.getAttribute('aria-selected') === 'true') {
      /* Closing it is the awkward part, and three ways do not work: a synthetic
         Escape is ignored, a mousedown alone is ignored, and the full press
         toggles twice and lands open again. What does work is clicking the
         option that is already chosen - the widget closes and keeps the value.
         All four observed on a real form rather than reasoned about.

         Except on a MULTI select, where the same click removes the value it is
         confirming. There the list is left open and said so, which the next
         read can live with and a wrongly emptied field cannot. */
      if (!node.closest('[class*="is-multi"]')) {
        hit.click();
        await settle(() => node.getAttribute('aria-expanded') !== 'true', 1_500);
      }
      return {
        chose: label,
        shows: before.slice(0, 120),
        already: true,
        listLeftOpen: node.getAttribute('aria-expanded') === 'true',
        on: labelOf(node),
      };
    }

    /* A plain click, NOT the press above: the option's own handler is a click,
       and firing a whole pointer sequence at it is a second gesture the widget
       does not expect. Opening and choosing are asymmetric. */
    hit.click();

    const took = await settle(() => clean(control.textContent) !== before, 2_000);
    if (!took) {
      return {
        error: `Clicked "${label}" but ${labelOf(node)} still reads "${before.slice(0, 60)}" - the widget did not take it.`,
      };
    }
    return { chose: label, shows: clean(control.textContent).slice(0, 120), on: labelOf(node) };
  }

  if (op === 'select') {
    const chosenType = String(node.type || '').toLowerCase();

    /* Before the <select> guard below, because a combobox is an <input> and
       would otherwise be turned away as "not a dropdown" - which is how it
       reached `type`, the one verb that cannot fill it, in the first place. */
    if (String(node.getAttribute('role') || '').toLowerCase() === 'combobox') {
      const wanted = clean(value);
      if (!wanted) return { error: 'A combobox is filled by choosing, so it needs the label to choose.' };
      return driveCombobox(node, wanted);
    }

    /* A tick box is CHOSEN, not typed into, so it belongs to this verb. It has
       to: `type` used to accept a checkbox, write the string to its `value`
       attribute, leave `checked` untouched and report success — and a form that
       looks filled and is not is worse than one that errored. Every application
       form has these: "are you over 18", "I have read the privacy
       notice", right-to-work yes/no. */
    if (chosenType === 'checkbox' || chosenType === 'radio') {
      const wanted = clean(value);

      /* Ticked by CLICKING it, which is the one thing that works everywhere.
         `checked` looks like the `value` case two paragraphs down, and is not:
         React derives a checkable's onChange from the click event rather than
         from `change`, so setting the property and dispatching `change` leaves
         the framework believing the box is still as it was — and its next
         render puts it back, after this returned `{ checked: true }`. A
         synthetic click fires input and change by itself and reaches the
         click-based handler too. It cannot submit anything: a tick box is not
         a submit control, and this is exactly the gesture the owner would make.

         Only when the state is wrong, because a click TOGGLES: clicking a box
         that is already ticked unticks it. */
      if (chosenType === 'checkbox') {
        const off = /^(no|false|off)$/i.test(wanted);
        if (node.checked === off) node.click();
        return { checked: node.checked, on: labelOf(node) };
      }

      /* One radio is a handle on its whole group: each member was listed as its
         own ref, so the ref that came back may not be the one wanted. */
      const group = node.name
        ? [...(node.form ?? document).querySelectorAll(`input[type="radio"][name=${JSON.stringify(node.name)}]`)]
        : [node];
      const wantedLower = wanted.toLowerCase();
      const chosen =
        group.find((radio) => labelOf(radio).toLowerCase() === wantedLower) ??
        group.find((radio) => radio.value.toLowerCase() === wantedLower) ??
        group.find((radio) => labelOf(radio).toLowerCase().includes(wantedLower));

      if (!chosen) {
        return {
          error: `"${wanted}" is not one of the choices. They are: ${group.map((radio) => labelOf(radio)).join(', ')}`,
        };
      }

      // Clicked, for the same reason. A radio does not toggle, so guard on it
      // already being the one chosen rather than on a desired state.
      if (!chosen.checked) chosen.click();
      return { chose: labelOf(chosen), checked: chosen.checked };
    }

    if (node.tagName !== 'SELECT') return { error: `${target} is a ${node.tagName.toLowerCase()}, not a dropdown.` };

    /* Matched on what the user would have read, then on the underlying value.
       A model told "choose United Kingdom" has the label, not the country code. */
    const wanted = String(value ?? '');
    const option =
      [...node.options].find((o) => clean(o.textContent).toLowerCase() === wanted.toLowerCase()) ??
      [...node.options].find((o) => o.value === wanted) ??
      [...node.options].find((o) => clean(o.textContent).toLowerCase().includes(wanted.toLowerCase()));

    if (!option) {
      return {
        error: `"${wanted}" is not one of the options. They are: ${[...node.options]
          .slice(0, 25)
          .map((o) => clean(o.textContent))
          .join(', ')}`,
      };
    }

    setNative(node, 'value', option.value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    // Read back, not echoed: `selected` is what the dropdown now says.
    return { selected: clean(node.options[node.selectedIndex]?.textContent) };
  }

  if (op === 'press') {
    const key = String(value || 'Enter');
    node.focus();
    for (const kind of ['keydown', 'keypress', 'keyup']) {
      node.dispatchEvent(new KeyboardEvent(kind, { key, bubbles: true, cancelable: true }));
    }

    /* A search box is submitted by its form, not by the keystroke: a synthetic
       Enter is not trusted, so no browser default fires. `requestSubmit` runs
       the page's own validation and submit handler, which is what a real Enter
       would have reached. */
    if (key === 'Enter' && node.form) node.form.requestSubmit?.();
    return { pressed: key, on: nameOf(node) };
  }

  if (op === 'type') {
    const type = String(node.type || '').toLowerCase();

    const refusal = refusedField(node);
    if (refusal) return { error: `Refused: ${refusal}.` };

    /* Typing into a tick box writes its `value` ATTRIBUTE and leaves `checked`
       alone, so it did nothing and said it had. Sent back rather than silently
       redirected: the model should learn which verb this control takes. */
    if (type === 'checkbox' || type === 'radio') {
      return { error: `Refused: a ${type} is chosen with select, not typed into.` };
    }

    /* A combobox is a text box only in the sense that characters go into it.
       Those characters FILTER a list, and the answer is whatever is then chosen
       from that list — react-select parks the real value in a separate hidden
       `required` input. Typing here leaves the field looking filled and reading
       empty, which is the exact failure this verb was tightened to stop. On a
       real ATS form every yes/no question and every country picker is one.

       `select` drives these now — it opens the list and clicks the option,
       which is the only gesture that sets one. Refused here rather than
       redirected, so the model learns which verb the control takes instead of
       being quietly rescued. */
    if (String(node.getAttribute('role') || '').toLowerCase() === 'combobox') {
      return {
        error:
          'Refused: that is a combobox, not a text box — typing filters its list but chooses nothing. ' +
          'Use select with the option label instead.',
      };
    }

    node.scrollIntoView({ block: 'center' });
    node.focus();

    if (node.isContentEditable) node.textContent = value;
    else setNative(node, 'value', value);

    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));

    /* Validation that runs on blur — Formik, react-hook-form's onBlur mode,
       Angular Material — never fires for the LAST field of a sequence, because
       nothing focuses anything after it. The user is then shown a filled form
       with its final field flagged as untouched. */
    node.blur();

    /* Read back rather than echoing the length of what was offered. The spec's
       value-sanitisation blanks an `<input type=number>` handed "£30–35k" and an
       `<input type=date>` handed "three months' notice", and both used to report
       a confident `{ typed: 22 }` over an empty box.

       ponytail: catches sanitisation and a rejected value synchronously. A
       framework that reverts does so a tick later, so this cannot see it — the
       fix for that is the prototype setter above, not this line. */
    return { typed: String(value).length, into: target, value: node.isContentEditable ? node.textContent : node.value };
  }

  return { error: `This browser does not know how to "${op}" in a page.` };
}

/* -------------------------------------------------------------------------- */
/* the verbs                                                                   */
/* -------------------------------------------------------------------------- */

async function doNavigate(target, allowList) {
  if (!hostAllowed(target, allowList)) await refuse(target, 'reading');

  /* A host permission is a separate grant from the allowlist, and without it
     every later injection fails with an opaque "cannot access the contents of
     the page". Checked here so the message names the actual fix. */
  const { protocol, hostname } = new URL(target);
  if (!(await chrome.permissions.contains({ origins: [`${protocol}//${hostname}/*`] }))) {
    throw new Error(`This browser has no access grant for ${hostname}. Open the extension and press Save to request it.`);
  }

  const tab = await ensureWorkTab(target);
  await chrome.tabs.update(tab.id, { url: target });
  await waitForLoad(tab.id);

  /* Noted AFTER the load and read off the tab, not copied from `target`: the
     URL asked for and the URL arrived at are different on any site that
     redirects, and LinkedIn does it on the one URL this pipeline uses most —
     /jobs/view/<id>/apply/ settles back to the plain permalink. `recallOwnTab`
     compares against what the tab is showing, so recording the request instead
     of the result would fail to recognise this extension's own tab every time. */
  const settled = await chrome.tabs.get(tab.id).catch(() => null);
  await rememberOwnTab(tab.id, settled?.url ?? target);

  return { url: target };
}

async function doRead(server, key, allowList) {
  const tab = await currentWorkTab(allowList, 'read');

  const reader = scraperFor(tab.url);
  if (!reader) throw new Error('That page cannot be read.');

  const scrape = () => scrapeAllowed(tab, reader.file, allowList);

  let data = await scrape();

  /* Same borrow as `doExtract`, and it matters more here: this path SAVES. A
     capture taken from an undrawn tab becomes the record the fit score and the
     tailored CV are built from, and stays wrong long after the tab is closed.
     The refusal below is what happens when even the foreground read comes back
     without a description. */
  if (data?.hidden && !data.description) {
    data = await inForeground(tab, async () => {
      await new Promise((resolve) => setTimeout(resolve, HYDRATE_MS));
      return scrape();
    });
  }
  if (!data || typeof data !== 'object' || !Object.keys(data).length) {
    throw new Error('The reader found nothing on that page.');
  }

  /* A capture is SAVED, and everything downstream — the fit score, the tailored
     CV — is computed from what got saved. So a half-read advert is not a thin
     answer to one question; it is a wrong record that keeps being wrong long
     after the tab is closed.

     The readiness gate inside the scraper cannot catch this: it accepts
     `rawText` when `description` is empty, and in a hidden tab the top card
     alone clears its threshold. So the refusal belongs here, where the decision
     to persist is made, and it names the actual fix rather than reporting a
     short advert as a successful read. */
  if (data.hidden && !data.description) {
    throw new Error(
      'Only the header of that page could be captured: its description never rendered, even ' +
        'with the tab brought to the front. Saving it would put half an advert into the record, ' +
        'where the fit score and the CV are built from it. Check the page by hand.',
    );
  }

  const response = await fetch(`${server}/api/admin/ingest`, {
    credentials: 'omit',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ source: reader.source, url: tab.url, data }),
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload?.error ?? `The server answered ${response.status}.`);

  // The capture id, so whoever queued the read can go and fetch what came back.
  return { captureId: payload?.id ?? '', source: reader.source, url: tab.url };
}

/**
 * Runs a scraper and then looks where the tab is. A file injection takes no
 * arguments, so a scraper cannot check from inside the page: what it read is
 * thrown away if the tab has left the origin it was checked on.
 */
async function scrapeAllowed(tab, file, allowList) {
  const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [file] });
  const now = (await chrome.tabs.get(tab.id).catch(() => null))?.url ?? '';
  if (!hostAllowed(now, allowList) || new URL(now).origin !== new URL(tab.url).origin) {
    throw new Error('The page moved while it was being read, so what was read was discarded.');
  }
  return injection?.result;
}

/**
 * Reads the work tab for the assistant, text plus refs.
 *
 * `pageOp`'s reader is generic by necessity — it is serialised into the page and
 * can close over nothing, so its idea of "the content" is `main`, then
 * `article`, then `body`. On a LinkedIn advert that is wrong in the specific
 * way `scrapers/linkedin-job.js` was written to fix: `main` on a logged-in
 * `/jobs/view/` page carries the similar-jobs rail and the footer, so a read of
 * one advert came back with two thousand characters of OTHER adverts and hit
 * the truncation limit before the description was finished.
 *
 * So when no explicit selector was asked for, the matching scraper runs too and
 * its `rawText` — which is the advert's own pane — replaces the generic text.
 * Running the scraper rather than teaching this file LinkedIn's selectors is
 * the point: there is one place that knows how to scope a page per source, and
 * a second copy would be the one that rots.
 *
 * The generic read still runs, because `fields` — and the refs in it — is where
 * a proposed step gets its target, and no scraper returns those.
 */
async function doExtract(target, allowList) {
  const tab = await currentWorkTab(allowList, 'read');
  const readNow = () => inPage(tab.id, pageOp, ['read', target || '', 8_000, REFUSED_FIELD_SOURCE], allowList);

  let generic = await readNow();

  /* A hidden tab is not drawn, so a page that hydrates its content lazily hands
     back its header and nothing else. Retried in front rather than reported
     thin: the second read is the one worth having, and the borrow is skipped
     entirely for every page that rendered fine the first time. */
  if (generic.hidden) {
    generic = await inForeground(tab, async () => {
      await new Promise((resolve) => setTimeout(resolve, HYDRATE_MS));
      return readNow();
    });
  }

  // An explicit selector is the caller being specific; do not second-guess it.
  const scraper = target ? null : scraperFor(tab.url);
  if (!scraper || scraper === FALLBACK) return generic;

  // A scraper whose selectors have all rotted returns nothing useful. The
  // generic read is the safety net, so fall back rather than fail the command.
  // The same for a page that moved meanwhile: the scraper's text is discarded,
  // and the generic read was checked inside its own document.
  const data = await scrapeAllowed(tab, scraper.file, allowList).catch(() => null);
  const scoped = data?.rawText;
  if (!scoped) return generic;

  return {
    ...generic,
    source: scraper.source,
    text: scoped.slice(0, 8_000),
    truncated: scoped.length > 8_000,
  };
}

/**
 * Runs a page operation with the page actually being drawn.
 *
 * Chrome renders nothing in a hidden tab, so on a client-rendered site the
 * elements a verb is aimed at may not exist yet — and "not there" is
 * indistinguishable from "gone". Seen live: an `extract` succeeded on a page and
 * the `waitFor` immediately after it timed out looking for a container that was
 * by then present, because the read had borrowed the foreground and the wait had
 * not.
 *
 * ## Before, not after
 *
 * `doExtract` recovers by reading again when the first read came back undrawn.
 * That is safe because reading twice is reading. It is NOT safe here: retrying a
 * `click` that may already have landed is how a form gets submitted twice, which
 * is the single failure this extension is most shaped to avoid. So the tab is
 * brought forward FIRST and the operation runs once, under conditions where its
 * result can be trusted.
 *
 * The borrow is still conditional — a tab already in front pays nothing, and
 * `inForeground` puts the user's tab back either way.
 *
 * Not used by `markTarget`, deliberately: that one fires while somebody hovers a
 * proposed step in the panel, and yanking a tab to the front on hover would be
 * worse than the outline being drawn out of sight.
 */
async function inRenderedPage(tab, fn, args, allowList) {
  const [before] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (before?.id === tab.id) return inPage(tab.id, fn, args, allowList);

  return inForeground(tab, async () => {
    await new Promise((resolve) => setTimeout(resolve, HYDRATE_MS));
    return inPage(tab.id, fn, args, allowList);
  });
}

async function doClick(target, actList) {
  const tab = await currentWorkTab(actList, 'interaction');
  const outcome = await inRenderedPage(tab, pageOp, ['click', target, '', REFUSED_FIELD_SOURCE], actList);

  /* A click is usually a navigation. Waiting for one here means the next
     command reads the page the click produced rather than the one it left. A
     click that navigates nowhere simply times out into the same result. */
  await waitForLoad(tab.id, 8_000).catch(() => {});
  return outcome;
}

async function doType(target, text, actList) {
  const tab = await currentWorkTab(actList, 'interaction');
  return inRenderedPage(tab, pageOp, ['type', target, text, REFUSED_FIELD_SOURCE], actList);
}

/**
 * Enter, Tab, Escape — the keys a form is finished with.
 *
 * An acting verb, and it has to be: pressing Enter in a search box is a
 * submission, which is the same irreversible thing a click on the button beside
 * it would have been. Without this, a form with no visible submit control — and
 * a great many of them have none — could be filled in and never sent, which is
 * the worst of both halves.
 */
async function doPress(target, key, actList) {
  const tab = await currentWorkTab(actList, 'interaction');
  const outcome = await inRenderedPage(tab, pageOp, ['press', target, key || 'Enter', REFUSED_FIELD_SOURCE], actList);
  await waitForLoad(tab.id, 8_000).catch(() => {});
  return outcome;
}

/** Choosing from a dropdown. Acting, for the same reason typing is. */
async function doSelect(target, value, actList) {
  const tab = await currentWorkTab(actList, 'interaction');
  return inRenderedPage(tab, pageOp, ['select', target, value, REFUSED_FIELD_SOURCE], actList);
}

/**
 * Scrolling, which reads rather than acts.
 *
 * Nothing on a page is submitted by being scrolled to, and plenty of pages load
 * the part worth reading only once it is approached — an advert whose
 * description appears on scroll used to be unreadable rather than merely long.
 */
async function doScroll(target, amount, allowList) {
  const tab = await currentWorkTab(allowList, 'read');
  return inRenderedPage(tab, pageOp, ['scroll', target || '', amount || 0, REFUSED_FIELD_SOURCE], allowList);
}

/** Waits for something to turn up, for a page that renders after it loads. */
async function doWaitFor(target, ms, allowList) {
  const tab = await currentWorkTab(allowList, 'read');
  if (!target) throw new Error('waitFor needs something to wait for.');
  return inRenderedPage(tab, pageOp, ['waitFor', target, Math.min(ms || 10_000, 30_000), REFUSED_FIELD_SOURCE], allowList);
}

/**
 * Back, for a step that went somewhere it should not have.
 *
 * Checked against the READ list before and after: going back is a navigation,
 * and the page it lands on is one this browser is about to be asked to read.
 */
async function doBack(allowList) {
  const tab = await currentWorkTab(allowList, 'read');
  await chrome.tabs.goBack(tab.id);
  await waitForLoad(tab.id, 8_000).catch(() => {});

  const after = await chrome.tabs.get(tab.id).catch(() => null);
  if (!after?.url || !hostAllowed(after.url, allowList)) {
    throw new Error('Going back left a page this browser is not allowed to read.');
  }
  return { url: after.url };
}

/**
 * How long a page gets to hydrate once it can finally see itself.
 *
 * Chrome resumes rendering the moment a tab becomes active, but the work that
 * was waiting on it — an IntersectionObserver, a deferred fetch, a framework's
 * first paint — takes a beat after that. Measured on a LinkedIn advert, the
 * description lands well inside this; the scrapers retry on top of it anyway.
 */
const HYDRATE_MS = 1_500;

/**
 * Runs `fn` with the work tab in front, and puts the user's tab back after.
 *
 * ## Why this is not a policy violation
 *
 * `ensureWorkTab` opens the work tab with `active: false` so a polling loop
 * never steals focus mid-typing, and that is right. What was wrong was
 * concluding that the tab may therefore NEVER come forward: Chrome runs no
 * rendering steps for a hidden tab, so anything hydrated lazily is simply
 * absent, and the read comes back looking like a page that never had a
 * description rather than one that was never drawn.
 *
 * The two are not in conflict once the borrow is CONDITIONAL. A page that reads
 * fine in the background never triggers this and the user's focus is never
 * touched — which is the overwhelming majority of reads. Only a page that came
 * back unrendered gets the foreground, for about a second and a half, and the
 * tab that was in front goes back afterwards whether `fn` threw or not.
 *
 * There is no third option. Chrome exposes no way to render a hidden tab, so
 * the choice is a brief visible borrow or permanently thin data — and thin data
 * is saved, scored and turned into a CV, which is the more expensive of the two
 * by a wide margin.
 */
async function inForeground(tab, fn) {
  const [before] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (before?.id === tab.id) return fn(); // already in front; nothing to borrow or restore

  await chrome.tabs.update(tab.id, { active: true });
  try {
    return await fn();
  } finally {
    if (before?.id !== undefined) await chrome.tabs.update(before.id, { active: true }).catch(() => {});
  }
}

/**
 * Captures the front tab once it has actually painted.
 *
 * A tab that was activated a moment ago has no frame for the compositor to read
 * yet, and `captureVisibleTab` answers that with `Failed to capture tab: image
 * readback failed` — which names a broken capture rather than a tab that simply
 * was not on screen at the instant it was asked for. The first live `shot` this
 * extension ever took died on it.
 *
 * There is no event for "this tab has painted", so this retries on a short
 * backoff — but the backoff has to clear Chrome's own rate limit as well as the
 * compositor. `captureVisibleTab` is capped at roughly two calls a second per
 * window, and the gaps here used to be 150ms then 350ms then 350ms: three calls
 * inside 850ms, which is over the cap on its own. Observed on a live run, the
 * retry loop written to survive a missing frame spent all three attempts
 * failing with `MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND` instead, and reported
 * it as a window nobody could see. That is the whole of the "shot came back
 * empty, unexplained" this file was carrying.
 *
 * 150ms for the first paint, then well clear of the quota window. Still under
 * two seconds, so a genuinely uncapturable window — minimised, or on a virtual
 * desktop that is not showing — still fails while somebody is watching.
 */
async function captureWhenPainted(windowId, attempts = 3) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 150 : 700));
    try {
      return await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 60 });
    } catch (error) {
      last = error;
    }
  }
  /* Two failures that look alike and are not. The quota is this extension
     asking too fast — a `shot` queued right behind another one — and waiting
     fixes it. A window nobody can see is the owner's to fix, and telling them
     to go looking at desktops when the real answer was "wait a second" is how
     an afternoon goes. */
  if (/CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/i.test(last?.message ?? '')) {
    throw new Error(
      "Chrome's screenshot rate limit was hit. It allows about two a second per window. " +
        'Wait a moment and ask for the shot again.',
    );
  }

  throw new Error(
    `${last?.message ?? 'The tab could not be captured.'} The work tab was brought to the front, so ` +
      'this usually means its window is minimised or on a desktop that is not currently showing.',
  );
}

/**
 * A picture of what is on screen.
 *
 * The one thing the text reader structurally cannot supply: a chart, a rendered
 * PDF, a layout question, a page whose meaning is in where things are rather
 * than in what they say. `captureVisibleTab` only ever captures the tab in
 * front, so the work tab is brought forward for the shot and the tab that was
 * there is put back — a screenshot is not worth stealing somebody's window over.
 *
 * JPEG at a middling quality, because this crosses the wire twice: once to the
 * server and once into a model's context.
 */
async function doShot(allowList) {
  const tab = await currentWorkTab(allowList, 'read');

  /* `captureVisibleTab` takes `<all_urls>` or `activeTab`, and NOT a host
     permission for the page it is pointed at — which is the only kind this
     extension normally holds. `activeTab` comes with a user gesture on a
     particular tab, and the work tab is one this extension opened in the
     background, so it never has it either.

     Checked here so the refusal names the switch that fixes it. Without this
     the queue reported Chrome's own words — "Either the '<all_urls>' or
     'activeTab' permission is required" — which reads as a bug in this
     extension rather than as a grant nobody has been asked for. */
  if (!(await chrome.permissions.contains({ origins: ['<all_urls>'] }))) {
    throw new Error(
      'This browser has not been allowed to take screenshots. Open the panel, and under ' +
        'Remote control switch on "Let it take screenshots" — Chrome grants that as read ' +
        'access to every page, which is why it is off by default.',
    );
  }

  return inForeground(tab, async () => {
    const shot = await captureWhenPainted(tab.windowId);

    /* Checked AFTER the capture, against the tab that was actually in front.
       `captureVisibleTab` is window-scoped: it photographs whatever the window
       is showing when the pixels are read, not the tab this was aimed at. The
       borrow, the paint wait and up to three capture attempts are a second or
       so in which the user can switch tabs or the page can redirect itself —
       and the picture came back labelled with the allowlisted url and title
       either way, which is a photograph of one page presented as another. */
    const [front] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (front?.id !== tab.id) {
      throw new Error('Another tab came to the front while the screenshot was being taken, so it was discarded.');
    }
    if (!hostAllowed(front.url ?? '', allowList)) {
      throw new Error('The page moved somewhere this browser is not allowed to read, so the screenshot was discarded.');
    }

    const image = await shrink(shot);
    /* A failure to produce something carryable is reported as a failure. The
       alternative — handing back a picture too large for the queue — fails
       later, further away, and as something that looks like a broken queue. */
    if (!image) throw new Error('The screenshot could not be reduced to a size this queue can carry.');
    return { image, url: front.url, pageTitle: front.title ?? '' };
  });
}

/** The most base64 a screenshot may become. The queue carries it as JSON. */
const SHOT_LIMIT = 180_000;

/**
 * Bytes to base64, in chunks.
 *
 * `FileReader` is the obvious way to do this and does not exist in a service
 * worker, which is where this runs. `btoa` does — but `String.fromCharCode`
 * applied to a whole image at once blows the argument limit, so it goes in
 * slices.
 */
function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let at = 0; at < bytes.length; at += 8_192) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 8_192));
  }
  return btoa(binary);
}

/**
 * Shrinks a captured tab until it will fit down the wire.
 *
 * A raw `captureVisibleTab` on an ordinary laptop is a megabyte of base64, which
 * the queue's own body limit refuses and a model's context would not thank you
 * for either. Redrawn onto an `OffscreenCanvas` — available in a service worker,
 * which is where this runs — at a width a model can still read, then stepped
 * down in quality until it fits.
 *
 * Returns the original if any of it fails: a large screenshot that might be
 * rejected beats no screenshot and an exception.
 */
async function shrink(dataUrl, maxWidth = 1_000) {
  try {
    const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const scale = Math.min(1, maxWidth / bitmap.width);

    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();

    for (const quality of [0.6, 0.4, 0.25]) {
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      const encoded = `data:image/jpeg;base64,${base64(await blob.arrayBuffer())}`;
      if (encoded.length <= SHOT_LIMIT) return encoded;
    }

    /* Still too big at the lowest quality, so the problem is the size rather
       than the compression. Halve it and try again — a legible small picture is
       worth more than a large one the queue refuses to carry and the model is
       handed as a wall of characters it cannot see. Bottoms out at 250px. */
    return maxWidth > 250 ? shrink(dataUrl, Math.round(maxWidth / 2)) : '';
  } catch {
    return '';
  }
}

/**
 * Draws a box round the element a proposed step names, in the page itself.
 *
 * Not a queued command — the panel calls it directly while somebody hovers a
 * step they are being asked to approve. It is the answer to "approve this
 * selector", which is a question nobody can answer by reading a selector.
 *
 * Never throws, and checks the READ list rather than the acting one: it draws a
 * `div` and touches nothing else.
 */
export async function markTarget(selector, allowList) {
  try {
    const tab = await currentWorkTab(allowList, 'read', false);
    return await inPage(tab.id, pageOp, ['mark', selector || '', 0, REFUSED_FIELD_SOURCE], allowList);
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* the loop                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Shows the owner the thing only they can do, in the page and in the panel.
 *
 * Every path this queue takes through a real application ends at a gate it is
 * built to refuse: a résumé that has to be attached, a password that has to be
 * typed, a Submit that has to be pressed. Refusing is correct. Refusing
 * SILENTLY, into a queue row nobody is looking at, is what made a stopped run
 * indistinguishable from a broken one — the owner learns the pipeline stopped,
 * eventually, and not what it is waiting for or where.
 *
 * So a refusal now does two things beyond failing. It draws a box round the
 * control in the page, reusing the outline `markTarget` already draws on hover,
 * which brings the tab forward as a side effect of needing to be rendered — so
 * the page the owner is being asked to look at is the page in front of them.
 * And it files the ask, which the panel raises as a card the same way a refused
 * host is raised.
 *
 * Only for `Refused:` — the deliberate rules. A selector that matched nothing is
 * a broken step, not a job for the owner, and marking those would train them to
 * ignore the box.
 */
async function flagForOwner(command, reason, allowList) {
  const tab = await currentWorkTab(allowList, 'read', false).catch(() => null);

  /* Brought forward and LEFT there, which is why this does not use
     `inRenderedPage`: that one borrows the foreground and puts the previous tab
     back in a `finally`, so the outline appeared and was hidden again
     milliseconds later. Nobody ever saw it. A refusal is the one moment this
     extension is entitled to the screen — it has stopped, and it is asking. */
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    await inPage(tab.id, pageOp, ['mark', command.target, 0, REFUSED_FIELD_SOURCE], allowList).catch(() => {});
  }

  const { needsYou = [] } = await chrome.storage.local.get('needsYou');
  const entry = {
    at: new Date().toISOString(),
    action: command.action,
    target: String(command.target ?? '').slice(0, 120),
    reason: String(reason).replace(/^Refused:\s*/, ''),
    url: tab?.url ?? '',
  };
  // Bounded, and newest first: this is a prompt to act, not a log.
  await chrome.storage.local.set({ needsYou: [entry, ...needsYou].slice(0, 6) });
}

/** The last few outcomes, for the panel to show. Local truth, not the server's. */
async function remember(entry) {
  const { recent = [] } = await chrome.storage.local.get('recent');
  /* Fifty rather than twelve. Twelve is under one filled-in form, so the run
     that is worth looking at afterwards had already scrolled off the top of the
     only record of it kept in this browser. */
  await chrome.storage.local.set({ recent: [entry, ...recent].slice(0, 50) });
}

/**
 * One line saying what a command actually DID, for the activity list.
 *
 * The list used to show the verb and its target, which answers "what was asked
 * for" and never "what happened" — a `read` that returned a header and a `read`
 * that returned the whole advert were the same row. The outcome is already in
 * hand here; it just was not being kept.
 *
 * `type` is deliberately summarised as a LENGTH and a destination, never the
 * text. What gets typed into a form is the applicant's own data, and a list
 * that quietly accumulates it in `chrome.storage.local` is a worse place for it
 * than the form was. The same reasoning as `nameOf` reading a value from
 * buttons only.
 */
function outcomeLine(result) {
  if (!result || typeof result !== 'object') return '';
  if ('typed' in result) return `${result.typed} chars into ${result.into ?? 'the field'}`;
  if (result.image) return `image, ${Math.round(String(result.image).length / 1_000)}kB`;
  if (typeof result.text === 'string') {
    return `${result.text.length} chars, ${result.fields?.length ?? 0} controls${result.hidden ? ', tab not drawn' : ''}`;
  }
  for (const key of ['clicked', 'chose', 'selected', 'checked', 'pressed', 'scrolled', 'appeared', 'captureId', 'url', 'waited', 'marked']) {
    if (key in result) return `${key}: ${String(result[key]).slice(0, 70)}`;
  }
  return '';
}

/**
 * How long the server may hold a request open waiting for work, in seconds.
 *
 * The whole latency argument in one number. Without it the browser asked, was
 * told "nothing", slept, and asked again — so a command queued a tenth of a
 * second after a "nothing" waited out the whole sleep before anyone looked at
 * it. Held open, the queue hands it over within a quarter of a second of it
 * being written, which is the difference between an assistant that appears to be
 * in this browser and one that appears to have gone away.
 *
 * Twenty rather than the server's twenty-five: the request must come back on its
 * own terms rather than be cut off by something in the middle deciding it has
 * hung. @see `MAX_HOLD_MS` in the queue route.
 */
export const HOLD_SECONDS = 20;

/**
 * One poll: take a command, run it, report the outcome.
 *
 * Returns `{ status, didWork, ok }` — the string for the log, the flag for the
 * burst loop in `background.js`, which speeds up while there is work and backs
 * off when there is not. Never throws: a failed command is reported to the
 * server as failed, which is information, whereas an exception here would just
 * stop the loop silently.
 *
 * `hold` asks the server to wait rather than answer an empty queue immediately.
 * Off by default, because the two callers want opposite things: the burst loop
 * holds, and the heartbeat path that runs while remote control is switched off
 * wants an answer now.
 */
export async function pollOnce(hold = 0) {
  const settings = await chrome.storage.local.get([
    'server',
    'key',
    'commandKey',
    'allowHosts',
    'actHosts',
    'polling',
  ]);
  /* Before the polling check, so pressing "Check the queue now" tells the
     dashboard this browser is alive even while remote control is switched off.
     Fire and forget: a heartbeat that failed must not stop a poll that would
     have worked. Dynamic import for the same cycle reason as below. */
  import('./pair.js').then((m) => m.heartbeat()).catch(() => {});

  /* `blocked` separates "there is nothing to do" from "I cannot do anything".
     Both stop the poll and both used to be indistinguishable from outside, which
     is how a browser refusing every command for an hour passed for an idle one.
     These refusals happen BEFORE the server is asked, so no card is filed and
     nothing appears in the panel: the badge is the only channel there is, and
     `blocked` is what tells the caller to use it.

     Switching remote control off is deliberate rather than broken, so it is the
     one refusal here that is not marked. Nagging somebody about a setting they
     just chose teaches them to ignore the badge. */
  if (!settings.polling) return { status: 'polling is off', didWork: false };

  const server = normaliseServer(settings.server ?? '');
  if (!server || !settings.commandKey) {
    return { status: 'not paired with a server yet', didWork: false, blocked: true };
  }

  const allowList = parseAllowList(settings.allowHosts);
  if (!allowList.length) {
    return {
      status: 'no hosts are allowed, so nothing will run. Add one to the read list in the side panel.',
      didWork: false,
      blocked: true,
    };
  }

  // Starts empty and stays empty until deliberately filled: consent to read a
  // host is not consent to act on it.
  const actList = parseAllowList(settings.actHosts);

  if (!(await chrome.permissions.contains({ origins: [`${server}/*`] }))) {
    return { status: 'permission for the server was revoked. Re-grant it in the side panel.', didWork: false, blocked: true };
  }

  const ask = (key) =>
    fetch(`${server}/api/admin/commands${hold ? `?wait=${hold}` : ''}`, {
      headers: { Authorization: `Bearer ${key}` },
      credentials: 'omit',
    }).catch(() => null);

  let taken = await ask(settings.commandKey);

  /* A 401 usually means `COMMAND_API_KEY` was rotated on the server rather than
     that this browser is untrusted, so exchange the device secret for the
     current key and try once more.

     `pair.js` is imported here rather than at the top because it imports this
     file: a dynamic import breaks the cycle, and a 401 is rare enough that the
     cost never matters.

     Without this a rotated key is indistinguishable from an empty queue — the
     burst loop backs off quietly and the dashboard shows a browser that is
     connected and permanently idle. */
  if (taken?.status === 401) {
    const { refreshSettings } = await import('./pair.js');
    if (await refreshSettings()) {
      const fresh = await chrome.storage.local.get('commandKey');
      settings.commandKey = fresh.commandKey;
      taken = await ask(fresh.commandKey);
    }
  }

  if (!taken?.ok) return { status: `could not reach the queue (${taken?.status ?? 'offline'})`, didWork: false };

  const { command } = (await taken.json().catch(() => ({}))) ?? {};
  if (!command) return { status: 'queue empty', didWork: false };

  /* Which list each verb answers to, and it is the whole of the decision this
     file exists to make. Reading is recoverable; clicking, typing, choosing from
     a dropdown and pressing Enter are not, and they are checked against a second
     list that starts empty. `scroll`, `waitFor` and `shot` observe and are read
     verbs; `back` is a navigation onto a page that must itself be readable. */
  let outcome;
  try {
    if (command.action === 'navigate') {
      outcome = { ok: true, result: await doNavigate(command.target, allowList) };
    } else if (command.action === 'read') {
      outcome = { ok: true, result: await doRead(server, settings.key, allowList) };
    } else if (command.action === 'extract') {
      outcome = { ok: true, result: await doExtract(command.target, allowList) };
    } else if (command.action === 'scroll') {
      outcome = { ok: true, result: await doScroll(command.target, command.ms, allowList) };
    } else if (command.action === 'waitFor') {
      outcome = { ok: true, result: await doWaitFor(command.target, command.ms, allowList) };
    } else if (command.action === 'back') {
      outcome = { ok: true, result: await doBack(allowList) };
    } else if (command.action === 'shot') {
      outcome = { ok: true, result: await doShot(allowList) };
    } else if (command.action === 'click') {
      outcome = { ok: true, result: await doClick(command.target, actList) };
    } else if (command.action === 'type') {
      outcome = { ok: true, result: await doType(command.target, command.text ?? '', actList) };
    } else if (command.action === 'select') {
      outcome = { ok: true, result: await doSelect(command.target, command.text ?? '', actList) };
    } else if (command.action === 'press') {
      outcome = { ok: true, result: await doPress(command.target, command.text ?? 'Enter', actList) };
    } else if (command.action === 'wait') {
      await new Promise((r) => setTimeout(r, Math.min(command.ms || 0, 30_000)));
      outcome = { ok: true, result: { waited: command.ms } };
    } else {
      // An action this version does not implement — a verb added to the server
      // without the matching decision being made here.
      throw new Error(`This browser does not implement "${command.action}".`);
    }
  } catch (error) {
    outcome = { ok: false, error: error.message };

    /* A refusal is the one failure that is somebody's turn rather than a bug. */
    if (/^Refused:/.test(error.message ?? '') && command.target) {
      await flagForOwner(command, error.message, allowList).catch(() => {});
    }
  }

  await fetch(`${server}/api/admin/commands`, {
    credentials: 'omit',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.commandKey}` },
    body: JSON.stringify({ id: command.id, ...outcome }),
  }).catch(() => {});

  await remember({
    at: new Date().toISOString(),
    action: command.action,
    target: String(command.target ?? '').slice(0, 120),
    ok: outcome.ok,
    detail: outcome.ok ? '' : outcome.error,
    summary: outcome.ok ? outcomeLine(outcome.result) : '',
  });

  /* `ok` is separate from `status` so the caller does not have to read English
     to know whether to raise the badge. @see `burst` in `background.js`. */
  return {
    status: `${command.action}: ${outcome.ok ? 'done' : outcome.error}`,
    didWork: true,
    ok: outcome.ok,
  };
}
