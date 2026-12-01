/**
 * The private-record editor.
 *
 * Every control on this screen is built from `@profile/record-fields`, so a
 * profile that carries a different record edits it here without a line of
 * markup being written for it.
 */

import { $, api, el, guardUnsaved, initShell, run, toast } from '../shell';
import { wireTidy } from '../format';
import { recordPanels, type FieldSpec, type RecordPanel } from '@profile/record-fields';
import { isLocalised, type L10n } from '../../lib/i18n';
import { locales, baseLocale } from '@profile/data/locales';
import { button } from '../../ui/button';
import { fieldClass } from '../../ui/field';

let recordData: any = null;
/** What the server holds, to tell an untouched record from an edited one. */
let stored = 'null';

/** The bare input for one value, without its label. */
function inputFor(spec: FieldSpec, current: string): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  if (spec.type === 'textarea') {
    const node = el('textarea', { class: 'field mt-1.5', rows: '2' });
    node.value = current;
    return node;
  }

  if (spec.type === 'select') {
    const node = el('select', { class: 'field mt-1.5' });
    for (const option of spec.options ?? []) node.append(el('option', { value: option }, option));
    node.value = current;
    return node;
  }

  const node = el('input', { class: 'field mt-1.5', type: 'text' });
  node.value = current;
  return node;
}

/**
 * A "Tidy" button for a long-text field.
 *
 * `plain` rather than markdown, deliberately. What is stored here is printed to
 * a reader as it stands — on the public page, in a generated CV, in a covering
 * letter — so a "##" would be two characters somebody sees. In that mode the
 * route proves that nothing but whitespace moved, character for character, and
 * refuses the answer otherwise. @see `POST /api/admin/format`.
 *
 * Only textareas get one. A job title or a date is not a wall of text, and a
 * model has no business anywhere near it.
 */
function tidyRow(control: HTMLTextAreaElement, what: string, commit: () => void): HTMLElement {
  const tidy = el('button', { type: 'button', class: button({ size: 'sm' }) }, 'Tidy') as HTMLButtonElement;
  const revert = el(
    'button',
    { type: 'button', class: button({ size: 'sm' }), hidden: 'hidden' },
    'Undo',
  ) as HTMLButtonElement;

  wireTidy({ field: control, button: tidy, revert, what, mode: 'plain', onChange: commit });
  return el('span', { class: 'mt-1 flex justify-end gap-1' }, tidy, revert);
}

/**
 * One editable field.
 *
 * A field the profile marked `l10n` gets one input per language the site
 * publishes in, each badged with its code, and hands back a `{ en, de }` map
 * rather than a string. Everything else — a date, a URL, an employer — keeps a
 * single input, because translating it would be a bug.
 *
 * On a single-language site nothing changes: `locales` has one entry, the
 * badge is pointless, and the map collapses back to a plain string on save.
 */
function fieldControl(spec: FieldSpec, value: unknown, onInput: (v: unknown) => void): HTMLElement {
  const label = el('span', { class: fieldClass.label }, spec.label);

  if (!spec.l10n || locales.length < 2) {
    const control = inputFor(spec, value === null || value === undefined ? '' : String(value));
    control.addEventListener('input', () => onInput(control.value));
    control.addEventListener('change', () => onInput(control.value));

    const field = el('label', { class: fieldClass.root }, label, control);
    if (spec.type === 'textarea') {
      field.append(tidyRow(control as HTMLTextAreaElement, spec.label.toLowerCase(), () => onInput(control.value)));
    }
    return field;
  }

  // Start from whatever is stored: a map, or a plain string that has only ever
  // existed in the base language.
  const draft: Record<string, string> = isLocalised(value as L10n)
    ? { ...(value as Record<string, string>) }
    : { [baseLocale]: value === null || value === undefined ? '' : String(value) };

  const wrapper = el('div', { class: fieldClass.root }, label);

  for (const locale of locales) {
    const control = inputFor(spec, draft[locale.code] ?? '');
    control.setAttribute('aria-label', `${spec.label} (${locale.name})`);

    const emit = () => {
      draft[locale.code] = control.value;
      onInput({ ...draft });
    };
    control.addEventListener('input', emit);
    control.addEventListener('change', emit);

    wrapper.append(
      el(
        'div',
        { class: 'mt-1.5 flex items-start gap-2' },
        el(
          'span',
          {
            class: 'readout mt-3 w-8 shrink-0 text-[0.6rem] uppercase tracking-[0.12em] text-ink-faint',
            title: locale.name,
          },
          locale.code,
        ),
        el(
          'div',
          { class: 'min-w-0 flex-1' },
          control,
          spec.type === 'textarea'
            ? tidyRow(control as HTMLTextAreaElement, `${spec.label} (${locale.name})`.toLowerCase(), emit)
            : null,
        ),
      ),
    );
  }

  return wrapper;
}

function repeater(
  title: string,
  subtitle: string,
  items: any[],
  fields: FieldSpec[],
  makeBlank: () => any,
  onChange: () => void,
): HTMLElement {
  const list = el('div', { class: 'mt-6 space-y-4' });

  function draw(): void {
    list.replaceChildren(
      ...items.map((item, index) =>
        el(
          'article',
          { class: 'border border-line bg-void/60 p-5' },
          el(
            'div',
            { class: 'flex items-center justify-between gap-4 border-b border-line pb-3' },
            el('span', { class: 'placard' }, `Entry ${String(index + 1).padStart(2, '0')}`),
            el(
              'div',
              { class: 'flex gap-2' },
              index > 0
                ? el(
                    'button',
                    { type: 'button', class: button({ size: 'icon' }), 'aria-label': 'Move up' },
                    '↑',
                  )
                : null,
              el('button', { type: 'button', class: button({ variant: 'danger', size: 'sm' }) }, 'Remove'),
            ),
          ),
          el(
            'div',
            { class: 'mt-4 grid gap-4 sm:grid-cols-2' },
            ...fields.map((spec) =>
              fieldControl(spec, item[spec.key], (value) => {
                item[spec.key] = spec.key === 'expires' && value === '' ? null : value;
                onChange();
              }),
            ),
          ),
        ),
      ),
    );

    // Wire the per-entry buttons after the nodes exist.
    list.querySelectorAll('article').forEach((article, index) => {
      const buttons = article.querySelectorAll('button');
      for (const button of buttons) {
        if (button.textContent === 'Remove') {
          button.addEventListener('click', () => {
            items.splice(index, 1);
            draw();
            onChange();
          });
        } else if (button.textContent === '↑') {
          button.addEventListener('click', () => {
            [items[index - 1], items[index]] = [items[index], items[index - 1]];
            draw();
            onChange();
          });
        }
      }
    });
  }

  draw();

  const addButton = el('button', { type: 'button', class: button({ class: 'mt-4' }) }, `Add entry`);
  addButton.addEventListener('click', () => {
    items.push(makeBlank());
    draw();
    onChange();
  });

  return el(
    'section',
    { class: 'panel rivets p-6 sm:p-8' },
    el('span', { class: 'placard text-amber' }, subtitle),
    el('h2', { class: 'font-display mt-2 text-xl font-600 uppercase tracking-tight text-ink' }, title),
    list,
    addButton,
  );
}

function fieldsPanel(panel: Extract<RecordPanel, { kind: 'fields' }>): HTMLElement {
  const target = panel.target ? (recordData[panel.target] ??= {}) : recordData;

  return el(
    'section',
    { class: 'panel rivets p-6 sm:p-8' },
    el('span', { class: 'placard text-amber' }, panel.scope),
    el('h2', { class: 'font-display mt-2 text-xl font-600 uppercase tracking-tight text-ink' }, panel.title),
    el(
      'div',
      { class: 'mt-6 grid gap-4 sm:grid-cols-2' },
      ...panel.fields.map((spec) =>
        fieldControl(spec, target[spec.key], (value) => {
          target[spec.key] = value;
        }),
      ),
    ),
  );
}

/**
 * The private record is shaped by the profile, not by this file. `recordPanels`
 * describes the editor and this walks it.
 */
function renderRecordEditor(): void {
  const noop = () => {};

  $('[data-record-editor]').replaceChildren(
    ...recordPanels.map((panel) =>
      panel.kind === 'fields'
        ? fieldsPanel(panel)
        : repeater(
            panel.title,
            panel.subtitle,
            (recordData[panel.target] ??= []),
            panel.fields,
            panel.blank,
            noop,
          ),
    ),
  );
}

async function loadRecord(): Promise<void> {
  const payload = await api('/api/admin/private');
  recordData = payload.data;
  renderRecordEditor();
  // After the render: it fills in missing containers, which is not an edit.
  stored = JSON.stringify(recordData);
}


export function initRecord(): void {
  $('[data-save-record]').addEventListener('click', (event) =>
    run(event.currentTarget as HTMLButtonElement, async () => {
      const sent = JSON.stringify(recordData);
      await api('/api/admin/private', { method: 'PUT', body: JSON.stringify({ data: recordData }) });
      stored = sent;
      toast('Private record saved.');
    }),
  );


  guardUnsaved(() => JSON.stringify(recordData) !== stored);
  initShell({ onReady: () => loadRecord().catch((e) => toast(e.message, 'error')) });
}
