/**
 * The overview: everything worked out from data this site already holds.
 *
 * The one screen that survived `/dashboard` itself. Nothing is tracked and no
 * third party is involved — the activity figures come from the same access log
 * you can read in full on its own screen.
 */

import { $, $$, ago, api, el, fmt, initShell, setBusy, toast } from '../shell';
import { alert } from '../../ui/alert';
import { badge } from '../../ui/badge';
import { button } from '../../ui/button';
import { empty } from '../../ui/empty';

interface Check {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
  hint?: string;
  hintUrl?: string;
  fix?: { action: string; label: string };
}

interface Overview {
  generatedAt: string;
  access: {
    total: number;
    active: number;
    revoked: number;
    expired: number;
    exhausted: number;
    totalViews: number;
    opened: number;
    emailVerified: number;
    lastIssuedAt: string | null;
    lastOpenedAt: string | null;
    expiringSoon: { id: string; label: string; expiresAt: string | null }[];
    neverOpened: { id: string; label: string; createdAt: string }[];
    scopeUsage: { name: string; count: number }[];
  };
  activity: {
    total: number;
    granted7: number;
    granted30: number;
    denied7: number;
    unknown7: number;
    outcomes: { name: string; count: number }[];
    countries: { name: string; count: number }[];
    clients: { name: string; count: number }[];
    distinctOpeners: number;
    daily: { date: string; granted: number; denied: number }[];
    oldestAt: string | null;
  };
  downloads: { name: string; count: number }[];
  views: { name: string; count: number }[];
  record: {
    present: boolean;
    fields: number;
    filled: number;
    missing: string[];
    stats: { label: string; value: string }[];
    expiring: { title: string; expires: string | null; expired: boolean }[];
    updatedAt: string | null;
  };
  applications: {
    pace: { sentThisWeek: number; target: number; ghosted: number };
    total: number;
    withCv: number;
    withLetter: number;
    complete: number;
    lastUpdatedAt: string | null;
    /** Counts per pipeline status, in pipeline order, zeroes omitted. */
    pipeline: { status: string; count: number }[];
    /** Follow-up dates that have arrived, on applications still in play. */
    due: { id: string; company: string; role: string; status: string; followUpAt: string }[];
    recent: { id: string; company: string; role: string; updatedAt: string }[];
  };
  content: {
    isOverride: boolean;
    /** Which counts are worth showing is decided by the active profile. */
    stats: { label: string; value: string }[];
  };
  health: Check[];
  seo: {
    url: string;
    reachable: boolean;
    checks: Check[];
    title: string;
    description: string;
    words: number;
  } | null;
}

const TONE: Record<Check['status'], { dot: string; text: string; word: string }> = {
  ok: { dot: 'bg-signal', text: 'text-signal', word: 'Ready' },
  warn: { dot: 'bg-amber', text: 'text-amber', word: 'Check' },
  fail: { dot: 'bg-caution', text: 'text-caution', word: 'Action' },
};

function statTile(label: string, value: string, note: string, accent = 'text-ink'): HTMLElement {
  return el(
    'div',
    { class: 'bg-hull p-5' },
    el('p', { class: 'placard' }, label),
    el('p', { class: `readout mt-2 text-3xl leading-none ${accent}` }, value),
    el('p', { class: 'mt-2 text-xs leading-snug text-ink-faint' }, note),
  );
}

/**
 * Runs a one-click remedy, then reloads the overview so the row re-grades
 * itself from a fresh check rather than from an optimistic guess.
 */
async function applyFix(action: string, button: HTMLButtonElement): Promise<void> {
  setBusy(button, true);
  try {
    const payload = await api('/api/admin/fix', { method: 'POST', body: JSON.stringify({ action }) });
    toast(payload.message ?? 'Done.');
    // Success re-renders the row from a fresh check, taking the button with it.
    await loadOverview();
  } catch (error) {
    toast((error as Error).message, 'error');
    setBusy(button, false);
  }
}

function checkRow(check: Check): HTMLElement {
  const tone = TONE[check.status];

  const body = el(
    'div',
    { class: 'min-w-0 flex-1' },
    el('p', { class: 'text-sm text-ink' }, check.label),
    el('p', { class: 'mt-0.5 text-xs leading-snug text-ink-faint' }, check.detail),
  );

  // Either it can be put right from here, or it says what to go and do.
  if (check.fix) {
    const fix = el('button', { type: 'button', class: button({ size: 'sm', class: 'mt-2' }) }, check.fix.label);
    fix.addEventListener('click', () => void applyFix(check.fix!.action, fix));
    body.append(fix);
  } else if (check.hint) {
    body.append(
      el(
        'p',
        { class: 'mt-1.5 text-xs leading-snug text-amber/80' },
        `→ ${check.hint}`,
        check.hintUrl
          ? el(
              'a',
              {
                href: check.hintUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
                class: 'ml-1 underline underline-offset-2 hover:text-amber',
              },
              'Open',
            )
          : null,
      ),
    );
  }

  return el(
    'div',
    { class: 'flex items-start gap-3 bg-hull px-4 py-3' },
    el('span', { class: `mt-1.5 size-2 shrink-0 rounded-full ${tone.dot}`, 'aria-hidden': 'true' }),
    body,
    el(
      'span',
      { class: `shrink-0 font-mono text-[0.58rem] uppercase tracking-[0.14em] ${tone.text}` },
      tone.word,
    ),
  );
}

/** Ranked list with a proportional bar — no library, no axis, just relative size. */
function breakdown(title: string, rows: { name: string; count: number }[], empty: string): HTMLElement {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return el(
    'div',
    {},
    el('p', { class: 'placard' }, title),
    rows.length
      ? el(
          'div',
          { class: 'mt-3 space-y-2' },
          ...rows.map((row) =>
            el(
              'div',
              {},
              el(
                'div',
                { class: 'flex items-baseline justify-between gap-3' },
                el('span', { class: 'truncate text-xs text-ink-dim' }, row.name),
                el('span', { class: 'readout shrink-0 text-xs text-ink' }, String(row.count)),
              ),
              el(
                'div',
                { class: 'mt-1 h-1 bg-hull-3' },
                el('div', {
                  class: 'h-full bg-amber',
                  style: `width:${Math.round((row.count / max) * 100)}%`,
                }),
              ),
            ),
          ),
        )
      : el('p', { class: 'mt-3 text-xs text-ink-faint' }, empty),
  );
}

function renderActivityChart(daily: Overview['activity']['daily']): void {
  const mount = $('[data-activity-chart]');
  const max = Math.max(1, ...daily.map((d) => d.granted + d.denied));

  mount.replaceChildren(
    el(
      'div',
      { class: 'flex h-24 items-end gap-px' },
      ...daily.map((day) => {
        const total = day.granted + day.denied;
        // Every column keeps a hairline so an empty day still reads as a day.
        const column = el('div', {
          class: 'flex h-full flex-1 flex-col justify-end',
          title: `${day.date}: ${day.granted} opened, ${day.denied} refused`,
        });
        if (day.denied) {
          column.append(
            el('div', { class: 'w-full bg-caution', style: `height:${(day.denied / max) * 100}%` }),
          );
        }
        if (day.granted) {
          column.append(
            el('div', { class: 'w-full bg-signal', style: `height:${(day.granted / max) * 100}%` }),
          );
        }
        if (!total) column.append(el('div', { class: 'w-full bg-hull-3', style: 'height:2px' }));
        return column;
      }),
    ),
    el(
      'div',
      { class: 'mt-2 flex justify-between' },
      el('span', { class: 'placard text-[0.55rem]' }, daily[0]?.date ?? ''),
      el('span', { class: 'placard text-[0.55rem]' }, `peak ${max}/day`),
      el('span', { class: 'placard text-[0.55rem]' }, 'today'),
    ),
  );
}

function renderOverview(data: Overview): void {
  const { access, activity, record, applications: apps, content, health, seo } = data;

  $('[data-overview-time]').textContent = `Checked ${ago(data.generatedAt)}`;

  /* --- headline numbers --- */
  $('[data-overview-stats]').replaceChildren(
    statTile(
      'Live access links',
      String(access.active),
      `${access.total} issued in total · ${access.revoked} revoked, ${access.expired} expired`,
      access.active ? 'text-signal' : 'text-ink-dim',
    ),
    statTile(
      'Record opened',
      String(access.totalViews),
      access.totalViews
        ? `by ${activity.distinctOpeners} of ${access.total} links · last ${ago(access.lastOpenedAt)}`
        : 'Nobody has opened a link yet.',
      access.totalViews ? 'text-amber' : 'text-ink-dim',
    ),
    statTile(
      'Opens this week',
      String(activity.granted7),
      `${activity.granted30} in the last 30 days · ${activity.denied7} refused this week`,
    ),
    statTile(
      'Page views',
      String(data.views.reduce((sum, row) => sum + row.count, 0)),
      'One per visitor per page per day.',
    ),
    statTile(
      'Unique downloads',
      String(data.downloads.reduce((sum, row) => sum + row.count, 0)),
      'One per visitor per file per day, from this site only.',
    ),
    statTile(
      'Sent this week',
      `${apps.pace.sentThisWeek} / ${apps.pace.target}`,
      apps.pace.ghosted ? `${apps.pace.ghosted} ghosted, no reply after 3 weeks` : 'None ghosted.',
      apps.pace.sentThisWeek >= apps.pace.target ? 'text-signal' : 'text-amber',
    ),
    statTile(
      'Applications',
      String(apps.total),
      apps.total
        ? `${apps.complete} with both CV and letter · last touched ${ago(apps.lastUpdatedAt)}`
        : 'No saved applications yet.',
    ),
  );

  /* --- activity --- */
  renderActivityChart(activity.daily);

  $('[data-activity-breakdown]').replaceChildren(
    breakdown('Where it was opened', activity.countries, 'No successful opens recorded yet.'),
    breakdown('What they opened it on', activity.clients, 'No successful opens recorded yet.'),
    breakdown('Every outcome on record', activity.outcomes, 'Nothing logged yet.'),
    breakdown('Most read', data.views.slice(0, 6), 'No views counted yet.'),
    breakdown('Most downloaded', data.downloads.slice(0, 6), 'No downloads counted yet.'),
  );

  /* --- system check --- */
  const failing = health.filter((c) => c.status === 'fail').length;
  const warning = health.filter((c) => c.status === 'warn').length;
  const healthSummary = $('[data-health-summary]');
  healthSummary.textContent = failing
    ? `${failing} need attention`
    : warning
      ? `${warning} to look at`
      : 'All clear';
  healthSummary.className = `placard ${failing ? 'text-caution' : warning ? 'text-amber' : 'text-signal'}`;

  // Anything needing action first — the list is read top-down and rarely scrolled.
  const rank = { fail: 0, warn: 1, ok: 2 };
  $('[data-health-list]').replaceChildren(
    ...[...health].sort((a, b) => rank[a.status] - rank[b.status]).map(checkRow),
  );

  /* --- search visibility --- */
  const seoList = $('[data-seo-list]');
  const seoMeta = $('[data-seo-meta]');
  const seoSummary = $('[data-seo-summary]');
  $('[data-seo-url]').textContent = seo?.url ?? 'not configured';

  if (!seo) {
    seoSummary.textContent = 'Unavailable';
    seoSummary.className = 'placard text-ink-faint';
    seoMeta.replaceChildren();
    seoList.replaceChildren(
      el('p', { class: empty }, 'No canonical site URL is configured, so there is nothing to check.'),
    );
  } else {
    const passed = seo.checks.filter((c) => c.status === 'ok').length;
    seoSummary.textContent = `${passed} of ${seo.checks.length} passed`;
    seoSummary.className = `placard ${passed === seo.checks.length ? 'text-signal' : 'text-amber'}`;

    seoMeta.replaceChildren(
      el(
        'div',
        { class: 'border border-line bg-void/60 p-4' },
        el('p', { class: 'placard text-[0.55rem]' }, 'Title as it appears in results'),
        el('p', { class: 'mt-1.5 text-sm text-data' }, seo.title || '(none)'),
        el('p', { class: 'placard mt-4 text-[0.55rem]' }, 'Snippet'),
        el('p', { class: 'mt-1.5 text-xs leading-relaxed text-ink-dim' }, seo.description || '(none)'),
      ),
    );

    seoList.replaceChildren(...[...seo.checks].sort((a, b) => rank[a.status] - rank[b.status]).map(checkRow));
  }

  /* --- your record --- */
  const recordRows: [string, string][] = [
    ['Contact fields filled', record.present ? `${record.filled} of ${record.fields}` : 'not saved yet'],
    ...record.stats.map(({ label, value }) => [label, value] as [string, string]),
    ['Last edited', ago(record.updatedAt)],
    ...content.stats.map(({ label, value }) => [label, value] as [string, string]),
  ];

  // replaceChildren has no notion of "skip this one" — a null would become the
  // literal text "null" — so optional blocks are filtered out before it is called.
  const keep = (...nodes: (Node | null)[]): Node[] => nodes.filter((n): n is Node => n !== null);

  $('[data-record-summary]').replaceChildren(
    ...keep(
    el(
      'dl',
      { class: 'space-y-px bg-line' },
      ...recordRows.map(([label, value]) =>
        el(
          'div',
          { class: 'flex items-baseline justify-between gap-4 bg-hull px-4 py-2.5' },
          el('dt', { class: 'text-sm text-ink-dim' }, label),
          el('dd', { class: 'readout text-sm text-ink' }, value),
        ),
      ),
    ),
    record.expiring.length
      ? el(
          'div',
          { class: alert({ size: 'md', class: 'mt-4' }) },
          el('p', { class: 'placard text-caution' }, 'Expiring or expired'),
          el(
            'ul',
            { class: 'mt-2 space-y-1' },
            ...record.expiring.map((doc) =>
              el(
                'li',
                { class: 'text-xs text-ink-dim' },
                `${doc.title}, ${doc.expired ? 'expired' : 'expires'} ${fmt(doc.expires)}`,
              ),
            ),
          ),
        )
      : null,
    record.missing.length
      ? el(
          'p',
          { class: 'mt-4 text-xs leading-relaxed text-ink-faint' },
          `Still holding placeholder text: ${record.missing.join(', ')}.`,
        )
      : null,
    ),
  );

  /* --- applications --- */
  $('[data-apps-summary]').replaceChildren(
    ...keep(
    el(
      'dl',
      { class: 'space-y-px bg-line' },
      ...(
        [
          ['Saved applications', String(apps.total)],
          ['With a tailored CV', String(apps.withCv)],
          ['With a cover letter', String(apps.withLetter)],
          ['Complete pairs', String(apps.complete)],
        ] as [string, string][]
      ).map(([label, value]) =>
        el(
          'div',
          { class: 'flex items-baseline justify-between gap-4 bg-hull px-4 py-2.5' },
          el('dt', { class: 'text-sm text-ink-dim' }, label),
          el('dd', { class: 'readout text-sm text-ink' }, value),
        ),
      ),
    ),
    /* The pipeline, as one line of counts. A board with six columns and four
       cards in it is a board; this is the same information in the space it
       deserves. */
    apps.pipeline?.length
      ? el(
          'div',
          { class: 'mt-4 flex flex-wrap gap-1.5' },
          ...apps.pipeline.map((entry: { status: string; count: number }) =>
            el(
              'span',
              {
                class: badge({
                  tone:
                    entry.status === 'offer'
                      ? 'ok'
                      : entry.status === 'rejected' || entry.status === 'withdrawn'
                        ? 'idle'
                        : 'active',
                }),
              },
              `${entry.status} ${entry.count}`,
            ),
          ),
        )
      : null,
    /* Due follow-ups are the only thing on this panel that is a task rather
       than a statistic, so they are the only thing given a colour. */
    apps.due?.length
      ? el(
          'div',
          { class: alert({ tone: 'notice', size: 'md', class: 'mt-4' }) },
          el('p', { class: 'placard text-amber' }, 'Follow up'),
          el(
            'ul',
            { class: 'mt-2 space-y-1' },
            ...apps.due.map((a: { company: string; role: string; status: string; followUpAt: string }) =>
              el(
                'li',
                { class: 'text-xs text-ink-dim' },
                `${[a.role, a.company].filter(Boolean).join(': ') || 'Untitled'} — ${a.status}, due ${fmt(a.followUpAt)}`,
              ),
            ),
          ),
        )
      : null,
    apps.recent.length
      ? el(
          'div',
          { class: 'mt-4' },
          el('p', { class: 'placard' }, 'Most recent'),
          el(
            'ul',
            { class: 'mt-2 space-y-1.5' },
            ...apps.recent.map((a) =>
              el(
                'li',
                { class: 'flex items-baseline justify-between gap-3 text-xs' },
                el('span', { class: 'truncate text-ink-dim' }, [a.role, a.company].filter(Boolean).join(': ') || 'Untitled'),
                el('span', { class: 'shrink-0 text-ink-faint' }, ago(a.updatedAt)),
              ),
            ),
          ),
        )
      : null,
    access.expiringSoon.length || access.neverOpened.length
      ? el(
          'div',
          { class: alert({ tone: 'notice', size: 'md', class: 'mt-4' }) },
          el('p', { class: 'placard text-amber' }, 'Links worth a look'),
          el(
            'ul',
            { class: 'mt-2 space-y-1' },
            ...access.expiringSoon.map((t) =>
              el('li', { class: 'text-xs text-ink-dim' }, `${t.label}, expires ${fmt(t.expiresAt)}`),
            ),
            ...access.neverOpened.map((t) =>
              el('li', { class: 'text-xs text-ink-dim' }, `${t.label}, issued ${ago(t.createdAt)}, never opened`),
            ),
          ),
        )
      : null,
    ),
  );
}

async function loadOverview(): Promise<void> {
  const payload = await api('/api/admin/overview');
  renderOverview(payload as Overview);
}

/* -------------------------------------------------------------------------- */
/* email templates                                                             */
/* -------------------------------------------------------------------------- */

interface EmailPreview {
  id: string;
  label: string;
  description: string;
  subject: string;
  html: string;
  text: string;
}

let emailPreviews: EmailPreview[] = [];

function renderEmailPreview(id: string): void {
  const preview = emailPreviews.find((p) => p.id === id) ?? emailPreviews[0];
  if (!preview) return;

  for (const button of $$('[data-email-tab]')) {
    button.setAttribute('aria-pressed', String(button.dataset.emailTab === preview.id));
  }

  $('[data-email-preview]').replaceChildren(
    el('p', { class: 'text-sm leading-relaxed text-ink-dim' }, preview.description),

    el(
      'div',
      { class: 'mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 border border-line bg-hull-2 px-3 py-2' },
      el('span', { class: 'placard text-[0.55rem]' }, 'Subject'),
      el('span', { class: 'readout min-w-0 break-words text-sm text-ink' }, preview.subject),
    ),

    el('iframe', {
      title: `Preview of the ${preview.label.toLowerCase()} email`,
      // An empty sandbox: no scripts, no forms, no navigation. The template has
      // none of those, and a preview of a message should not be able to act.
      sandbox: '',
      srcdoc: preview.html,
      class: 'mt-3 block h-[34rem] w-full border border-line bg-void',
    }),

    // Every message goes out as both. This is what a client that refuses HTML
    // shows, and what a screen reader in a plain-text client reads out.
    el(
      'details',
      { class: 'mt-3 border border-line bg-hull-2' },
      el(
        'summary',
        { class: 'cursor-pointer px-3 py-2 font-mono text-[0.62rem] uppercase tracking-[0.14em] text-ink-dim hover:text-amber' },
        'Plain-text version',
      ),
      el(
        'pre',
        { class: 'overflow-auto border-t border-line px-3 py-3 font-mono text-[0.7rem] leading-relaxed whitespace-pre-wrap break-words text-ink-faint' },
        preview.text,
      ),
    ),
  );
}

async function loadEmailPreviews(): Promise<void> {
  const payload = await api('/api/admin/email-preview');
  emailPreviews = payload.previews as EmailPreview[];

  $('[data-email-tabs]').replaceChildren(
    ...emailPreviews.map((preview) => {
      const button = el(
        'button',
        {
          type: 'button',
          'data-email-tab': preview.id,
          'aria-pressed': 'false',
          class:
            'bg-void px-3 py-2 font-mono text-[0.62rem] uppercase tracking-[0.14em] text-ink-dim transition-colors hover:bg-hull-2 hover:text-ink aria-pressed:bg-hull-2 aria-pressed:text-amber',
        },
        preview.label,
      );
      button.addEventListener('click', () => renderEmailPreview(preview.id));
      return button;
    }),
  );

  renderEmailPreview(emailPreviews[0]?.id ?? '');
}


export function initOverview(): void {
  /* --- sub-tabs. The overview is one screen with four readouts; these are
     panels within it, not routes of their own. --- */
  for (const button of $$('[data-ov-tab]')) {
    button.addEventListener('click', () => {
      for (const b of $$('[data-ov-tab]')) b.setAttribute('aria-pressed', String(b === button));
      for (const p of $$('[data-ov-panel]')) p.hidden = p.dataset.ovPanel !== button.dataset.ovTab;
    });
  }

  $('[data-refresh-overview]').addEventListener('click', () => {
    loadOverview().then(() => toast('Overview refreshed.')).catch((e) => toast(e.message, 'error'));
  });

  initShell({
    onReady: async () => {
      await Promise.all([
        loadOverview().catch((e) => toast(e.message, 'error')),
        loadEmailPreviews().catch((e) => toast(e.message, 'error')),
      ]);
    },
  });
}
