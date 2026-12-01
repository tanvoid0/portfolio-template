/**
 * The document screen's state, as signals.
 *
 * The screen used to be `scripts/dashboard/documents.ts`: one 1,500-line
 * controller that read and wrote the DOM by hand, with a single status
 * paragraph reporting every kind of failure the same way. It is now a Preact
 * island (`DocumentApp.tsx`) whose components all read and write the signals
 * here, so a critique failure and a generate failure show in their own panels
 * rather than overwriting one line between them.
 *
 * There is exactly one `app` signal — the application on screen — and every
 * panel derives what it draws from it. The CV and the letter belong to the same
 * job, so both pages load the same record; they differ only in which half of it
 * (`docKind`) they generate and show.
 *
 * The id is in the URL and nowhere else. A reload, a bookmark or a link pasted
 * to yourself lands back on the advert you were writing against, rather than on
 * a blank form that has quietly forgotten which job it was for.
 */

import { LOCALE } from '../../../lib/region';
import { signal, computed } from '@preact/signals';
import {
  essentials,
  extractionFindings,
  renderHtml,
  renderText,
  type Application,
  type ApplicationDocument,
  type AtsFinding,
  type CvDocument,
  type LetterDocument,
} from '@lib/documents';
import { applyChanges, diffDocuments, type Change } from '@lib/review';
import { reviewNotes, type Critique } from '@lib/critique';
import { fitNotes } from '@lib/jobs';
import { scoreCv, DEFAULT_REGION_ID, type RegionId } from '@lib/score';
import * as theme from '@profile/theme';
import type { ApplyQuestion, StandardAnswer } from '@lib/apply';
import { api, ask, toast } from '@core/scripts/shell';
import { confirmDelete, fetchApplications, putApplication, putThroughGate } from '../applications';

export type DocKind = 'cv' | 'letter';

/* Optional on the profile: read with a fallback, like the route does. */
export const VARIANTS = (theme as { variants?: { labels: Record<string, string> } }).variants?.labels ?? {};

/* -------------------------------------------------------------------------- */
/* signals                                                                     */
/* -------------------------------------------------------------------------- */

/** Which document this page builds, and half of every URL it writes. Set once by the island on mount. */
export const docKind = signal<DocKind>('cv');

/** Every saved application, newest first — the picker's options. */
export const applications = signal<Application[]>([]);

/** The application on screen: the one shared signal every panel reads. */
export const app = signal<Application>(blankApplication());

/** Everything the applicant could truthfully say, fetched once per load. */
export const recordBlob = signal('');

/**
 * `app` as it was the last time it agreed with the store, serialised.
 *
 * A serialisation rather than a dirty flag, so putting a word back the way it
 * was counts as not having changed anything, which is what stops the
 * unsaved-work warning from crying wolf and being clicked through.
 */
export const storedSnapshot = signal('');

/** True while the document on screen differs from the last saved state. */
export const dirty = computed(() => JSON.stringify(app.value) !== storedSnapshot.value);

/** A generation in review: the kept/discarded/amended decisions over the model's changes. */
export interface ReviewState {
  baseline: ApplicationDocument;
  tailored: ApplicationDocument;
  changes: Change[];
  /** Keyed by change id. `value` is whatever the reviewer settled on. */
  decisions: Record<string, { keep: boolean; value: string }>;
}

export const review = signal<ReviewState | null>(null);

/** The untailored score this review started from, so a kept change can be read against it. */
export const baselineScore = signal<number | null>(null);

/* --- per-panel state, so one panel's failure is not another's status line --- */

/** The Generate panel's own line: what the last build did, or why it did not. */
export const docStatus = signal('Nothing generated yet.');
export const generating = signal(false);

/** The read-back panel. `note` carries "changed, read again" and "reading…" states. */
export const critiqueState = signal<{ value: Critique | null; note: string; busy: boolean }>({
  value: null,
  note: '',
  busy: false,
});

/**
 * The PDF read-back. The ATS gate reports on the model's document for
 * free; this reports on the file the employer actually receives, extracted in
 * the browser from the PDF the owner just printed.
 */
export const pdfCheck = signal<{ busy: boolean; error: string; findings: AtsFinding[] | null; name: string }>({
  busy: false,
  error: '',
  findings: null,
  name: '',
});

export const saving = signal(false);

/** The apply panel's data for the application on screen. `null` until loaded. */
export const applyData = signal<{ url: string; questions: ApplyQuestion[]; standard: StandardAnswer[] } | null>(null);

/** Set before navigation this screen asked for, so its own redirects do not warn. */
export let leaving = false;

/* -------------------------------------------------------------------------- */
/* helpers                                                                     */
/* -------------------------------------------------------------------------- */

export function blankApplication(): Application {
  return {
    id: `app-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    company: '',
    role: '',
    reference: '',
    jobAd: '',
    region: DEFAULT_REGION_ID,
    cv: null,
    letter: null,
    selection: undefined,
    status: 'draft',
    appliedAt: '',
    followUpAt: '',
    source: '',
    notes: '',
    createdAt: '',
    updatedAt: '',
  };
}

export const docOf = (k: DocKind = docKind.value): CvDocument | LetterDocument | null =>
  k === 'cv' ? app.value.cv : app.value.letter;

/** Where this application lives. `id` omitted means the unsaved one. */
export const docHref = (k: DocKind, id?: string): string =>
  `/dashboard/${k}${id ? `/${encodeURIComponent(id)}` : ''}`;

const isSaved = (): boolean => applications.value.some((a) => a.id === app.value.id);

/** Merge fields into the application signal without disturbing the document references. */
export function patch(fields: Partial<Application>): void {
  app.value = { ...app.value, ...fields };
}

/** Where this screen sends the browser deliberately: saving a new application, or deleting one. */
function goTo(href: string): void {
  leaving = true;
  location.href = href;
}

const recordText = (): string => recordBlob.value;

/* -------------------------------------------------------------------------- */
/* the document                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Puts a freshly built or edited document on screen.
 *
 * A verdict about the document that was here a moment ago is worse than no
 * verdict: it is the one state in which somebody sends a draft believing it was
 * checked. So the critique is cleared on every change, both from the panel and
 * from the record, because a save that carried the old critique across would
 * file a clean verdict about a document nobody had read, and the send gate
 * reads the record.
 */
export function setDoc(k: DocKind, doc: ApplicationDocument): void {
  const next: Application = { ...app.value, [k]: doc };
  if (next.critique?.[k]) {
    const { [k]: _dropped, ...rest } = next.critique;
    next.critique = rest;
  }
  app.value = next;
  pdfCheck.value = { busy: false, error: '', findings: null, name: '' };
  critiqueState.value = { value: null, note: 'The document changed. Read it back again.', busy: false };
}

/* -------------------------------------------------------------------------- */
/* review                                                                      */
/* -------------------------------------------------------------------------- */

/** The document that results from applying the kept decisions to the baseline. */
function applyReview(k: DocKind): void {
  const state = review.value;
  if (!state) return;

  const accepted: Record<string, string> = {};
  for (const [id, decision] of Object.entries(state.decisions)) {
    if (decision.keep) accepted[id] = decision.value;
  }
  setDoc(k, applyChanges(state.baseline, state.tailored, accepted) as CvDocument | LetterDocument);
}

export function setKeep(id: string, keep: boolean): void {
  const state = review.value;
  if (!state || !state.decisions[id]) return;
  review.value = {
    ...state,
    decisions: { ...state.decisions, [id]: { ...state.decisions[id]!, keep } },
  };
  applyReview(docKind.value);
}

export function editChange(id: string, value: string): void {
  const state = review.value;
  if (!state || !state.decisions[id]) return;
  // Editing is an act of keeping: nobody rewrites a change they are throwing away.
  review.value = {
    ...state,
    decisions: { ...state.decisions, [id]: { keep: true, value } },
  };
  applyReview(docKind.value);
}

export function keepAll(keep: boolean): void {
  const state = review.value;
  if (!state) return;
  const decisions: ReviewState['decisions'] = {};
  for (const [id, d] of Object.entries(state.decisions)) decisions[id] = { ...d, keep };
  review.value = { ...state, decisions };
  applyReview(docKind.value);
}

function startReview(k: DocKind, baseline: ApplicationDocument, tailored: ApplicationDocument): number {
  const changes = diffDocuments(baseline, tailored);
  const decisions: ReviewState['decisions'] = {};
  // Kept by default: the tailored version is what was asked for, and turning
  // individual changes off is a smaller job than turning them all on.
  for (const c of changes) decisions[c.id] = { keep: true, value: c.after };

  review.value = { baseline, tailored, changes, decisions };

  if (k === 'cv') {
    baselineScore.value = scoreCv(
      baseline as CvDocument,
      app.value.jobAd,
      (app.value.region as RegionId) ?? DEFAULT_REGION_ID,
      recordText(),
    ).total;
  }
  return changes.length;
}

export function clearReview(): void {
  review.value = null;
  baselineScore.value = null;
}

/* -------------------------------------------------------------------------- */
/* loading                                                                     */
/* -------------------------------------------------------------------------- */

async function loadRecordText(): Promise<void> {
  const [content, priv] = await Promise.all([
    api('/api/admin/content').catch(() => null),
    api('/api/admin/private').catch(() => null),
  ]);
  recordBlob.value = `${JSON.stringify(content?.content ?? {})} ${JSON.stringify(priv?.data ?? {})}`;
}

async function loadApplications(): Promise<void> {
  applications.value = await fetchApplications();
}

/** Puts one application on screen. A structured clone keeps edits out of the cached list until saved. */
export function showApplication(found: Application | undefined): void {
  app.value = found ? (JSON.parse(JSON.stringify(found)) as Application) : blankApplication();
  clearReview();
  pdfCheck.value = { busy: false, error: '', findings: null, name: '' };
  docStatus.value = docOf() ? `Loaded, last saved ${new Date(app.value.updatedAt || Date.now()).toLocaleString(LOCALE)}.` : 'Nothing generated yet.';
  // The stored critique belongs to the document that was saved with it — the one
  // moment an older critique is still about what is on screen.
  critiqueState.value = { value: app.value.critique?.[docKind.value] ?? null, note: '', busy: false };
  storedSnapshot.value = JSON.stringify(app.value);
}

/** Loads what the screen shows after the session is confirmed good. */
export async function loadScreen(applicationId: string | undefined): Promise<void> {
  await Promise.all([loadApplications(), loadRecordText()]).catch((e: Error) => toast(e.message, 'error'));
  const found = applicationId ? applications.value.find((a) => a.id === applicationId) : undefined;
  if (applicationId && !found) {
    docStatus.value = 'No application with that id. It may have been deleted.';
    toast('That application no longer exists.', 'error');
  }
  showApplication(found);
}

/* -------------------------------------------------------------------------- */
/* generate                                                                    */
/* -------------------------------------------------------------------------- */

const generatingLine = (against: boolean, answering: boolean): string => {
  const doing = [against ? 'against what the assessment found' : '', answering ? 'answering the last read back' : '']
    .filter(Boolean)
    .join(' and ');
  return doing ? `Generating ${doing}…` : 'Generating, this usually takes 10 to 20 seconds…';
};

export async function generate(tailor: boolean, typed: string, k: DocKind = docKind.value): Promise<boolean> {

  /* The last read back goes in with whatever the owner typed, so a second draft
     answers the reviewer rather than rolling the dice again. Typed notes first:
     they are the owner's instruction for this draft, where the findings are a
     report about the last one. Then the verdict the advert was given. */
  const answering = tailor ? reviewNotes(app.value.critique?.[k]?.findings, k) : '';
  const asked = tailor ? fitNotes(app.value.fit, k) : '';
  const notes = [typed.trim(), asked, answering].filter(Boolean).join('\n\n');

  generating.value = true;
  docStatus.value = tailor ? generatingLine(Boolean(asked), Boolean(answering)) : 'Building…';

  try {
    const payload = await api('/api/admin/generate', {
      method: 'POST',
      body: JSON.stringify({
        kind: k,
        company: app.value.company,
        role: app.value.role,
        reference: app.value.reference,
        jobAd: tailor ? app.value.jobAd : '',
        notes: tailor ? notes : '',
        selection: k === 'cv' ? app.value.selection : undefined,
        variant: k === 'cv' ? app.value.variant ?? '' : undefined,
      }),
    });

    if (k === 'cv' && typeof payload.variant === 'string' && payload.variant) {
      patch({ variant: payload.variant });
    }
    setDoc(k, payload.document);

    if (payload.tailored && payload.baseline) {
      const count = startReview(k, payload.baseline, payload.document);
      docStatus.value = count
        ? `${count} suggested ${count === 1 ? 'change' : 'changes'} below, all kept for now. Check every line before you send it.`
        : 'Tailoring changed nothing. The document is your record as it stands.';
    } else {
      clearReview();
      docStatus.value = payload.reason ?? 'Built from your record, untailored.';
    }
    if (!payload.tailored && tailor) toast(payload.reason ?? 'Returned the untailored version.', 'error');
    return Boolean(payload.tailored);
  } finally {
    generating.value = false;
  }
}

/** Trims whatever is on screen to one page. Works on a tailored draft too, and costs no model call. */
export function brief(): void {
  const doc = docOf('cv');
  if (!doc) throw new Error('Generate the document first.');
  clearReview();
  setDoc('cv', essentials(doc as CvDocument));
  docStatus.value = 'Cut to one page. Build again for the full version.';
}

/* -------------------------------------------------------------------------- */
/* read it back                                                                */
/* -------------------------------------------------------------------------- */

export async function critiqueDoc(k: DocKind = docKind.value): Promise<void> {
  const doc = docOf(k);
  if (!doc) return;
  if (!app.value.jobAd.trim()) {
    toast('Paste the advert first. A critique is against one job, not in general.', 'error');
    return;
  }

  critiqueState.value = { value: null, note: 'Reading…', busy: true };
  try {
    const payload = await api('/api/admin/critique', {
      method: 'POST',
      body: JSON.stringify({ id: app.value.id, kind: k, document: doc, jobAd: app.value.jobAd }),
    });
    const critique = payload.critique as Critique;
    critiqueState.value = { value: critique, note: '', busy: false };
    if (payload.filed) patch({ critique: { ...app.value.critique, [k]: critique } });
    else toast('Read back, but not filed: save the application to keep the findings.', 'error');
  } catch (error) {
    critiqueState.value = { value: null, note: '', busy: false };
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* the printed file                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Reads the PDF the owner just printed back through `pdfjs-dist`, extracts its
 * text, and runs `extractionFindings` on it — so the ATS gate reports on the
 * file the employer receives, not only on the model's document. pdfjs is a
 * megabyte, so it is imported here only when a file is actually dropped in.
 */
export async function checkPdf(file: File): Promise<void> {
  const doc = docOf();
  if (!doc) return;
  pdfCheck.value = { busy: true, error: '', findings: null, name: file.name };
  try {
    const { extractPdfText } = await import('./pdf');
    const text = await extractPdfText(file);
    pdfCheck.value = { busy: false, error: '', findings: extractionFindings(doc, text), name: file.name };
  } catch (error) {
    pdfCheck.value = { busy: false, error: (error as Error).message, findings: null, name: file.name };
  }
}

/* -------------------------------------------------------------------------- */
/* output actions                                                              */
/* -------------------------------------------------------------------------- */

function requireDoc(): CvDocument | LetterDocument {
  const doc = docOf();
  if (!doc) throw new Error('Generate the document first.');
  return doc;
}

export function printDoc(frame: HTMLIFrameElement | null): void {
  requireDoc();
  frame?.contentWindow?.focus();
  frame?.contentWindow?.print();
}

export function downloadDoc(): void {
  const doc = requireDoc();
  // Word opens HTML served under this type and keeps the structure, which gives
  // a .doc upload for the portals that refuse PDFs. The continuous version:
  // Word paginates by itself.
  const url = URL.createObjectURL(new Blob([renderHtml(doc, 'flow')], { type: 'application/msword' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${doc.filename}.doc`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export async function copyDocText(): Promise<void> {
  const doc = requireDoc();
  await navigator.clipboard.writeText(renderText(doc));
  toast('Plain text copied, paste this into the application form.');
}

export function applyJson(value: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error(`Invalid JSON: ${(error as Error).message}`);
  }
  // Hand-editing the whole document supersedes the change list.
  clearReview();
  setDoc(docKind.value, parsed as CvDocument | LetterDocument);
  docStatus.value = 'Your edits are showing in the preview. Save the application to keep them.';
}

/* -------------------------------------------------------------------------- */
/* save and delete                                                             */
/* -------------------------------------------------------------------------- */

/** Set once a PUT has come back OK, so `markApplied` can tell a failed reload from a failed send. */
let putAccepted = false;

export async function saveApplication(): Promise<void> {
  if (!app.value.company && !app.value.role) {
    throw new Error('Give the application a company or a job title first.');
  }
  const k = docKind.value;
  const isNew = !isSaved();

  // The send gate: a refusal is put to the person, and a no saves nothing.
  const payload = await putThroughGate((force) => putApplication(app.value, force));
  if (!payload) return;
  app.value = payload.application;
  putAccepted = true;

  if (isNew) {
    goTo(docHref(k, app.value.id));
    return;
  }

  await loadApplications();
  storedSnapshot.value = JSON.stringify(app.value);
  toast('Application saved.');
}

/* -------------------------------------------------------------------------- */
/* prepare: tailor, save and read back, both documents, one press              */
/* -------------------------------------------------------------------------- */

export const preparing = signal(false);

export async function prepareApplication(typed: string): Promise<void> {
  if (!app.value.jobAd.trim()) throw new Error('Paste the advert first.');
  if (!isSaved()) throw new Error('Save the application first.');
  if (
    (app.value.cv || app.value.letter) &&
    !(await ask('This writes the CV and cover letter again and saves over the ones on file.', 'Write again'))
  ) {
    return;
  }

  preparing.value = true;
  try {
    for (const k of ['cv', 'letter'] as const) {
      // An untailored fallback is not saved: it would replace a better document.
      if (!(await generate(true, typed, k))) throw new Error('The model did not tailor it, so nothing more was saved.');
      docStatus.value = k === 'cv' ? 'CV written. Saving and reading it back…' : 'Letter written. Saving and reading it back…';
      await saveApplication();
      await critiqueDoc(k);
      // The read back is filed by the server, so it is not an unsaved edit.
      storedSnapshot.value = JSON.stringify(app.value);
    }
    docStatus.value = 'CV and cover letter saved and read back. Read both before you send them.';
    toast('Application prepared.');
  } finally {
    preparing.value = false;
    // The panels may be showing the other document: put this page's own back.
    clearReview();
    critiqueState.value = { value: app.value.critique?.[docKind.value] ?? null, note: '', busy: false };
  }
}

/* -------------------------------------------------------------------------- */
/* apply by hand                                                               */
/* -------------------------------------------------------------------------- */

/* Answers are already on the server, so only they enter the stored snapshot; any other unsaved edit stays dirty. */
const keepAnswers = (answers: Application['answers']) =>
  (storedSnapshot.value = JSON.stringify({ ...JSON.parse(storedSnapshot.value || '{}'), answers }));

export async function loadApply(): Promise<void> {
  const payload = await api(`/api/admin/apply?id=${encodeURIComponent(app.value.id)}`);
  applyData.value = payload;
  patch({ answers: payload.answers });
  keepAnswers(payload.answers);
}

/** Drafts the free-text answers. Patched into `app` so the next whole-record save keeps them. */
export async function draftAnswers(): Promise<void> {
  const payload = await api('/api/admin/apply', { method: 'POST', body: JSON.stringify({ id: app.value.id }) });
  patch({ answers: payload.answers });
  keepAnswers(payload.answers);
  toast('Answers drafted. Read each one before you paste it.');
}

export async function markApplied(): Promise<void> {
  const before = app.value.status;
  patch({ status: 'applied' });
  putAccepted = false;
  try {
    await saveApplication();
  } finally {
    // A refused or cancelled send must not leave the screen claiming it went;
    // one that went through but whose reload failed did go.
    if (!putAccepted && !applications.value.some((x) => x.id === app.value.id && x.status === 'applied')) patch({ status: before });
  }
}

export async function deleteApplication(): Promise<void> {
  if (!isSaved()) throw new Error('This application has not been saved yet.');
  if (await confirmDelete(app.value.id)) goTo(docHref(docKind.value));
}
