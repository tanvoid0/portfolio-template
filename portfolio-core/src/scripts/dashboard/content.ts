/**
 * The public-content screen: the whole site document as JSON, plus the
 * translation coverage worked out from it.
 *
 * Saving is not publishing. The public pages are built, so an edit is live once
 * a rebuild has run — which is what the Publish button asks for.
 */

import { $, api, ask, el, fmt, guardUnsaved, initShell, run, toast } from '../shell';
import { writePath } from '../../lib/i18n';
import { locales, baseLocale } from '@profile/data/locales';
import { initProjects, projectFormDirty, renderProjects } from './project-form';

/** The editor's text as the server last gave it. */
let stored = '';

async function loadContent(): Promise<void> {
  const payload = await api('/api/admin/content');
  const editor = $<HTMLTextAreaElement>('[data-content-editor]');
  editor.value = JSON.stringify(payload.content, null, 2);
  // Read back: a textarea normalises line endings.
  stored = editor.value;
  $('[data-deploy-warning]').hidden = payload.deployHookConfigured;
  $('[data-content-status]').textContent = payload.isOverride
    ? 'Currently serving your saved version.'
    : 'Currently serving the version built into the repository.';
  renderContentState(payload.state, payload.deployHookConfigured);
  renderProjects();

  await loadLanguages();
}

/* -------------------------------------------------------------------------- */
/* languages                                                                   */
/*                                                                             */
/* The dashboard stays in one language. This panel is about the content, which  */
/* is read by people who do not share the owner's — so it counts what is        */
/* missing per language and drafts the rest, and every draft is accepted by     */
/* hand before it is written anywhere.                                          */
/* -------------------------------------------------------------------------- */

interface TranslationItem {
  path: string;
  source: string;
  plain: boolean;
  translated: string;
}

/** The last drafted batch, held between "Draft translations" and "Apply". */
let translationDraft: { scope: 'content' | 'private'; target: string; items: TranslationItem[] } | null = null;

async function loadLanguages(): Promise<void> {
  const section = $('[data-languages]');

  // One language means nothing to translate and no panel to draw.
  if (locales.length < 2) return;
  section.hidden = false;

  const payload = await api('/api/admin/translate');

  const select = $<HTMLSelectElement>('[data-lang-target]');
  if (!select.options.length) {
    for (const locale of payload.locales.filter((l: any) => l.code !== payload.baseLocale)) {
      select.append(el('option', { value: locale.code }, `${locale.name} (${locale.code})`));
    }
  }

  const engines = $<HTMLSelectElement>('[data-lang-engine]');
  for (const option of Array.from(engines.options)) {
    const available = option.value === 'ai' ? payload.engines.ai : payload.engines.google;
    option.disabled = !available;
    option.textContent = option.textContent!.replace(/ (not configured)$/, '');
    if (!available) option.textContent += ' (not configured)';
  }
  const firstAvailable = Array.from(engines.options).find((option) => !option.disabled);
  if (firstAvailable && engines.selectedOptions[0]?.disabled) engines.value = firstAvailable.value;

  $('[data-lang-coverage]').replaceChildren(
    ...payload.missing.map((entry: any) =>
      el(
        'div',
        { class: 'bg-hull px-5 py-4' },
        el('dt', { class: 'placard text-[0.56rem]' }, `${entry.name} (${entry.code})`),
        el(
          'dd',
          { class: 'readout mt-1.5 text-sm' },
          el(
            'span',
            { class: entry.content + entry.private === 0 ? 'text-signal' : 'text-caution' },
            entry.content + entry.private === 0
              ? 'Complete'
              : `${entry.content + entry.private} strings missing`,
          ),
        ),
        el(
          'p',
          { class: 'mt-1 text-xs text-ink-faint' },
          `Public content ${entry.content} · Private record ${entry.private}`,
        ),
      ),
    ),
  );

  if (!payload.engines.ai && !payload.engines.google) {
    $('[data-lang-status]').textContent =
      'No translation engine configured. Set GEMINI_API_KEY and GEMINI_MODEL, or GOOGLE_TRANSLATE_API_KEY, to draft translations here. Counts above work either way.';
  }
}

function drawTranslationRows(): void {
  const rows = $('[data-lang-rows]');
  const items = translationDraft?.items ?? [];

  rows.replaceChildren(
    ...items.map((item, index) => {
      const accept = el('input', { type: 'checkbox', class: 'mt-1 size-4 shrink-0 accent-[var(--color-amber)]' });
      accept.checked = true;
      accept.dataset.langAccept = String(index);

      const draft = el('textarea', { class: 'field mt-1.5 !text-sm', rows: '2' });
      draft.value = item.translated;
      draft.addEventListener('input', () => {
        item.translated = draft.value;
      });

      return el(
        'div',
        { class: 'grid gap-4 bg-hull p-4 sm:grid-cols-[auto_1fr_1fr]' },
        accept,
        el(
          'div',
          { class: 'min-w-0' },
          el('p', { class: 'readout text-[0.6rem] text-ink-faint' }, item.path),
          el('p', { class: 'mt-1.5 text-sm leading-relaxed text-ink-dim' }, item.source),
        ),
        el(
          'div',
          { class: 'min-w-0' },
          el(
            'p',
            { class: 'readout text-[0.6rem] text-ink-faint' },
            item.plain ? 'new translation' : 'filling a gap',
          ),
          draft,
        ),
      );
    }),
  );

  $('[data-lang-count]').textContent = `${items.length} ${items.length === 1 ? 'string' : 'strings'}`;
  $('[data-lang-review]').hidden = items.length === 0;
}

async function draftTranslations(): Promise<void> {
  const target = $<HTMLSelectElement>('[data-lang-target]').value;
  const scope = $<HTMLSelectElement>('[data-lang-scope]').value as 'content' | 'private';
  const engine = $<HTMLSelectElement>('[data-lang-engine]').value as 'ai' | 'google';
  const status = $('[data-lang-status]');

  status.textContent = 'Drafting…';
  $('[data-lang-review]').hidden = true;

  const payload = await api('/api/admin/translate', {
    method: 'POST',
    body: JSON.stringify({ target, scope, engine }),
  });

  translationDraft = { scope, target, items: payload.items ?? [] };
  drawTranslationRows();

  const engineName = payload.engine === 'ai' ? 'the model' : payload.engine === 'google' ? 'Google Translate' : null;
  status.textContent = payload.items?.length
    ? `${payload.items.length} drafted by ${engineName}${payload.remaining ? `, ${payload.remaining} still to do — run again after applying these` : ''}. Nothing is saved until you apply.`
    : (payload.reason ?? 'Nothing to translate.');

  if (payload.note) toast(payload.note, 'error');
}

/**
 * Writes the accepted drafts wherever they belong.
 *
 * Content lands in the JSON textarea below, so it is still reviewed and saved
 * by the same button as any hand edit. The private record is another screen
 * now, so its drafts are written to the record itself — see the branch.
 */
async function applyTranslations(): Promise<void> {
  if (!translationDraft) return;

  const accepted = Array.from(
    document.querySelectorAll<HTMLInputElement>('[data-lang-accept]'),
  ).flatMap((box) => (box.checked ? [translationDraft!.items[Number(box.dataset.langAccept)]!] : []));

  if (!accepted.length) {
    toast('Nothing selected.', 'error');
    return;
  }

  const { scope, target } = translationDraft;

  if (scope === 'content') {
    const editor = $<HTMLTextAreaElement>('[data-content-editor]');
    let content: unknown;
    try {
      content = JSON.parse(editor.value);
    } catch (error) {
      toast(`The content editor does not hold valid JSON: ${(error as Error).message}`, 'error');
      return;
    }
    for (const item of accepted) {
      if (item.translated.trim()) writePath(content, item.path, target, baseLocale, item.translated);
    }
    editor.value = JSON.stringify(content, null, 2);
    renderProjects();
    toast(`${accepted.length} applied to the editor. Save or publish to keep them.`);
  } else {
    /* The private record is its own screen now, so there is no editor here to
       drop these into. They are read, written and put straight back instead —
       the tick boxes above were the review, and an "applied" that vanished on
       the next navigation would be a lie. */
    const { data } = await api('/api/admin/private');
    for (const item of accepted) {
      if (item.translated.trim()) writePath(data, item.path, target, baseLocale, item.translated);
    }
    await api('/api/admin/private', { method: 'PUT', body: JSON.stringify({ data }) });
    toast(`${accepted.length} written to the private record.`);
  }

  translationDraft = null;
  drawTranslationRows();
}


/**
 * Whether what is stored has reached the public site, in one line.
 *
 * The dashboard shows the record; the site shows the last build of it. Nothing
 * said which a visitor was getting, so "did that go out?" meant opening the
 * site in another tab. This is that answer, next to the button that changes it.
 */
function renderContentState(state: { savedAt: string | null; publishedAt: string | null } | undefined, hookConfigured: boolean): void {
  const node = $('[data-content-state]');
  if (!state || !state.savedAt) {
    node.textContent = 'No save recorded yet for this record.';
    node.className = 'readout text-xs text-ink-faint';
    return;
  }

  const pending =
    !state.publishedAt || new Date(state.savedAt).getTime() > new Date(state.publishedAt).getTime();

  if (!pending) {
    node.textContent = `Published ${fmt(state.publishedAt!, true)}. Nothing waiting.`;
    node.className = 'readout text-xs text-signal';
    return;
  }

  /* A hook that is not configured is the more useful thing to say: without one
     the Publish button saves and reports a failure, which reads as a bug. */
  node.textContent = hookConfigured
    ? `Saved ${fmt(state.savedAt, true)}, not yet published. The live site still shows the last build.`
    : `Saved ${fmt(state.savedAt, true)}, not yet published, and no deploy hook is configured, so Publish cannot start a build from here.`;
  node.className = `readout text-xs ${hookConfigured ? 'text-amber' : 'text-caution'}`;
}

/** The editor's document, stored. Throws what the API refused. */
const putContent = (content: unknown, publish = false) =>
  api(`/api/admin/content${publish ? '?publish=1' : ''}`, { method: 'PUT', body: JSON.stringify({ content }) });

async function saveContent(publish: boolean): Promise<void> {
  let content: unknown;
  try {
    content = JSON.parse($<HTMLTextAreaElement>('[data-content-editor]').value);
  } catch (error) {
    toast(`Invalid JSON: ${(error as Error).message}`, 'error');
    return;
  }

  const payload = await putContent(content, publish);

  if (publish && payload.published) {
    toast('Saved. A rebuild is running, allow about a minute.');
  } else if (publish) {
    toast(`Saved, but not published: ${payload.reason ?? 'unknown reason'}`, 'error');
  } else {
    toast('Draft saved.');
  }
  await loadContent();
}


export function initContent(): void {
  if (locales.length > 1) {
    $('[data-lang-draft]').addEventListener('click', (event) =>
      run(event.currentTarget as HTMLButtonElement, draftTranslations),
    );
    $('[data-lang-apply]').addEventListener('click', (event) =>
      run(event.currentTarget as HTMLButtonElement, applyTranslations),
    );
    $('[data-lang-all]').addEventListener('click', () =>
      document.querySelectorAll<HTMLInputElement>('[data-lang-accept]').forEach((box) => (box.checked = true)),
    );
    $('[data-lang-none]').addEventListener('click', () =>
      document.querySelectorAll<HTMLInputElement>('[data-lang-accept]').forEach((box) => (box.checked = false)),
    );
  }

  /* --- content --- */
  initProjects(async () => {
    await putContent(JSON.parse($<HTMLTextAreaElement>('[data-content-editor]').value));
    await loadContent();
  });
  $('[data-save-content]').addEventListener('click', (event) =>
    run(event.currentTarget as HTMLButtonElement, () => saveContent(false)),
  );
  $('[data-publish-content]').addEventListener('click', (event) =>
    run(event.currentTarget as HTMLButtonElement, () => saveContent(true)),
  );
  $('[data-revert-content]').addEventListener('click', async () => {
    if (
      !(await ask(
        'This deletes the saved record and goes back to the copy built into the repository, which may be far out of date. Download a backup first if unsure.',
        'Delete saved record',
      ))
    )
      return;
    try {
      await api('/api/admin/content', { method: 'DELETE' });
      await loadContent();
      toast('Reverted to built-in content.');
    } catch (error) {
      toast((error as Error).message, 'error');
    }
  });


  guardUnsaved(
    () => (!!stored && $<HTMLTextAreaElement>('[data-content-editor]').value !== stored) || projectFormDirty(),
  );
  initShell({ onReady: () => loadContent().catch((e) => toast(e.message, 'error')) });
}
