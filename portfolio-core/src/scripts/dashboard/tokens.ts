/**
 * The access-links screen: issue a link to the private record, and revoke one.
 *
 * A link is shown once, on the way back from minting it, and never again: the
 * record only ever stores its hash. The scope list and the show-once panel are
 * shared with the agent-token screen through `token-shared`, which mints a
 * different credential over the same kind of list.
 */

import { $, api, ask, el, fmt, initShell, run, setBusy, toast } from '../shell';
import { badge } from '../../ui/badge';
import { button as buttonClass } from '../../ui/button';
import { empty } from '../../ui/empty';
import { ALL_SCOPES, bindScopeAll, renderScopeChoices, revealSecret, setScopes, tokenStatus } from './token-shared';
import type { ScopeChoice } from './token-shared';

interface TokenRecord {
  id: string;
  label: string;
  organisation: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string | null;
  maxViews: number | null;
  views: number;
  lastSeenAt: string | null;
  revokedAt: string | null;
  note: string;
  recipientEmail?: string;
  requireEmail?: boolean;
}

interface Scope {
  id: string;
  label: string;
  description: string;
}

let scopes: Scope[] = [];

/** The wildcard, in the same shape as a real scope so it renders through the same code. */
const ALL_RECORD: ScopeChoice = {
  id: ALL_SCOPES,
  label: 'Everything in the record',
  note: 'Every section above, and any section added to the record later. Pick this for a link that should never need reissuing.',
};

/* The address is only ever used to verify the link at redemption, so the field
   means nothing until the box beside it is ticked. */
function syncRecipient(): void {
  const verify = $<HTMLInputElement>('[data-require-email-row] input');
  const email = $<HTMLInputElement>('#tk-email');
  email.disabled = !verify.checked;
  email.required = verify.checked;
}

/* The expiry the last issued link used, so the next one starts there instead of
   at "never". Storage can be refused outright, in private browsing or a locked
   down profile, and the field then just starts blank. */
const DAYS_KEY = 'access-link-days';
const recallDays = (): string => {
  try {
    return localStorage.getItem(DAYS_KEY) ?? '';
  } catch {
    return '';
  }
};
const rememberDays = (days: string): void => {
  try {
    localStorage.setItem(DAYS_KEY, days);
  } catch {
    // See above.
  }
};
const applyDays = (): void => {
  $<HTMLInputElement>('#tk-days').value = recallDays();
};

function renderTokens(tokens: TokenRecord[]): void {
  $('[data-token-count]').textContent = `${tokens.length} total`;
  const mount = $('[data-token-list]');

  if (!tokens.length) {
    mount.replaceChildren(el('p', { class: empty }, 'No links issued yet.'));
    return;
  }

  mount.replaceChildren(
    ...tokens.map((token) => {
      const status = tokenStatus(token);

      return el(
        'article',
        { class: 'bg-hull p-5' },
        el(
          'div',
          { class: 'flex flex-wrap items-start justify-between gap-4' },
          el(
            'div',
            { class: 'min-w-0' },
            el(
              'div',
              { class: 'flex flex-wrap items-center gap-3' },
              el('h3', { class: 'font-display text-xl font-600 uppercase tracking-tight text-ink' }, token.label),
              el('span', { class: status.cls }, status.label),
              token.requireEmail
                ? el(
                    'span',
                    {
                      class: badge({ tone: 'active' }),
                      title: `Requires a code sent to ${token.recipientEmail ?? ''}`,
                    },
                    'Verified',
                  )
                : null,
            ),
            token.organisation
              ? el('p', { class: 'mt-1 text-sm text-ink-dim' }, token.organisation)
              : null,
            el(
              'ul',
              { class: 'mt-3 flex flex-wrap gap-1.5' },
              ...token.scopes.map((scope) =>
                el(
                  'li',
                  { class: badge({ tone: 'idle' }) },
                  scope === ALL_SCOPES ? 'Everything' : (scopes.find((s) => s.id === scope)?.label ?? scope),
                ),
              ),
            ),
          ),
          el(
            'div',
            { class: 'flex shrink-0 gap-2' },
            !token.revokedAt
              ? el(
                  'button',
                  { type: 'button', 'data-revoke': token.id, class: buttonClass({ size: 'sm' }) },
                  'Revoke',
                )
              : null,
            el(
              'button',
              { type: 'button', 'data-delete': token.id, class: buttonClass({ variant: 'danger', size: 'sm' }) },
              'Delete',
            ),
          ),
        ),

        el(
          'dl',
          { class: 'mt-5 grid gap-x-6 gap-y-2 border-t border-line pt-4 sm:grid-cols-4' },
          ...[
            ['Issued', fmt(token.createdAt)],
            ['Expires', token.expiresAt ? fmt(token.expiresAt) : 'No expiry'],
            ['Views', token.maxViews === null ? String(token.views) : `${token.views} / ${token.maxViews}`],
            ['Last opened', token.lastSeenAt ? fmt(token.lastSeenAt, true) : 'Never'],
          ].map(([label, value]) =>
            el(
              'div',
              {},
              el('dt', { class: 'placard text-[0.55rem]' }, label!),
              el('dd', { class: 'readout mt-1 text-sm text-ink-dim' }, value!),
            ),
          ),
        ),

        token.note ? el('p', { class: 'mt-4 text-xs leading-relaxed text-ink-faint' }, token.note) : null,
      );
    }),
  );
}

async function loadTokens(): Promise<void> {
  const payload = await api('/api/admin/tokens');
  scopes = payload.scopes;
  renderScopeChoices($('[data-scope-list]'), [
    ALL_RECORD,
    ...scopes.map(({ id, label, description }) => ({ id, label, note: description })),
  ]);
  renderTokens(payload.tokens);

  // Without mail credentials a verified link could never be opened, so the
  // option is disabled rather than left to fail at redemption.
  const checkbox = $<HTMLInputElement>('[data-require-email-row] input');
  checkbox.disabled = !payload.mailConfigured;
  $('[data-require-email-row]').classList.toggle('opacity-50', !payload.mailConfigured);
  if (!payload.mailConfigured) {
    checkbox.checked = false;
    $('[data-require-email-hint]').textContent =
      'Unavailable: set GMAIL_USER and GMAIL_APP_PASSWORD to enable verification.';
    syncRecipient();
  }
}


export function initTokens(): void {
  const scopeList = $('[data-scope-list]');
  bindScopeAll(scopeList);
  $('[data-require-email-row] input').addEventListener('change', syncRecipient);
  syncRecipient();
  applyDays();

  $('[data-token-form]').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const errorNode = $('[data-token-error]');
    errorNode.hidden = true;

    const selected = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="scopes"]:checked')).map(
      (input) => input.value,
    );

    // Busy from the first byte: a double-submit here would mint two tokens.
    setBusy(button, true);
    try {
      const payload = await api('/api/admin/tokens', {
        method: 'POST',
        body: JSON.stringify({
          label: data.get('label'),
          organisation: data.get('organisation'),
          scopes: selected,
          expiresInDays: data.get('expiresInDays') || null,
          maxViews: data.get('maxViews') || null,
          note: data.get('note'),
          recipientEmail: data.get('recipientEmail'),
          requireEmail: data.get('requireEmail') === 'on',
        }),
      });

      // A path segment, not a fragment: this is the one URL the token appears
      // in, and it has to survive whatever the recipient's mail filter does to
      // links. Redemption swaps it for a cookie.
      const link = `${location.origin}/r/${encodeURIComponent(payload.token)}`;
      revealSecret($('[data-token-reveal]'), {
        value: link,
        lead: 'This link is displayed once. It is stored only as a hash, so it cannot be shown again.',
        hint: payload.record.requireEmail
          ? `Opening this link requires a code sent to ${payload.record.recipientEmail}. Forwarding it achieves nothing.`
          : 'Anyone holding this link can open the record once it is sent. Revoke it from the list below at any time.',
        copied: 'Link copied to clipboard.',
      });

      rememberDays(String(data.get('expiresInDays') ?? ''));
      form.reset();
      /* `reset` unticks the boxes but not a wildcard's lock on them, empties the
         expiry the last link used, and re-enables an address field whose box is
         now unticked. None of it is redrawn by the reload below. */
      setScopes(scopeList, []);
      applyDays();
      syncRecipient();
      await loadTokens();
      toast('Link issued. Copy it now, it will not be shown again.');
    } catch (error) {
      errorNode.textContent = (error as Error).message;
      errorNode.hidden = false;
    } finally {
      setBusy(button, false);
    }
  });

  // Delegated so buttons rendered later still work.
  $('[data-token-list]').addEventListener('click', async (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!target) return;

    const revokeId = target.dataset.revoke;
    const deleteId = target.dataset.delete;
    if (!revokeId && !deleteId) return;

    // Busy through the confirm as well — it doubles as a re-click guard while
    // the dialog is open. loadTokens() replaces the row, orphaning the button,
    // so the trailing un-busy is only doing work on the cancel path.
    await run(target, async () => {
      if (revokeId) {
        if (!(await ask('Revoke this link? Anyone holding it will immediately lose access.', 'Revoke'))) return;
        await api('/api/admin/tokens', { method: 'PATCH', body: JSON.stringify({ id: revokeId }) });
        toast('Link revoked.');
      } else {
        if (!(await ask('Delete this link permanently? This also removes it from your list.', 'Delete'))) return;
        await api('/api/admin/tokens', { method: 'DELETE', body: JSON.stringify({ id: deleteId }) });
        toast('Link deleted.');
      }
      await loadTokens();
    });
  });


  initShell({ onReady: () => loadTokens().catch((e) => toast(e.message, 'error')) });
}
