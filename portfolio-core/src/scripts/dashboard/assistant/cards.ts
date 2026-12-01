/**
 * Proposal cards: the diff or preview, the boxes an approval can be amended in,
 * and the buttons that perform it.
 */

import { api, ask, el, run, toast } from '../../shell';
import type { BrowserStep, Change, DiffLine, Proposal } from '../../../lib/chat';
// Aliased: this file has locals named `button`.
import { button as buttonClass } from '../../../ui/button';
import type { ChatTurn, Conversation } from './wire';

export { proposalCard };

/**
 * One field's change, as a unified line diff.
 *
 * Red then green in the order they occur, rather than two columns side by side:
 * one word changed in a paragraph is one line each way here, where a
 * two-column view makes the reader compare two whole blocks to find it.
 */
function chatDiff(change: Change): HTMLElement {
  const row = (line: DiffLine) => {
    const tone =
      line.type === 'add'
        ? 'bg-signal/10 text-signal'
        : line.type === 'del'
          ? 'bg-caution/10 text-caution'
          : 'text-ink-faint';
    const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
    // A non-breaking space keeps an emptied line visible as a row of its own.
    return el('div', { class: `px-2 ${tone}` }, `${sign} ${line.text || ' '}`);
  };

  return el(
    'div',
    { class: 'mt-3' },
    el('p', { class: 'font-mono text-[0.66rem] text-ink-dim' }, change.path),
    el(
      'div',
      {
        class:
          'mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-void/60 py-1 font-mono text-[0.68rem] leading-relaxed',
      },
      ...change.diff.map(row),
    ),
  );
}

/** Retires a card once it has been acted on, so it cannot be pressed twice. */
function settleCard(card: HTMLElement, verdict: string): void {
  for (const button of Array.from(card.querySelectorAll('button'))) button.remove();
  card.append(el('p', { class: 'mt-3 text-xs text-signal' }, verdict));
  card.classList.add('opacity-70');
}

/** The DELETE each collection actually answers to. */
async function deleteRecord(resource: string, id: string): Promise<void> {
  if (resource === 'captures') {
    await api(`/api/admin/ingest?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    return;
  }
  const route = resource === 'applications' ? 'applications' : resource === 'tokens' ? 'tokens' : 'jobs';
  await api(`/api/admin/${route}`, { method: 'DELETE', body: JSON.stringify({ id }) });
}

/**
 * `turns` is the conversation the proposal was made in, captured by the caller
 * rather than read at click time: an approval half an hour later must record
 * itself against the conversation that asked for it, not whichever one happens
 * to be on screen.
 */
/**
 * Writes one value into a candidate document at a dotted path.
 *
 * A local copy rather than the server's `setPath`, because that one lives behind
 * the `astro:env` imports in `lib/chat.ts` and dragging those into the browser
 * bundle to reuse twenty lines is the wrong trade.
 *
 * The type of what is already there decides the type of what replaces it. The
 * boxes below hand back strings, and writing `"8"` over a number or `"true"`
 * over a boolean would save a document that no longer matches its own schema —
 * a corruption committed by an approval, which is the worst place for one.
 */
function setAt(root: unknown, path: string, text: string): void {
  const keys = path.split('.');
  let node = root as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) {
    if (!node || typeof node !== 'object') return;
    node = node[key] as Record<string, unknown>;
  }
  if (!node || typeof node !== 'object') return;

  const leaf = keys[keys.length - 1];
  const was = node[leaf];

  if (Array.isArray(was)) {
    // One per line is how the box below shows a list, so it is how it reads one.
    node[leaf] = text.split('\n').map((line) => line.trim()).filter(Boolean);
    return;
  }
  if (typeof was === 'number') {
    const parsed = Number(text.trim());
    node[leaf] = Number.isFinite(parsed) ? parsed : was;
    return;
  }
  if (typeof was === 'boolean') {
    node[leaf] = text.trim().toLowerCase() === 'true';
    return;
  }
  node[leaf] = text;
}

/** How a value is shown in an editable box, and how `setAt` expects it back. */
const asBoxText = (value: unknown): string =>
  Array.isArray(value) ? value.join('\n') : value === null || value === undefined ? '' : String(value);

/**
 * One labelled, editable box.
 *
 * The point of the whole exercise: an approval used to be take-it-or-leave-it,
 * so a proposal that was right about the change and wrong about one word cost a
 * whole round trip to say "same again but call it X". Now it is amended in place
 * and approved once. What is saved is what is in these boxes at the moment
 * Approve is pressed — never what the model originally said.
 */
function amendBox(label: string, value: unknown): { row: HTMLElement; field: HTMLTextAreaElement } {
  const field = el('textarea', {
    class:
      'mt-1 w-full resize-y rounded border border-line bg-void/60 p-2 font-mono text-[0.7rem] leading-relaxed text-ink',
    rows: String(Math.min(8, Math.max(1, asBoxText(value).split('\n').length))),
  }) as HTMLTextAreaElement;
  field.value = asBoxText(value);

  const row = el(
    'label',
    { class: 'mt-3 block' },
    el('span', { class: 'font-mono text-[0.68rem] text-ink-faint' }, label),
    field,
  );
  return { row, field };
}

/**
 * What a card needs from the screen around it.
 *
 * Passed in rather than imported: the exchange imports this module, so importing
 * it back would be a cycle.
 */
interface CardContext {
  persist: (chat: Conversation | undefined) => void;
  chatOf: (turns: ChatTurn[]) => Conversation | undefined;
  askChat: (text: string) => void;
  sendChat: (steps?: BrowserStep[]) => Promise<void>;
}

function proposalCard(proposal: Proposal, turns: ChatTurn[], ctx: CardContext): HTMLElement {
  const { persist, chatOf, askChat, sendChat } = ctx;
  const card = el('div', { class: 'border-l-2 border-amber bg-amber/10 p-4' });
  const buttons = el('div', { class: 'mt-4 flex flex-wrap items-center gap-2' });

  const note = (text: string): void => {
    turns.push({ role: 'user', text });
    persist(chatOf(turns));
  };

  const decline = el('button', { type: 'button', class: buttonClass({ size: 'sm' }) }, 'Discard') as HTMLButtonElement;
  decline.addEventListener('click', () => {
    /* A question refused is not a proposal refused: telling the model never to
       raise it again would be telling it to guess next time instead. */
    if (proposal.kind === 'ask') {
      settleCard(card, 'Left unanswered.');
      note('I am not answering that. Use your judgement, and say what you assumed.');
      return;
    }
    settleCard(card, 'Discarded. Nothing was changed.');
    note('I discarded that proposal. Do not repeat it unless I ask.');
  });

  if (proposal.kind === 'edit') {
    const publish = el('input', { type: 'checkbox', class: 'accent-signal' }) as HTMLInputElement;

    const approve = el(
      'button',
      { type: 'button', class: buttonClass({ variant: 'primary', size: 'sm' }) },
      'Approve and save',
    ) as HTMLButtonElement;

    /* One box per changed path, seeded with what the model proposed. The diff
       above each stays: the diff answers "what is changing", the box answers
       "and is that the wording I want". */
    const boxes = proposal.changes.map((change) => ({
      path: change.path,
      ...amendBox(change.path, change.after),
    }));

    approve.addEventListener('click', () =>
      run(approve, async () => {
        /* Built at click time from the boxes as they stand, onto a clone — so a
           failed request leaves the proposal exactly as it was and the amendments
           are still on screen to try again with. */
        const next = structuredClone(proposal.next);
        for (const box of boxes) setAt(next, box.path, box.field.value);

        if (proposal.resource === 'content') {
          await api(`/api/admin/content${publish.checked ? '?publish=1' : ''}`, {
            method: 'PUT',
            body: JSON.stringify({ content: next }),
          });
        } else {
          await api('/api/admin/private', { method: 'PUT', body: JSON.stringify({ data: next }) });
        }

        settleCard(card, publish.checked ? 'Saved and published.' : 'Saved. Publish when you want it live.');

        /* The transcript records whether it was approved AS PROPOSED or after
           amendment. Without that, the next turn's model reads back its own
           wording and believes it was accepted, then repeats it. */
        const amended = boxes.filter((box, index) => box.field.value !== asBoxText(proposal.changes[index].after));
        note(
          amended.length
            ? `I approved that change to the ${proposal.resource} record, but I amended ${amended
                .map((box) => box.path)
                .join(', ')} first. What is saved is my wording, not yours.`
            : `I approved that change to the ${proposal.resource} record. It is saved.`,
        );
        toast('Change saved.');
      }),
    );

    card.append(
      el(
        'span',
        { class: 'placard text-amber' },
        `Proposed change — ${proposal.resource === 'content' ? 'public content' : 'private record'}`,
      ),
      el('p', { class: 'mt-1.5 text-sm text-ink' }, proposal.reason),
      ...proposal.changes.map(chatDiff),
      el('p', { class: 'mt-4 text-xs text-ink-dim' }, 'Amend anything below before approving. What you save is what is in these boxes.'),
      ...boxes.map((box) => box.row),
    );

    buttons.append(approve, decline);
    /* Saving and publishing are separate acts everywhere else in this dashboard.
       Collapsing them here would make an approval outward-facing by accident. */
    if (proposal.resource === 'content') {
      buttons.append(
        el(
          'label',
          { class: 'flex cursor-pointer select-none items-center gap-2 text-xs text-ink-dim' },
          publish,
          'Publish too',
        ),
      );
    }
  }

  if (proposal.kind === 'delete') {
    const approve = el(
      'button',
      { type: 'button', class: buttonClass({ variant: 'primary', size: 'sm' }) },
      'Delete it',
    ) as HTMLButtonElement;

    approve.addEventListener('click', () =>
      run(approve, async () => {
        const noun = proposal.resource.replace(/s$/, '');
        if (!(await ask(`Delete this ${noun}? This cannot be undone.`, 'Delete'))) return;

        await deleteRecord(proposal.resource, proposal.id);
        settleCard(card, 'Deleted.');
        note(`I approved that deletion from ${proposal.resource}. It is gone.`);
        toast('Deleted.');
      }),
    );

    card.append(
      el('span', { class: 'placard text-amber' }, `Proposed deletion — ${proposal.resource}`),
      el('p', { class: 'mt-1.5 text-sm text-ink' }, proposal.reason),
      el(
        'pre',
        {
          class:
            'mt-3 whitespace-pre-wrap break-words rounded border border-line bg-void/60 p-2 font-mono text-[0.68rem] leading-relaxed text-ink-faint',
        },
        proposal.preview,
      ),
    );
    buttons.append(approve, decline);
  }

  if (proposal.kind === 'job') {
    const approve = el(
      'button',
      { type: 'button', class: buttonClass({ variant: 'primary', size: 'sm' }) },
      'Add to inbox',
    ) as HTMLButtonElement;

    /* Every field of the advert, editable. An advert read off somebody else's
       page is the thing most often nearly right — a title with the requisition
       number still in it, a company name written as its legal entity — and the
       fix is one word rather than another turn. `id` is left out: it is the
       upsert key, and letting it be edited turns "correct this row" into
       "silently add a second one". */
    const fields = Object.entries(proposal.job).filter(
      ([key, value]) => key !== 'id' && (value === null || typeof value !== 'object' || Array.isArray(value)),
    );
    const boxes = fields.map(([key, value]) => ({ key, ...amendBox(key, value) }));

    approve.addEventListener('click', () =>
      run(approve, async () => {
        const job = structuredClone(proposal.job);
        for (const box of boxes) setAt(job, box.key, box.field.value);

        /* The same PUT the extension's capture pipeline lands on, so the row is
           upserted by id and the inbox cap is applied once, in the route. */
        await api('/api/admin/jobs', { method: 'PUT', body: JSON.stringify({ jobs: [job] }) });

        settleCard(card, 'Added to the Jobs inbox.');

        const amended = boxes.filter(
          (box, index) => box.field.value !== asBoxText((fields[index] as [string, unknown])[1]),
        );
        note(
          amended.length
            ? `I approved that advert after amending ${amended.map((box) => box.key).join(', ')}. What is in the inbox is my wording, not yours.`
            : 'I approved that advert. It is in the Jobs inbox now.',
        );
        toast('Advert added.');
      }),
    );

    card.append(
      el('span', { class: 'placard text-amber' }, 'Proposed advert — jobs'),
      el('p', { class: 'mt-1.5 text-sm text-ink' }, proposal.reason),
      el(
        'pre',
        {
          class:
            'mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-void/60 p-2 font-mono text-[0.68rem] leading-relaxed text-ink-faint',
        },
        proposal.preview,
      ),
      el('p', { class: 'mt-4 text-xs text-ink-dim' }, 'Amend anything below before adding it. What you save is what is in these boxes.'),
      ...boxes.map((box) => box.row),
    );
    buttons.append(approve, decline);
  }

  if (proposal.kind === 'browser') {
    const approve = el(
      'button',
      { type: 'button', class: buttonClass({ variant: 'primary', size: 'sm' }) },
      'Run these steps',
    ) as HTMLButtonElement;

    approve.addEventListener('click', () =>
      run(approve, async () => {
        settleCard(card, 'Approved. Running in your browser…');
        await sendChat(proposal.steps);
      }),
    );

    card.append(
      el('span', { class: 'placard text-amber' }, 'Proposed browser actions'),
      el('p', { class: 'mt-1.5 text-sm text-ink' }, proposal.reason),
      // The page the steps will land on, when the relay has told us one.
      el('p', { class: 'mt-1 break-words text-xs text-ink-faint' }, proposal.url || '(no page reported yet)'),
      el(
        'ol',
        { class: 'mt-3 space-y-1' },
        ...proposal.steps.map((step, index) =>
          el(
            'li',
            { class: 'font-mono text-[0.68rem] leading-relaxed text-ink-dim' },
            /* Text for every verb that carries it: `select` types too. */
            `${index + 1}. ${step.action} ${step.selector}${step.text ? ` -> "${step.text}"` : ''}`,
          ),
        ),
      ),
    );
    buttons.append(approve, decline);
  }

  /**
   * A question, with its answers as controls.
   *
   * The only card here that approves nothing. Picking sends the answer as the
   * next question, which is why the model is told the turn ends: it asks, it
   * stops, and it reads the reply like any other message.
   *
   * Options are checkboxes when more than one may be picked and radios when
   * one may, because those are the two things a browser already knows how to
   * do — keyboard, screen reader and all — and a row of buttons that has to
   * learn "selected" is a worse version of both.
   */
  if (proposal.kind === 'ask') {
    const name = `ask-${crypto.randomUUID()}`;
    const boxes = proposal.options.map((option) => {
      const input = el('input', {
        type: proposal.multi ? 'checkbox' : 'radio',
        name,
        value: option.label,
        class: 'mt-0.5 shrink-0 accent-amber',
      }) as HTMLInputElement;

      return {
        label: option.label,
        input,
        row: el(
          'label',
          {
            class:
              'flex cursor-pointer items-start gap-2.5 border border-line bg-void/40 px-3 py-2 transition-colors hover:border-line-bright hover:bg-hull-2/60',
          },
          input,
          el(
            'span',
            { class: 'min-w-0' },
            el('span', { class: 'block text-sm leading-snug text-ink' }, option.label),
            option.detail ? el('span', { class: 'mt-0.5 block text-xs text-ink-faint' }, option.detail) : null,
          ),
        ),
      };
    });

    const other = el('input', {
      type: 'text',
      class: 'field mt-2 text-sm',
      placeholder: 'Something else…',
      'aria-label': 'An answer that is not on the list',
    }) as HTMLInputElement;

    const send = el(
      'button',
      { type: 'button', class: buttonClass({ variant: 'primary', size: 'sm' }) },
      'Answer',
    ) as HTMLButtonElement;

    send.addEventListener('click', () => {
      const picked = boxes.filter((box) => box.input.checked).map((box) => box.label);
      const typed = proposal.other ? other.value.trim() : '';
      const answer = [...picked, typed].filter(Boolean).join('; ');

      if (!answer) {
        toast('Pick an option, or type an answer.', 'error');
        return;
      }

      settleCard(card, `Answered: ${answer}`);
      /* Straight back through the ordinary path: the answer is a question like
         any other, and the model reads it as the next thing the owner said. */
      askChat(answer);
    });

    card.append(
      el('span', { class: 'placard text-amber' }, 'A question for you'),
      el('p', { class: 'mt-1.5 text-sm leading-relaxed text-ink' }, proposal.question),
      ...(proposal.reason ? [el('p', { class: 'mt-1 text-xs leading-relaxed text-ink-faint' }, proposal.reason)] : []),
      el('div', { class: 'mt-3 space-y-1.5' }, ...boxes.map((box) => box.row)),
      ...(proposal.other ? [other] : []),
    );

    /* Discard reads wrong under a question: nothing was proposed, so there is
       nothing to refuse. Not answering is the same as ignoring it. */
    decline.textContent = 'Skip';
    buttons.append(send, decline);
  }

  card.append(buttons);
  return card;
}
