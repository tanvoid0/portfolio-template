/**
 * The CV and cover-letter screen, as one Preact island.
 *
 * `scripts/dashboard/documents.ts` was 1,500 lines of hand-written DOM. This is
 * the same screen with the same behaviour — the unsaved-work guard, the send
 * gate, the review decisions, the score, the critique — rebuilt as components
 * over the `app` signal in `store.ts`. One island per page; the `.astro`
 * template is now a mount point.
 *
 * `client:only` because the screen has nothing to render until the session is
 * confirmed and the application is fetched. There is no useful server pass, and
 * `client:only` avoids hydrating against an empty one.
 */

import { useEffect, useRef } from 'preact/hooks';
import { fmt, initShell, toast } from '@core/scripts/shell';
import { app, applications, dirty, docHref, docKind, leaving, loadScreen, saveApplication, type DocKind } from './store';
import { Advert, Generate, Metadata } from './inputs';
import { Actions, Apply, AtsGate, Critique, DocFit, Preview, RawJson, Review, Score } from './panels';
import { button } from '@core/ui/button';

function Header() {
  const a = app.value;
  const saved = applications.value.some((x) => x.id === a.id);
  const kind = docKind.value;
  const sibling = kind === 'cv' ? 'letter' : 'cv';
  const siblingLabel = kind === 'cv' ? 'Cover letter' : 'CV';
  const named = [a.role, a.company].filter(Boolean).join(' at ');

  return (
    <div class="mb-6">
      <h1 class="font-display text-2xl font-600 uppercase tracking-tight text-ink">
        {kind === 'cv' ? 'CV' : 'Cover letter'}
      </h1>
      <p class="placard mt-1.5">
        For <span class="text-amber">{named || 'a new application'}</span>
      </p>
      <p class="mt-2 max-w-3xl text-sm leading-relaxed text-ink-dim">
        {kind === 'cv'
          ? 'Single column, no tables, no graphics, standard headings: the layout an applicant tracking system parses cleanly. Paste the advert and the wording is re-weighted towards it; the facts always come from your record.'
          : 'One page, four paragraphs, addressed to the employer. Same rule: it can only say things your record already supports.'}
      </p>
      <p class="mt-3 flex flex-wrap gap-2">
        <a href="/dashboard/applications" class={button({ size: 'sm' })}>
          All applications
        </a>
        <a href={docHref(sibling, saved ? a.id : undefined)} class={button({ size: 'sm' })}>
          {siblingLabel}
        </a>
        {a.jobId && (
          <a href={`/dashboard/jobs/${encodeURIComponent(a.jobId)}`} class={button({ size: 'sm' })}>
            The advert
          </a>
        )}
        {a.url && (
          <a href={a.url} target="_blank" rel="noopener" class={button({ size: 'sm' })}>
            Open advert
          </a>
        )}
      </p>
    </div>
  );
}

function Picker() {
  const a = app.value;
  const list = applications.value;
  const saved = list.some((x) => x.id === a.id);
  const kind = docKind.value;

  return (
    <>
      <label class="placard block">Application</label>
      <select
        class="field mt-2"
        value={saved ? a.id : ''}
        onChange={(e) => {
          const id = (e.currentTarget as HTMLSelectElement).value;
          location.href = docHref(kind, id || undefined);
        }}
      >
        <option value="">New application…</option>
        {list.map((item) => (
          <option key={item.id} value={item.id}>
            {`${item.company || 'Untitled'}${item.role ? `: ${item.role}` : ''} (${item.updatedAt ? fmt(item.updatedAt) : ''})`}
          </option>
        ))}
      </select>
    </>
  );
}

export default function DocumentApp({ kind, id }: { kind: DocKind; id?: string }) {
  // Fixed for the life of the page; set before any panel reads it.
  if (docKind.value !== kind) docKind.value = kind;

  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    initShell({ onReady: () => loadScreen(id) });

    /* The one thing on this screen that costs real time, a tailoring run, lives
       nowhere but this tab until Save. The browser's own warning is the whole
       mechanism; `leaving` is how this screen's own redirects get through it. */
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (leaving || !dirty.value) return;
      event.preventDefault();
    };
    addEventListener('beforeunload', onBeforeUnload);

    // `s` saves the document on screen. The key is declared once in
    // scripts/shortcuts.ts and arrives here as an event, so this screen does not
    // own a keybinding of its own.
    const onSave = () => void saveApplication().catch((e: Error) => toast(e.message, 'error'));
    addEventListener('shortcut:save', onSave);

    return () => {
      removeEventListener('beforeunload', onBeforeUnload);
      removeEventListener('shortcut:save', onSave);
    };
  }, []);

  // The heading names the advert, so several tabs open across a shortlist are
  // told apart rather than all reading "CV".
  const named = [app.value.role, app.value.company].filter(Boolean).join(' at ');
  useEffect(() => {
    const label = kind === 'cv' ? 'CV' : 'Cover letter';
    document.title = named ? `${named}, ${label}` : label;
  }, [named, kind]);

  return (
    <div>
      <Header />
      <div class="grid grid-cols-1 gap-8 xl:grid-cols-[24rem_minmax(0,1fr)] xl:items-start">
        <div class="panel rivets p-6 xl:sticky xl:top-10">
          <Picker />
          <div class="mt-4">
            <Metadata />
          </div>
          <Advert />
          <Generate />
        </div>

        <div>
          <Actions frameRef={frameRef} />
          <Apply />
          <DocFit />
          <Score />
          <AtsGate />
          <Critique />
          <Review />
          <Preview frameRef={frameRef} />
          <RawJson />
        </div>
      </div>
    </div>
  );
}
