/**
 * What the access-link, agent-token and browser-pairing screens have in common:
 * a secret that is shown once and copied, a status badge, and a scope list that
 * ticks its way to a grant. One copy of each, so a fix lands on every screen.
 */

import { alert } from '../../ui/alert';
import { badge } from '../../ui/badge';
import { button as buttonClass } from '../../ui/button';
import { input } from '../../ui/field';
import { el, toast } from '../shell';

/**
 * The wildcard grant, on both token forms.
 *
 * Ticking it stores `*` rather than today's list of ids, so a token issued as
 * "everything" still means everything after a scope is added. The boxes below
 * it are checked and disabled when it is on: the server collapses the list
 * either way, but a tick that appears to do nothing is a tick nobody trusts.
 */
export const ALL_SCOPES = '*';

export interface ScopeChoice {
  id: string;
  label: string;
  note: string;
  /** Reaches private data or publishes. */
  danger?: boolean;
}

/**
 * The scope checkboxes, named `scopes`.
 *
 * A `danger` scope is drawn in the caution colour and says what it exposes on
 * the same line. None of that is enforcement, since the guard does not care how
 * a box was styled. It is there so the person ticking one has read what it means
 * before they tick it, which is the only place that decision can be made well.
 *
 * Draws once. The list does not change while a page is open, and drawing it
 * again on a refresh would untick whatever the owner is halfway through choosing.
 *
 * ponytail: a scope added by a deploy while the page is open shows after a reload.
 * Compare the incoming list with the drawn one and redraw only on a difference if
 * that ever matters.
 */
export function renderScopeChoices(mount: HTMLElement, choices: ScopeChoice[], showIds = false): void {
  if (mount.childElementCount) return;

  mount.append(
    ...choices.map((scope) =>
      el(
        'label',
        {
          class: `flex cursor-pointer gap-3 border p-3 transition-colors ${
            scope.danger ? 'border-caution/40 bg-caution/5 hover:border-caution' : 'border-line hover:border-line-bright'
          }`,
        },
        el('input', {
          type: 'checkbox',
          name: 'scopes',
          value: scope.id,
          class: `mt-1 size-4 shrink-0 ${scope.danger ? 'accent-caution' : 'accent-amber'}`,
        }),
        el(
          'span',
          {},
          el('span', { class: `block text-sm ${scope.danger ? 'text-caution' : 'text-ink'}` }, scope.label),
          showIds ? el('span', { class: 'mt-0.5 block font-mono text-[0.6rem] text-ink-faint' }, scope.id) : null,
          el(
            'span',
            { class: `${showIds ? 'mt-1' : 'mt-0.5'} block text-xs leading-snug text-ink-faint` },
            scope.note,
          ),
        ),
      ),
    ),
  );
}

/**
 * Ticks exactly `ids` among the boxes called `name`, and frees the rest.
 *
 * With the wildcard in `ids` every box is ticked and all but the wildcard are
 * locked, which is the state ticking it by hand produces. Also what puts a form
 * right after `reset()`, which unticks the boxes but leaves them locked.
 */
export function setScopes(mount: HTMLElement, ids: readonly string[], name = 'scopes'): void {
  const all = ids.includes(ALL_SCOPES);
  for (const box of mount.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) {
    box.checked = all || ids.includes(box.value);
    box.disabled = all && box.value !== ALL_SCOPES;
  }
}

/** Wires the all-or-nothing behaviour onto a scope list. Delegated, so a re-render keeps it. */
export function bindScopeAll(mount: HTMLElement, name = 'scopes'): void {
  mount.addEventListener('change', (event) => {
    const box = event.target as HTMLInputElement;
    if (box.name === name && box.value === ALL_SCOPES) setScopes(mount, box.checked ? [ALL_SCOPES] : [], name);
  });
}

/** Where a credential stands, and the badge that says so. Views and a missing expiry only exist on access links. */
export function tokenStatus(token: {
  revokedAt: string | null;
  expiresAt: string | null;
  maxViews?: number | null;
  views?: number;
}): { label: string; cls: string } {
  if (token.revokedAt) return { label: 'Revoked', cls: badge({ tone: 'danger' }) };
  if (token.expiresAt && new Date(token.expiresAt).getTime() < Date.now()) {
    return { label: 'Expired', cls: badge({ tone: 'idle' }) };
  }
  if (typeof token.maxViews === 'number' && (token.views ?? 0) >= token.maxViews) {
    return { label: 'Exhausted', cls: badge({ tone: 'idle' }) };
  }
  return { label: 'Active', cls: badge({ tone: 'ok' }) };
}

/**
 * Copies `text`, or when the clipboard is refused outright calls `select` to mark
 * the text on screen so a hand copy is one keystroke.
 */
export async function copyText(text: string, done: string, select: () => void): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    select();
    toast('Could not copy automatically. It is selected, so press Ctrl+C (Cmd+C on a Mac).', 'error');
  }
}

/**
 * The panel a freshly minted secret appears in, once.
 *
 * Filled and shown from the response to the mint request, then never again: only
 * the hash is stored, so there is nothing to show a second time. `snippets` adds
 * a "Copy as" row of the same secret dressed for wherever it is going.
 */
export function revealSecret(
  mount: HTMLElement,
  options: {
    value: string;
    lead: string;
    hint: string;
    copied: string;
    snippets?: { label: string; text: string }[];
  },
): void {
  const { value, lead, hint, copied, snippets = [] } = options;

  const field = el('input', { readonly: '', class: input({ class: 'flex-1 !text-xs' }) });
  field.value = value;
  const select = () => field.select();

  const copy = el('button', { type: 'button', class: buttonClass({ variant: 'primary', class: 'shrink-0' }) }, 'Copy');
  copy.addEventListener('click', () => copyText(value, copied, select));

  const copyAs = snippets.map((snippet) => {
    const button = el('button', { type: 'button', class: buttonClass({ size: 'sm' }) }, snippet.label);
    // On a refused clipboard the field has to hold the snippet, or a hand copy would paste the bare secret.
    const selectSnippet = () => {
      field.value = snippet.text;
      field.select();
    };
    button.addEventListener('click', () => copyText(snippet.text, `${snippet.label} copied.`, selectSnippet));
    return button;
  });

  mount.className = alert({ tone: 'notice', size: 'md', class: 'mb-6' });
  mount.replaceChildren(
    el('span', { class: badge({ tone: 'active' }) }, el('span', { class: 'lamp' }), 'Copy this now'),
    el('p', { class: 'mt-4 text-sm leading-relaxed text-ink-dim' }, lead),
    el('div', { class: 'mt-4 flex flex-wrap gap-2' }, field, copy),
    ...(copyAs.length
      ? [el('div', { class: 'mt-3 flex flex-wrap items-center gap-2' }, el('span', { class: 'placard' }, 'Copy as'), ...copyAs)]
      : []),
    el('p', { class: 'mt-3 text-xs leading-relaxed text-ink-faint' }, hint),
  );
  mount.hidden = false;
  mount.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
