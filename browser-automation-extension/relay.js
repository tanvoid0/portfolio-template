/**
 * Reading one tab and posting it to the server.
 *
 * Shared by the panel and by the keyboard shortcut's service worker, which is
 * the only reason it is a module of its own: the two entry points differ in how
 * they REPORT (a status line versus a badge) and in nothing else, so the work
 * itself lives here and each caller decides what to do with the result.
 */

import { scraperFor, normaliseServer } from './match.js';
import { refreshSettings } from './pair.js';

/**
 * Reads `tab` and relays it.
 *
 * Never throws. Returns `{ ok, message, source? }` because both callers want to
 * display the outcome rather than handle an exception, and the shortcut path
 * has no UI in which an unhandled rejection would ever be seen.
 *
 * `onProgress` is optional and only the panel passes one — the badge cannot
 * show interim states.
 */
export async function relayTab(tab, onProgress = () => {}) {
  const settings = await chrome.storage.local.get(['server', 'key']);
  const server = normaliseServer(settings.server ?? '');
  if (!server || !settings.key) {
    return { ok: false, message: 'Connect this browser first — paste the pairing code from your dashboard.', needsSettings: true };
  }

  // The grant can be revoked from Chrome's own settings after it was given, so
  // check rather than assume — a revoked permission otherwise surfaces as an
  // opaque network failure.
  if (!(await chrome.permissions.contains({ origins: [`${server}/*`] }))) {
    return {
      ok: false,
      message: `Access to ${server} was revoked. Save the settings again to restore it.`,
      needsSettings: true,
    };
  }

  const scraper = tab?.url ? scraperFor(tab.url) : null;
  if (!tab || !scraper) return { ok: false, message: 'This tab cannot be relayed.' };

  onProgress('Reading the page…');

  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: [scraper.file],
    });

    const data = injection?.result;
    if (!data || typeof data !== 'object' || !Object.keys(data).length) {
      throw new Error('The reader found nothing on this page.');
    }

    onProgress('Sending…');

    const send = (key) =>
      fetch(`${server}/api/admin/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        credentials: 'omit',
        body: JSON.stringify({ source: scraper.source, url: tab.url, data }),
      });

    let response = await send(settings.key);

    /* A 401 here almost always means the key was rotated on the server rather
       than that anything is wrong with this browser, so ask for the current one
       and try once more. Without this, rotating `INGEST_API_KEY` silently
       breaks every paired browser until somebody visits each of them. One retry
       only: a second 401 is a real answer. */
    if (response.status === 401 && (await refreshSettings())) {
      const fresh = await chrome.storage.local.get('key');
      onProgress('Key rotated — retrying…');
      response = await send(fresh.key);
    }

    // The API answers JSON for every outcome, but a misconfigured host can
    // still return an HTML error page, and `.json()` on that throws something
    // unhelpful. Fall back to the status line.
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error ?? `The server answered ${response.status}.`);

    /* The server promotes a captured advert into the Jobs inbox and says so.
       Worth repeating here: "relayed" alone leaves somebody wondering whether
       the advert went anywhere they can act on, and it did. */
    const message = payload?.job ? 'Relayed, and added to the Jobs inbox.' : `Relayed as ${scraper.source}.`;

    return { ok: true, message, source: scraper.source };
  } catch (error) {
    const message = error.message || 'The relay failed.';

    /* `activeTab` covers the tab the toolbar button was clicked on and lapses;
       a tab switched to since the panel opened is covered by nothing unless its
       host is listed. Chrome's own wording for that names neither way out. */
    if (/cannot access|cannot be scripted|extension manifest/i.test(message)) {
      return {
        ok: false,
        message: `${message} Press Alt+Shift+R on the page itself, or add its host under Settings.`,
        needsSettings: true,
      };
    }

    // A failed fetch to a live server and a fetch to a server that is not there
    // both land here; the message is the only thing that tells them apart.
    return { ok: false, message };
  }
}
