/**
 * The access log screen.
 *
 * A snapshot, refetched on every visit rather than cached: which links have
 * been opened is the sort of thing you come here to find out, and a stale
 * table is worse than an empty one.
 */

import { $, api, el, fmt, initShell, poll, toast } from '../shell';
import { empty } from '../../ui/empty';

interface LogEntry {
  at: string;
  tokenId: string;
  label: string;
  outcome: string;
  agent: string;
  country: string;
}

async function loadLog(): Promise<void> {
  const payload = await api('/api/admin/log');
  $('[data-storage-warning]').hidden = payload.persistent;

  const body = $('[data-log-body]');
  const entries: LogEntry[] = payload.entries;

  if (!entries.length) {
    body.replaceChildren(
      el('tr', {}, el('td', { colspan: '5', class: empty }, 'No access attempts recorded yet.')),
    );
    return;
  }

  const outcomeColour: Record<string, string> = {
    granted: 'text-signal',
    revoked: 'text-caution',
    expired: 'text-ink-faint',
    exhausted: 'text-ink-faint',
    unknown: 'text-caution',
  };

  body.replaceChildren(
    ...entries.map((entry) =>
      el(
        'tr',
        { class: 'border-b border-line last:border-0' },
        el('td', { class: 'readout px-4 py-3 text-xs text-ink-dim' }, fmt(entry.at, true)),
        el('td', { class: 'px-4 py-3 text-sm text-ink' }, entry.label),
        el(
          'td',
          { class: `px-4 py-3 font-mono text-xs uppercase tracking-[0.12em] ${outcomeColour[entry.outcome] ?? 'text-ink-dim'}` },
          entry.outcome,
        ),
        el('td', { class: 'px-4 py-3 text-xs text-ink-dim' }, entry.agent),
        el('td', { class: 'readout px-4 py-3 text-xs text-ink-dim' }, entry.country),
      ),
    ),
  );
}


export function initLog(): void {
  $('[data-refresh-log]').addEventListener('click', () => loadLog().catch((e) => toast(e.message, 'error')));

  initShell({
    onReady: () => {
      poll(loadLog);
      return loadLog().catch((e) => toast(e.message, 'error'));
    },
  });
}
