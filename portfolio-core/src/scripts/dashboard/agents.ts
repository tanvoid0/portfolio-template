/**
 * The agent-token screen: a bearer credential for something that is not a
 * person, scoped to a subset of the admin API and revocable on its own.
 *
 * The wildcard, the scope list and the show-once panel are shared with the
 * access-links screen through `token-shared`. The two credentials differ in
 * what they open, not in how a scope list works.
 */

import { $, api, ask, el, fmt, initShell, poll, run, setBusy, toast } from '../shell';
import { badge } from '../../ui/badge';
import { button as buttonClass } from '../../ui/button';
import { empty } from '../../ui/empty';
import { NEEDS_PRIVATE_READ, TOKEN_PRESETS, secretSnippets } from '../../lib/token-presets';
import { ALL_SCOPES, bindScopeAll, renderScopeChoices, revealSecret, setScopes, tokenStatus } from './token-shared';

interface AgentScopeChoice {
  id: string;
  label: string;
  danger: boolean;
  note: string;
}

interface AgentRecord {
  id: string;
  label: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string;
  /** Kept until revoked: renews on use with no ceiling. Absent or false on a token that is not. */
  standing?: boolean;
  lastUsedAt: string | null;
  uses: number;
  revokedAt: string | null;
  note: string;
}

interface AgentLogRow {
  at: string;
  tokenId: string;
  label: string;
  method: string;
  path: string;
  outcome: string;
  from?: string[];
  to?: string[];
  missing?: string;
}

let agentScopes: AgentScopeChoice[] = [];
/* The rendered tokens, kept so the scope editor can seed itself and compare
   against what was held before, without a second fetch per Edit click. */
let agentTokens: AgentRecord[] = [];
/* Tokens whose scope editor is open. A refresh leaves those rows as they are:
   the ticks in an editor are saved nowhere else, and the thirty-second poll
   would otherwise wipe them. */
const editing = new Set<string>();

/* What a blank lifetime means is the server's call and depends on the "keep"
   box, so the field's placeholder follows the box instead of naming one number. */
let ttlDefaults = { plain: 0, standing: 0 };
const syncDays = (): void => {
  $<HTMLInputElement>('#ag-days').placeholder = String(
    $<HTMLInputElement>('[data-agent-standing]').checked ? ttlDefaults.standing : ttlDefaults.plain,
  );
};

/** The wildcard, described in the same shape as a real scope so it renders through the same code. */
const ALL_AGENT_SCOPES: AgentScopeChoice = {
  id: ALL_SCOPES,
  label: 'Everything, now and later',
  danger: true,
  note: 'Every scope below, plus any scope added after this token is issued. It still cannot mint tokens, issue access links or read a backup, because those are not scopes.',
};

const agentScopeById = (id: string): AgentScopeChoice | undefined =>
  id === ALL_SCOPES ? ALL_AGENT_SCOPES : agentScopes.find((s) => s.id === id);

/**
 * Ticking a scope that reaches the private record through the routes behind it
 * ticks `private:read` too, and says so. By hand only: a preset ticks without a
 * change event, so it stays exactly as written.
 */
function bindPrivateRead(mount: HTMLElement, name: string): void {
  mount.addEventListener('change', (event) => {
    const box = event.target as HTMLInputElement;
    if (box.name !== name || !box.checked || !NEEDS_PRIVATE_READ.includes(box.value)) return;

    const need = mount.querySelector<HTMLInputElement>(`input[name="${name}"][value="private:read"]`);
    if (!need || need.checked || need.disabled) return;
    need.checked = true;
    toast(
      `${agentScopeById(box.value)?.label ?? box.value} reaches the private record, so private:read is ticked too. Untick it to keep the record out of reach.`,
    );
  });
}

function renderAgents(tokens: AgentRecord[]): void {
  $('[data-agent-count]').textContent = `${tokens.length} total`;
  const mount = $('[data-agent-list]');

  if (!tokens.length) {
    mount.replaceChildren(el('p', { class: empty }, 'No agent tokens issued yet.'));
    return;
  }

  mount.replaceChildren(
    ...tokens.map((token) => {
      /* The row is moved, not rebuilt, so the editor and its ticks survive the
         refresh. ponytail: its counters and expiry stay as they were until the
         editor closes. Patch the card in place if that ever misleads. */
      const open = editing.has(token.id) ? mount.querySelector(`[data-agent-row="${token.id}"]`) : null;
      if (open) return open;

      const status = tokenStatus(token);
      const holdsDanger = token.scopes.some((id) => agentScopeById(id)?.danger);

      return el(
        'article',
        { class: 'bg-hull p-5', 'data-agent-row': token.id },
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
              token.standing && !token.revokedAt
                ? el(
                    'span',
                    {
                      class: badge({ tone: 'active' }),
                      title: 'Renews on every use, with no 180 day ceiling. It ends when it is revoked or left unused past its lifetime.',
                    },
                    'Standing',
                  )
                : null,
              holdsDanger && !token.revokedAt
                ? el(
                    'span',
                    {
                      class: badge({ tone: 'danger' }),
                      title: 'Holds a scope that reaches private data or publishes.',
                    },
                    'Elevated',
                  )
                : null,
            ),
            el(
              'ul',
              { class: 'mt-3 flex flex-wrap gap-1.5', 'data-agent-scopes': token.id },
              ...token.scopes.map((id) => {
                const scope = agentScopeById(id);
                return el('li', { class: badge({ tone: scope?.danger ? 'danger' : 'idle' }) }, scope?.label ?? id);
              }),
            ),
          ),
          el(
            'div',
            { class: 'flex flex-wrap gap-2' },
            status.label === 'Active'
              ? el(
                  'button',
                  { type: 'button', 'data-agent-edit': token.id, class: buttonClass({ size: 'sm' }) },
                  'Edit scopes',
                )
              : null,
            !token.revokedAt
              ? el(
                  'button',
                  { type: 'button', 'data-agent-refresh': token.id, class: buttonClass({ size: 'sm' }) },
                  'Refresh',
                )
              : null,
            !token.revokedAt
              ? el(
                  'button',
                  { type: 'button', 'data-agent-revoke': token.id, class: buttonClass({ size: 'sm' }) },
                  'Revoke',
                )
              : null,
            el(
              'button',
              { type: 'button', 'data-agent-delete': token.id, class: buttonClass({ variant: 'danger', size: 'sm' }) },
              'Delete',
            ),
          ),
        ),

        el(
          'dl',
          { class: 'mt-5 grid gap-x-6 gap-y-2 border-t border-line pt-4 sm:grid-cols-4' },
          ...[
            ['Issued', fmt(token.createdAt)],
            ['Expires', fmt(token.expiresAt), token.standing ? 'Renews on every use, no ceiling' : ''],
            ['Requests', String(token.uses ?? 0)],
            ['Last used', token.lastUsedAt ? fmt(token.lastUsedAt, true) : 'Never'],
          ].map(([label, value, hint]) =>
            el(
              'div',
              {},
              el('dt', { class: 'placard text-[0.55rem]' }, label!),
              el('dd', { class: 'readout mt-1 text-sm text-ink-dim' }, value!),
              hint ? el('dd', { class: 'mt-0.5 text-[0.68rem] leading-snug text-ink-faint' }, hint) : null,
            ),
          ),
        ),

        token.note ? el('p', { class: 'mt-4 text-xs leading-relaxed text-ink-faint' }, token.note) : null,
      );
    }),
  );
}

function renderAgentLog(entries: AgentLogRow[]): void {
  $('[data-agent-log-count]').textContent = `${entries.length} recorded`;
  const mount = $('[data-agent-log]');

  if (!entries.length) {
    mount.replaceChildren(el('p', { class: empty }, 'Nothing yet.'));
    return;
  }

  mount.replaceChildren(
    ...entries.map((entry) => {
      /* `amended` is neither a granted request nor a refused one: it is a
         change made TO the token. Colouring it with the refusals would read as
         an incident every time somebody edits a scope. */
      const amended = entry.outcome === 'amended' || entry.outcome === 'refreshed';
      const refused = !amended && entry.outcome !== 'allowed';
      const tone = amended ? 'active' : refused ? 'danger' : 'ok';
      return el(
        'div',
        { class: 'flex flex-wrap items-baseline gap-x-4 gap-y-1 bg-hull px-4 py-3' },
        el('span', { class: 'readout w-40 shrink-0 text-xs text-ink-faint' }, fmt(entry.at, true)),
        el('span', { class: badge({ tone, class: 'w-24 shrink-0 justify-center' }) }, entry.outcome),
        el('span', { class: 'readout shrink-0 text-xs text-ink-dim' }, entry.method),
        el('span', { class: 'readout min-w-0 flex-1 break-all text-xs text-ink' }, entry.path),
        el('span', { class: 'text-xs text-ink-faint' }, entry.label || entry.tokenId),
        entry.missing
          ? el('span', { class: 'readout w-full text-xs text-caution' }, `missing: ${entry.missing}`)
          : null,
        amended && entry.to
          ? el(
              'span',
              { class: 'readout w-full text-xs text-ink-faint' },
              `was ${(entry.from ?? []).join(', ') || 'nothing'} · now ${entry.to.join(', ')}`,
            )
          : null,
      );
    }),
  );
}

/**
 * Fetches and paints the list. Everything it does is safe to repeat on a timer:
 * the mint form is drawn once and a row with an open editor is left alone.
 * `closeEditor` is the one id a caller has just finished with (saved, cancelled,
 * revoked) and whose row therefore has to be redrawn.
 */
async function loadAgents(closeEditor?: string): Promise<void> {
  if (closeEditor) editing.delete(closeEditor);
  const payload = await api('/api/admin/agents');
  agentScopes = payload.scopes;
  renderScopeChoices($('[data-agent-scope-list]'), [ALL_AGENT_SCOPES, ...agentScopes], true);
  agentTokens = payload.tokens;
  renderAgents(payload.tokens);
  renderAgentLog(payload.log ?? []);

  // The cap is the server's, so it is read from the server rather than repeated
  // here — a limit written down twice is a limit that disagrees with itself.
  const days = $<HTMLInputElement>('#ag-days');
  days.max = String(payload.maxTtlDays);
  ttlDefaults = { plain: payload.defaultTtlDays, standing: payload.standingTtlDays };
  syncDays();
  $('[data-agent-ttl-hint]').textContent =
    `Days it stays valid after its last use. Blank means ${ttlDefaults.standing} for a standing token and ${ttlDefaults.plain} otherwise. Capped at ${payload.maxTtlDays}.`;
}


export function initAgents(): void {
  const scopeList = $('[data-agent-scope-list]');
  const preset = $<HTMLSelectElement>('[data-agent-preset]');
  const presetNote = $('[data-agent-preset-note]');
  bindScopeAll(scopeList);
  bindPrivateRead(scopeList, 'scopes');
  $('[data-agent-standing]').addEventListener('change', syncDays);

  // A preset ticks its scopes and nothing else. Touching a box by hand makes the list custom again.
  preset.addEventListener('change', () => {
    const chosen = TOKEN_PRESETS.find((p) => p.id === preset.value);
    presetNote.textContent = chosen?.note ?? '';
    if (chosen) setScopes(scopeList, chosen.scopes);
  });
  scopeList.addEventListener('change', () => {
    preset.value = '';
    presetNote.textContent = '';
  });

  $('[data-agent-form]').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const errorNode = $('[data-agent-error]');
    errorNode.hidden = true;

    const selected = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="scopes"]:checked')).map(
      (input) => input.value,
    );

    /* A last look before a credential exists. The scope list is already marked,
       but ticking a box and issuing a token are the same gesture here, and this
       is the only moment between them. Only for the scopes that reach private
       data or push to the public site — a confirm on every mint is a confirm
       nobody reads. */
    const elevated = selected.filter((id) => agentScopeById(id)?.danger);
    if (elevated.length) {
      const names = elevated.map((id) => agentScopeById(id)?.label ?? id).join(', ');
      if (
        !(await ask(
          selected.includes(ALL_SCOPES)
            ? 'This token will hold every scope there is, including scopes added after today. Issue it?'
            : `This token will hold: ${names}. Issue it?`,
          'Issue',
        ))
      )
        return;
    }

    // Busy from the first byte: a double-submit here would mint two tokens.
    setBusy(button, true);
    try {
      const payload = await api('/api/admin/agents', {
        method: 'POST',
        body: JSON.stringify({
          label: data.get('label'),
          scopes: selected,
          expiresInDays: data.get('expiresInDays') || null,
          standing: data.has('standing'),
          note: data.get('note'),
        }),
      });

      revealSecret($('[data-agent-reveal]'), {
        value: payload.token,
        lead: "Stored only as a hash, so it cannot be shown again. Paste it into the agent's environment, never into a file you commit.",
        hint:
          `Send it as an Authorization: Bearer header. Expires ${fmt(payload.record.expiresAt)}` +
          (payload.record.standing ? ', and renews on every use with no ceiling.' : '.') +
          (payload.clamped ? ' Shortened to the maximum allowed.' : ''),
        copied: 'Token copied to clipboard.',
        snippets: secretSnippets(location.origin, payload.token),
      });

      form.reset();
      // `reset` unticks the boxes but not a wildcard's lock on them, and the list is no longer redrawn on every load.
      setScopes(scopeList, []);
      presetNote.textContent = '';
      await loadAgents();
      toast('Token issued. Copy it now, it will not be shown again.');
    } catch (error) {
      errorNode.textContent = (error as Error).message;
      errorNode.hidden = false;
    } finally {
      setBusy(button, false);
    }
  });

/**
 * Swaps a token's scope chips for the same tick list the mint form uses.
 *
 * In place rather than in a dialog: the decision being made is "should THIS
 * token also read the private record", and the answer depends on what the token
 * already holds and what it has been used for, both of which are on the card
 * being covered up.
 */
function openScopeEditor(id: string, current: string[]): void {
  const list = $(`[data-agent-scopes="${id}"]`);

  const boxes = [ALL_AGENT_SCOPES, ...agentScopes].map((scope) =>
    el(
      'label',
      { class: 'flex items-start gap-2 text-xs leading-snug text-ink-dim' },
      el('input', { type: 'checkbox', name: 'edit-scopes', value: scope.id, class: 'mt-0.5 accent-amber' }),
      el('span', {}, el('span', { class: scope.danger ? 'text-caution' : 'text-ink' }, scope.label)),
    ),
  );

  const editor = el(
    'div',
    { class: 'mt-3 border border-line bg-hull-2 p-4', 'data-agent-editor': id },
    el('p', { class: 'placard text-[0.55rem]' }, 'Scopes'),
    el('div', { class: 'mt-3 grid gap-2 sm:grid-cols-2' }, ...boxes),
    el(
      'div',
      { class: 'mt-4 flex gap-2' },
      el('button', { type: 'button', 'data-agent-save': id, class: buttonClass({ variant: 'primary', size: 'sm' }) }, 'Save scopes'),
      el('button', { type: 'button', 'data-agent-cancel': id, class: buttonClass({ size: 'sm' }) }, 'Cancel'),
    ),
    el(
      'p',
      { class: 'mt-3 text-[0.68rem] leading-relaxed text-ink-faint' },
      'The secret does not change, so anything already holding this token keeps working and simply means something else. The change is written to the log below.',
    ),
  );

  // The wildcard's all-or-nothing behaviour and the private:read rule, same as the mint form's.
  bindScopeAll(editor, 'edit-scopes');
  bindPrivateRead(editor, 'edit-scopes');
  setScopes(editor, current, 'edit-scopes');
  list.replaceWith(editor);
  editing.add(id);
}

  // Delegated so buttons rendered later still work.
  $('[data-agent-list]').addEventListener('click', async (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!target) return;

    const editId = target.dataset.agentEdit;
    if (editId) {
      const token = agentTokens.find((t) => t.id === editId);
      if (token && !editing.has(editId)) openScopeEditor(editId, token.scopes);
      return;
    }
    const refreshId = target.dataset.agentRefresh;
    if (refreshId) {
      await run(target, async () => {
        await api('/api/admin/agents', { method: 'PATCH', body: JSON.stringify({ id: refreshId, action: 'refresh' }) });
        toast('Token refreshed. The same key keeps working.');
        await loadAgents(refreshId);
      });
      return;
    }
    if (target.dataset.agentCancel) {
      void loadAgents(target.dataset.agentCancel);
      return;
    }

    const saveId = target.dataset.agentSave;
    if (saveId) {
      await run(target, async () => {
        const editor = $(`[data-agent-editor="${saveId}"]`);
        const picked = Array.from(
          editor.querySelectorAll<HTMLInputElement>('input[name="edit-scopes"]:checked'),
        ).map((box) => box.value);

        if (picked.length === 0) {
          toast('Tick at least one scope, or revoke the token instead.', 'error');
          return;
        }

        /* Confirm only what widens, and only where the widening matters. A
           token being narrowed needs no ceremony, and a dialog on every save
           is a dialog nobody reads by the third time. */
        const before = new Set(agentTokens.find((t) => t.id === saveId)?.scopes ?? []);
        const added = picked.filter((id) => !before.has(id));
        const grave = added.filter((id) => id === ALL_SCOPES || agentScopeById(id)?.danger);
        if (grave.length) {
          const names = grave.map((id) => agentScopeById(id)?.label ?? id).join(', ');
          if (!(await ask(`Add ${names} to a token that is already out there? Whatever holds it gains that access immediately.`, 'Add'))) {
            return;
          }
        }

        await api('/api/admin/agents', {
          method: 'PATCH',
          body: JSON.stringify({ id: saveId, action: 'scopes', scopes: picked }),
        });
        toast('Scopes updated.');
        await loadAgents(saveId);
      });
      return;
    }

    const revokeId = target.dataset.agentRevoke;
    const deleteId = target.dataset.agentDelete;
    if (!revokeId && !deleteId) return;

    await run(target, async () => {
      if (revokeId) {
        if (!(await ask('Revoke this token? Any script using it stops working on its next request.', 'Revoke'))) return;
        await api('/api/admin/agents', { method: 'PATCH', body: JSON.stringify({ id: revokeId }) });
        toast('Token revoked.');
      } else {
        if (!(await ask('Delete this token permanently? Revoking is usually what you want.', 'Delete'))) return;
        await api('/api/admin/agents', { method: 'DELETE', body: JSON.stringify({ id: deleteId }) });
        toast('Token deleted.');
      }
      await loadAgents(revokeId ?? deleteId);
    });
  });


  initShell({
    onReady: () => {
      poll(loadAgents);
      return loadAgents().catch((e) => toast(e.message, 'error'));
    },
  });
}
