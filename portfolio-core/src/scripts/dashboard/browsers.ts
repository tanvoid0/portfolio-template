/**
 * Paired browsers: the Page Relay extension, and what it is allowed to do.
 *
 * `loadBrowsers` paints two things — the full list with its controls, on this
 * screen, and the compact strip on the assistant's, which is why it tolerates
 * either being absent. The assistant imports it for exactly that.
 */

import { $, ago, api, ask, el, initShell, poll, setBusy, toast } from '../shell';
import { alert } from '../../ui/alert';
import { badge } from '../../ui/badge';
import { button as buttonClass } from '../../ui/button';
import { empty } from '../../ui/empty';
import { copyText } from './token-shared';

interface ReportedState {
  readHosts: string[];
  actHosts: string[];
  polling: boolean;
  version: string;
}

interface PairedBrowser {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
  exchanges: number;
  revokedAt: string | null;
  reported: ReportedState | null;
}

/**
 * How recently a browser must have checked in to count as connected.
 *
 * The extension heartbeats every five minutes while its queue is on, so twelve
 * allows two missed beats before a laptop whose lid closed is called awake.
 * Erring long is the right way round: a browser wrongly shown as connected
 * costs one queued command sitting unclaimed, whereas one wrongly shown asleep
 * sends somebody off to debug an extension that is working perfectly.
 */
const BROWSER_STALE_MS = 12 * 60_000;

/** Connected, paired-but-asleep, or unpaired — the three states a row can show. */
function browserState(browser: PairedBrowser): { dot: string; text: string; word: string } {
  const seen = browser.lastSeenAt ? Date.now() - new Date(browser.lastSeenAt).getTime() : Infinity;

  if (browser.revokedAt) return { dot: 'bg-caution', text: 'text-caution', word: 'Unpaired' };
  return seen < BROWSER_STALE_MS
    ? { dot: 'bg-signal', text: 'text-signal', word: 'Connected' }
    : { dot: 'bg-amber', text: 'text-amber', word: 'Asleep' };
}

/**
 * Why this browser would run nothing, in one sentence.
 *
 * Four separate reasons, and they are not interchangeable — the fix differs for
 * each, so the sentence does too. A single "not working" here is what sends
 * people to the wrong file.
 */
function browserCapability(browser: PairedBrowser): string {
  const reported = browser.reported;

  return !reported
    ? 'Has not reported yet.'
    : !reported.polling
      ? 'Remote control is switched off in the extension.'
      : reported.readHosts.length === 0
        ? 'No hosts allowed, so nothing will run.'
        : `Reads: ${reported.readHosts.join(', ')}. ` +
          (reported.actHosts.length
            ? `Clicks and types: ${reported.actHosts.join(', ')}.`
            : 'Clicks and types: nowhere.');
}

/** The full row, on the Browsers tab: everything known, and both controls. */
function browserRow(browser: PairedBrowser): HTMLElement {
  const state = browserState(browser);

  return el(
    'div',
    {
      class:
        'flex flex-wrap items-start justify-between gap-3 border-t border-line py-3 first:border-t-0 first:pt-0',
    },
    el(
      'div',
      { class: 'min-w-0' },
      el(
        'div',
        { class: 'flex flex-wrap items-center gap-2' },
        el('span', { class: `inline-block h-1.5 w-1.5 rounded-full ${state.dot}` }),
        el('span', { class: `text-xs font-600 uppercase tracking-wide ${state.text}` }, state.word),
        el('span', { class: 'text-sm text-ink' }, browser.label),
        browser.reported?.version
          ? el('span', { class: 'text-[0.65rem] text-ink-faint' }, `v${browser.reported.version}`)
          : null,
      ),
      el('p', { class: 'mt-1 text-xs leading-relaxed text-ink-faint' }, browserCapability(browser)),
      el(
        'p',
        { class: 'mt-0.5 text-[0.65rem] text-ink-faint' },
        `Last seen ${ago(browser.lastSeenAt)} · paired ${ago(browser.createdAt)}`,
      ),
    ),
    el(
      'div',
      { class: 'flex shrink-0 gap-2' },
      browser.revokedAt
        ? null
        : el(
            'button',
            { type: 'button', class: buttonClass({ size: 'sm' }), 'data-browser-revoke': browser.id },
            'Unpair',
          ),
      el(
        'button',
        {
          type: 'button',
          class: buttonClass({ variant: 'danger', size: 'sm' }),
          'data-browser-delete': browser.id,
        },
        'Delete',
      ),
    ),
  );
}

/**
 * The compact line on the Assistant tab.
 *
 * Same facts, no controls, and unpaired browsers are left out entirely: this
 * strip is read while wondering why a command has not run, and a revoked
 * browser is not a candidate for having run it. Its history, and everything
 * that pairs, unpairs or deletes, is on the Browsers tab.
 */
function browserChip(browser: PairedBrowser): HTMLElement {
  const state = browserState(browser);

  return el(
    'div',
    {
      class:
        'flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-t border-line py-1.5 first:border-t-0 first:pt-0',
    },
    el('span', { class: `inline-block size-1.5 shrink-0 rounded-full ${state.dot}` }),
    el('span', { class: `text-[0.6rem] font-600 uppercase tracking-wide ${state.text}` }, state.word),
    el('span', { class: 'text-sm text-ink' }, browser.label),
    el('span', { class: 'text-[0.65rem] text-ink-faint' }, browserCapability(browser)),
    el('span', { class: 'text-[0.65rem] text-ink-faint' }, `Seen ${ago(browser.lastSeenAt)}`),
  );
}

/**
 * The one line the Assistant screen's header carries.
 *
 * A count, not a list: the list is a click away in the drawer, and what the
 * header is for is the difference between "it can drive a browser" and "it
 * cannot", read at a glance before asking it to open a page.
 */
function paintPill(pill: HTMLElement, browsers: PairedBrowser[] | null, failure = ''): void {
  const live = (browsers ?? []).filter((browser) => !browser.revokedAt && browserState(browser).word === 'Connected');
  const paired = (browsers ?? []).filter((browser) => !browser.revokedAt);

  /* Connected is not the same as usable, and usable is the question this pill
     exists to answer. A freshly paired browser reports in and is polling with
     an empty allowlist, because a host is granted through Chrome's own prompt
     in the extension and nowhere else — so it reads as connected and refuses
     every command it is given.

     That combination loses a whole run. The pill said "1 browser connected", the
     assistant was asked to open an advert, and the command came back never
     picked up. The row on the Browsers screen had been saying "No hosts
     allowed, so nothing will run" the whole time, on the one screen nobody was
     looking at. */
  const usable = live.filter((browser) => (browser.reported?.readHosts.length ?? 0) > 0);

  const tone = failure || !paired.length ? 'idle' : usable.length ? 'ok' : 'active';

  pill.className = badge({ tone });
  pill.textContent = failure
    ? 'Browsers unavailable'
    : !paired.length
      ? 'No browser paired'
      : usable.length
        ? `${usable.length} browser${usable.length === 1 ? '' : 's'} connected`
        : live.length
          ? `${live.length} connected, no hosts allowed`
          : `${paired.length} paired, asleep`;
  pill.title = failure || 'What the assistant can open and read a page in. Opens the settings drawer.';
}

export async function loadBrowsers(): Promise<void> {
  // One of these is missing on every page: the list only exists here, the strip
  // only on the assistant's screen.
  const list = document.querySelector('[data-browser-list]');
  const strip = document.querySelector('[data-browser-strip]');
  const pill = document.querySelector<HTMLElement>('[data-browser-pill]');
  if (!list && !strip) return;

  try {
    const payload = await api('/api/admin/pair');
    const browsers: PairedBrowser[] = payload.browsers ?? [];
    if (pill) paintPill(pill, browsers);

    list?.replaceChildren(
      ...(browsers.length
        ? browsers.map(browserRow)
        : [
            el(
              'p',
              { class: empty },
              'No browser paired yet. Connect one to let the assistant open and read pages in your own ' +
                'browser, using your logged-in sessions.',
            ),
          ]),
    );

    const paired = browsers.filter((browser) => !browser.revokedAt);
    // Not `empty`: the strip sits in the assistant's drawer, where a padded block would crowd the other settings.
    strip?.replaceChildren(
      ...(paired.length
        ? paired.map(browserChip)
        : [
            el(
              'p',
              { class: 'text-xs leading-relaxed text-ink-faint' },
              'No browser connected. The assistant can still read and edit the record, but it cannot open ' +
                'a page or read one. That needs the Page Relay extension paired on the Browsers screen.',
            ),
          ]),
    );
  } catch (error) {
    const message = (error as Error).message;
    const failure = () => el('p', { class: alert() }, message);
    list?.replaceChildren(failure());
    strip?.replaceChildren(failure());
    if (pill) paintPill(pill, null, message);
  }
}

export function initBrowsers(): void {
  const pairing = $('[data-browser-pairing]');
  const code = $('[data-browser-code]');

  $('[data-browser-pair]').addEventListener('click', async (event) => {
    const button = event.currentTarget as HTMLButtonElement;

    const label = window.prompt('Name this browser, so you can tell which one you are unpairing later.', '');
    if (label === null) return;
    if (!label.trim()) {
      toast('A name is required.', 'error');
      return;
    }

    setBusy(button, true);
    try {
      const payload = await api('/api/admin/pair', {
        method: 'POST',
        body: JSON.stringify({ label: label.trim() }),
      });
      code.textContent = payload.pairing;
      pairing.hidden = false;
      await loadBrowsers();
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setBusy(button, false);
    }
  });

  // Clipboard access can be refused outright; the code is on screen anyway, so it is selected for a hand copy.
  $('[data-browser-copy]').addEventListener('click', () =>
    copyText(code.textContent ?? '', 'Pairing code copied.', () => getSelection()?.selectAllChildren(code)),
  );

  /* Delegated, because the rows are replaced on every load and per-row
     listeners would have to be re-bound each time.

     Unpair and Delete share the handler because they are the same request with
     a different verb, and splitting them would mean two copies of the busy,
     toast and reload dance. They are not the same action, though: PATCH stops
     the browser working and keeps the row, DELETE takes the row with it — so
     they ask separately, and Delete says what is lost. */
  $('[data-browser-list]').addEventListener('click', async (event) => {
    const target = event.target as HTMLElement;
    const revoke = target.closest<HTMLButtonElement>('[data-browser-revoke]');
    const remove = revoke ? null : target.closest<HTMLButtonElement>('[data-browser-delete]');
    const button = revoke ?? remove;
    if (!button) return;

    const confirmed = revoke
      ? await ask('Unpair this browser? It loses the ability to fetch settings immediately.', 'Unpair')
      : await ask(
          'Delete this browser? If it is still paired this stops it working too, and the record goes with ' +
            'it, so when it was paired and when it was last seen are gone.',
          'Delete',
        );
    if (!confirmed) return;

    setBusy(button, true);
    try {
      await api('/api/admin/pair', {
        method: revoke ? 'PATCH' : 'DELETE',
        body: JSON.stringify({ id: revoke ? button.dataset.browserRevoke : button.dataset.browserDelete }),
      });
      toast(revoke ? 'Browser unpaired.' : 'Browser deleted.');
      await loadBrowsers();
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setBusy(button, false);
    }
  });

  initShell({
    onReady: () => {
      poll(loadBrowsers);
      return loadBrowsers();
    },
  });
}
