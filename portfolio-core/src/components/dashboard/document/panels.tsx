/**
 * The output side of the document screen, one panel per concern.
 *
 * Each of these used to be a branch of one 1,500-line controller writing into a
 * shared status paragraph. As components they each own their loading, error and
 * empty state, so a critique failure and a generate failure no longer read the
 * same, and the send gate and the PDF read-back have a panel to live in rather
 * than a sentence to fight over.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import { atsFindings, renderHtml, type AtsFinding } from '@lib/documents';
import { scoreCv, DEFAULT_REGION_ID, type RegionId, type Severity } from '@lib/score';
import { blocking, type Finding } from '@lib/critique';
import type { Change } from '@lib/review';
import {
  app,
  applications,
  applyData,
  baselineScore,
  copyDocText,
  critiqueDoc,
  critiqueState,
  deleteApplication,
  docKind,
  docOf,
  downloadDoc,
  pdfCheck,
  printDoc,
  recordBlob,
  review,
  checkPdf,
  editChange,
  keepAll,
  setKeep,
  applyJson,
  saveApplication,
  dirty,
  draftAnswers,
  loadApply,
  markApplied,
} from './store';
import { toast } from '@core/scripts/shell';
import { FIT_COLOUR } from '../applications';
import { BusyButton, useAction } from './shared';
import { WordDiff } from './WordDiff';
import { button } from '@core/ui/button';

/* -------------------------------------------------------------------------- */
/* what this advert asks (carried over from the inbox verdict)                 */
/* -------------------------------------------------------------------------- */

export function DocFit() {
  const fit = app.value.fit;
  const notable = (fit?.requirements ?? []).filter((r) => r.level !== 'green');
  if (!notable.length) return null;

  const amber = notable.filter((r) => r.level === 'amber').length;
  const red = notable.length - amber;
  const count = [amber ? `${amber} to evidence` : '', red ? `${red} not to claim` : ''].filter(Boolean).join(', ');

  return (
    <details class="panel mb-4 p-5" open>
      <summary class="placard cursor-pointer select-none">
        What this advert asks · <span class="text-ink-dim">{count}</span>
      </summary>
      <p class="mt-3 text-xs leading-relaxed text-ink-faint">
        From the assessment on the advert's own screen, and sent with every tailoring run: the amber lines as evidence
        to surface, the red ones as claims not to make. Assess the advert again there and this follows.
      </p>
      <div class="mt-4 space-y-1.5">
        {notable.map((req, i) => (
          <div key={i} class="flex items-baseline gap-3 border-l-2 pl-3" style={`border-color:${FIT_COLOUR[req.level]}`}>
            <span
              class="shrink-0 font-mono text-[0.62rem] uppercase tracking-[0.12em]"
              style={`color:${FIT_COLOUR[req.level]}`}
            >
              {req.level === 'amber' ? 'evidence' : 'do not claim'}
            </span>
            <span class="text-xs leading-relaxed text-ink-dim">
              {req.requirement}
              {req.evidence && req.level === 'amber' ? <span class="block text-ink-faint">{req.evidence}</span> : null}
            </span>
          </div>
        ))}
      </div>
    </details>
  );
}

/* -------------------------------------------------------------------------- */
/* score                                                                       */
/* -------------------------------------------------------------------------- */

const SEVERITY_COLOUR: Record<Severity, string> = {
  fix: 'text-caution',
  improve: 'text-amber',
  ok: 'text-signal',
};
const SEVERITY_MARK: Record<Severity, string> = { fix: '✕', improve: '!', ok: '✓' };

function scoreColour(score: number): string {
  if (score >= 75) return 'var(--color-signal)';
  if (score >= 50) return 'var(--color-amber)';
  return 'var(--color-caution)';
}

function ChipRow({ label, hint, terms, tone }: { label: string; hint: string; terms: string[]; tone: string }) {
  if (!terms.length) return null;
  return (
    <div>
      <p class="placard text-[0.56rem]">{label}</p>
      <p class="mt-1 text-xs text-ink-faint">{hint}</p>
      <div class="mt-2 flex flex-wrap gap-1.5">
        {terms.map((term, i) => (
          <span key={i} class={`readout border border-line px-2 py-0.5 text-[0.68rem] ${tone}`}>
            {term}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The CV score, worked out in the browser from the document and the advert. Nothing is sent anywhere. */
export function Score() {
  if (docKind.value !== 'cv') return null;
  const doc = app.value.cv;
  if (!doc) return null;

  const score = scoreCv(doc, app.value.jobAd, (app.value.region as RegionId) ?? DEFAULT_REGION_ID, recordBlob.value);
  const base = baselineScore.value;
  const difference = base !== null && score.total !== base ? score.total - base : null;

  const order: Severity[] = ['fix', 'improve', 'ok'];
  const notes = score.bands
    .flatMap((band) => band.notes)
    .sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));

  return (
    <section class="panel mb-4 p-5">
      <div class="flex flex-wrap items-start justify-between gap-5">
        <div class="flex items-center gap-4">
          <div
            class="grid size-20 shrink-0 place-items-center rounded-full border-2 font-display text-2xl font-600 text-ink"
            style={`border-color:${scoreColour(score.total)};color:${scoreColour(score.total)}`}
          >
            {score.total}
          </div>
          <div>
            <h2 class="placard">CV score</h2>
            <p class="mt-1 text-sm text-ink">{score.verdict}</p>
            <p class="mt-0.5 text-xs text-ink-faint">
              {score.words} words, about {score.pages} page{score.pages === 1 ? '' : 's'}.
            </p>
            {difference !== null && (
              <p
                class="readout mt-1 text-xs"
                style={`color:${difference > 0 ? 'var(--color-signal)' : 'var(--color-caution)'}`}
              >
                {difference > 0 ? '+' : ''}
                {difference} against the untailored version ({base})
              </p>
            )}
          </div>
        </div>
        <div class="grid min-w-[16rem] flex-1 gap-1.5">
          {score.bands.map((band, i) => (
            <div key={i} class="flex items-center gap-3">
              <span class="w-28 shrink-0 font-mono text-[0.62rem] uppercase tracking-[0.12em] text-ink-dim">
                {band.label}
              </span>
              <span class="h-1.5 flex-1 bg-hull-3">
                <span class="block h-full" style={`width:${band.score}%;background:${scoreColour(band.score)}`} />
              </span>
              <span class="w-8 shrink-0 text-right font-mono text-[0.68rem] text-ink-dim">{band.score}</span>
            </div>
          ))}
        </div>
      </div>

      <div class="mt-5 space-y-1.5">
        {notes.map((note, i) => (
          <p key={i} class="flex gap-2 text-sm leading-relaxed text-ink-dim">
            <span class={`${SEVERITY_COLOUR[note.severity]} font-mono`}>{SEVERITY_MARK[note.severity]}</span>
            {note.text}
          </p>
        ))}
      </div>

      <div class="mt-5 space-y-3">
        <ChipRow
          label="Free marks"
          hint="The advert asks for these and your record backs them up. Say them in the CV."
          terms={score.missing}
          tone="text-amber"
        />
        <ChipRow
          label="Genuine gaps"
          hint="Nothing in your record supports these. Leave them out, and treat them as the training to go and get."
          terms={score.gaps}
          tone="text-ink-faint"
        />
        <ChipRow label="Already covered" hint="The advert's own words, already in the CV." terms={score.matched} tone="text-signal" />
      </div>

      <p class="mt-4 text-xs leading-relaxed text-ink-faint">
        Worked out here in the browser from the document and the advert. Nothing is sent anywhere and it costs nothing,
        so it re-scores as you keep and discard changes.
      </p>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* will it survive being parsed (ATS gate + printed-file read-back)         */
/* -------------------------------------------------------------------------- */

function FindingLines({ found }: { found: AtsFinding[] }) {
  return (
    <div class="space-y-1.5">
      {found.map((finding, i) => (
        <p key={i} class="flex items-baseline gap-3 text-xs leading-relaxed text-ink-dim">
          <span
            class={`shrink-0 font-mono text-[0.62rem] uppercase tracking-[0.12em] ${
              finding.level === 'fix' ? 'text-caution' : 'text-amber'
            }`}
          >
            {finding.level === 'fix' ? 'fix' : 'check'}
          </span>
          {finding.what}
        </p>
      ))}
    </div>
  );
}

export function AtsGate() {
  const doc = docOf();
  if (!doc) return null;

  const found = atsFindings(doc);
  const blockingCount = found.filter((f) => f.level === 'fix').length;
  const pdf = pdfCheck.value;

  return (
    <section class="panel mb-4 p-5">
      <div class="flex flex-wrap items-baseline justify-between gap-3">
        <h2 class="placard">Will it survive being parsed</h2>
        <p class="font-mono text-[0.68rem] text-ink-faint">
          {found.length
            ? blockingCount
              ? `${blockingCount} that will lose something`
              : `${found.length} worth fixing`
            : 'The text checks pass'}
        </p>
      </div>
      <p class="mt-1 text-xs leading-relaxed text-ink-faint">
        Facts about the text, not opinions about the writing: an address block a parser can find, dates it can read,
        characters that come through extraction as something other than what they look like. Nothing is sent anywhere.
      </p>
      {found.length > 0 && <div class="mt-4"><FindingLines found={found} /></div>}

      {/* The one file the employer receives, read back. */}
      <div class="mt-5 border-t border-line pt-4">
        <div class="flex flex-wrap items-baseline justify-between gap-3">
          <h3 class="placard text-[0.56rem]">And the printed file</h3>
          <label class={button({ size: 'sm', class: 'cursor-pointer' })}>
            {pdf.busy ? 'Reading…' : pdf.name ? 'Check another file' : 'Check the printed PDF'}
            <input
              type="file"
              accept="application/pdf,.pdf"
              class="sr-only"
              disabled={pdf.busy}
              onChange={(event) => {
                const input = event.currentTarget as HTMLInputElement;
                const file = input.files?.[0];
                if (file) void checkPdf(file);
                input.value = '';
              }}
            />
          </label>
        </div>
        <p class="mt-1 text-xs leading-relaxed text-ink-faint">
          Print to PDF above, then choose that file here. The text is extracted in the browser and checked against the
          document, so the gate reports on the file an employer parses, not only on the model's version. The file never
          leaves the browser.
        </p>
        {pdf.error && <p class="mt-3 text-xs text-caution">Could not read that PDF: {pdf.error}</p>}
        {pdf.findings && !pdf.error && (
          <div class="mt-3">
            <p class="text-xs text-ink-faint">
              {pdf.name}:{' '}
              {pdf.findings.length
                ? `${pdf.findings.filter((f) => f.level === 'fix').length || pdf.findings.length} to look at in the extracted text.`
                : 'extracts clean, everything the document claims came back out.'}
            </p>
            {pdf.findings.length > 0 && (
              <div class="mt-2">
                <FindingLines found={pdf.findings} />
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* read it back (critique)                                                     */
/* -------------------------------------------------------------------------- */

const FINDING_LABEL: Record<Finding['kind'], string> = {
  unsupported: 'not evidenced',
  dash: 'dash',
  missed: 'missed',
  cost: 'reading cost',
};

export function Critique() {
  const doc = docOf();
  if (!doc) return null;

  const { value: critique, note, busy } = critiqueState.value;
  const [actionBusy, run] = useAction();

  let status: string;
  if (!critique) {
    status = note || 'Not read yet.';
  } else if (critique.findings.length) {
    const stops = blocking(critique.findings);
    status = `${critique.findings.length} ${critique.findings.length === 1 ? 'finding' : 'findings'}, ${
      stops.length ? `${stops.length} of which ${stops.length === 1 ? 'stops' : 'stop'} this going out` : 'none blocking'
    }. ${critique.reason ?? ''}`.trim();
  } else {
    status = `Nothing found. ${
      critique.reasoned
        ? 'Read against the advert and your record.'
        : 'This was the mechanical pass only, so it checked the claims and the punctuation and not what the document missed.'
    }`;
  }

  return (
    <section class="panel mb-4 p-5">
      <div class="flex flex-wrap items-baseline justify-between gap-3">
        <div class="min-w-[16rem] flex-1">
          <h2 class="placard">Read it back</h2>
          <p class="mt-1 text-xs leading-relaxed text-ink-faint">
            A second reader with the finished document in front of it rather than writing it. It looks for claims your
            record cannot evidence, evidence the document left out, and sentences that cost a recruiter more than they
            return. It reports; it never edits.
          </p>
        </div>
        <BusyButton
          class={button({ size: 'sm' })}
          busy={busy || actionBusy}
          onClick={() => void run(critiqueDoc)}
        >
          Read it back
        </BusyButton>
      </div>

      <p class="mt-3 text-sm text-ink-faint">{status}</p>
      <div class="mt-4 space-y-2">
        {critique?.findings.map((finding, i) => (
          <div key={i} class={`border-l-2 bg-hull-2 px-4 py-3 ${finding.blocking ? 'border-caution' : 'border-line'}`}>
            <p class="flex flex-wrap items-baseline gap-2">
              <span
                class={`font-mono text-[0.62rem] uppercase tracking-[0.12em] ${
                  finding.blocking ? 'text-caution' : 'text-ink-faint'
                }`}
              >
                {FINDING_LABEL[finding.kind]}
              </span>
              <span class="font-mono text-[0.62rem] text-ink-faint">{finding.where}</span>
            </p>
            <p class="mt-1 text-sm leading-relaxed text-ink">{finding.problem}</p>
            {finding.fix && <p class="mt-1 text-xs leading-relaxed text-ink-faint">{finding.fix}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* suggested changes (review)                                                  */
/* -------------------------------------------------------------------------- */

function ReviewRow({ change }: { change: Change }) {
  const decision = review.value?.decisions[change.id];
  if (!decision) return null;

  return (
    <div
      class={`rounded border border-line bg-hull-2/40 p-3 transition-opacity${decision.keep ? '' : ' opacity-45'}`}
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <p class="text-sm font-600 text-ink">{change.label}</p>
        <label class="flex cursor-pointer select-none items-center gap-2 text-xs text-ink-dim">
          <input
            type="checkbox"
            class="accent-signal"
            checked={decision.keep}
            onChange={(event) => setKeep(change.id, (event.currentTarget as HTMLInputElement).checked)}
          />
          Keep
        </label>
      </div>
      {change.hint && <p class="mt-1 text-[0.68rem] text-ink-faint">{change.hint}</p>}
      {/* The word-level diff, so a one-word swap reads as one. */}
      <WordDiff before={change.before || '(nothing)'} after={change.after} />
      <div class="mt-2 grid gap-3 lg:grid-cols-2">
        <div>
          <span class="placard text-[0.56rem]">Your record says</span>
          <pre class="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-void/60 p-2 font-mono text-[0.68rem] leading-relaxed text-ink-faint">
            {change.before || '(nothing)'}
          </pre>
        </div>
        <div>
          <span class="placard text-[0.56rem]">Tailored to this advert, edit freely</span>
          <textarea
            rows={Math.min(10, Math.max(2, decision.value.split('\n').length + 1))}
            spellcheck={false}
            class="field mt-1.5 !text-xs leading-relaxed"
            value={decision.value}
            onInput={(event) => editChange(change.id, (event.currentTarget as HTMLTextAreaElement).value)}
          />
        </div>
      </div>
    </div>
  );
}

export function Review() {
  const state = review.value;
  if (!state || !state.changes.length) return null;

  const kept = Object.values(state.decisions).filter((d) => d.keep).length;

  return (
    <section class="panel mb-4 p-5">
      <div class="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2 class="placard">Suggested changes</h2>
          <p class="mt-1 text-sm text-ink-dim">
            {kept} of {state.changes.length} kept.
          </p>
        </div>
        <div class="flex gap-2">
          <button type="button" class={button({ size: 'sm' })} onClick={() => keepAll(true)}>
            Keep all
          </button>
          <button type="button" class={button({ size: 'sm' })} onClick={() => keepAll(false)}>
            Discard all
          </button>
        </div>
      </div>
      <p class="mt-2 text-xs leading-relaxed text-ink-faint">
        Each change is your record's wording on the left and the tailored wording on the right, with the words that
        moved coloured above. Keep it, discard it, or edit the tailored text before you keep it. The preview below
        always shows exactly what you have accepted.
      </p>
      <div class="mt-4 space-y-3">
        {state.changes.map((change) => (
          <ReviewRow key={change.id} change={change} />
        ))}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* preview + the actions that act on it                                        */
/* -------------------------------------------------------------------------- */

export function Actions({ frameRef }: { frameRef: { current: HTMLIFrameElement | null } }) {
  const [saveBusy, runSave] = useAction();
  const [deleteBusy, runDelete] = useAction();

  return (
    <div class="mb-3 flex flex-wrap gap-2">
      <button type="button" class={button({ variant: 'primary' })} onClick={() => printDoc(frameRef.current)}>
        Print / Save as PDF
      </button>
      <button type="button" class={button()} onClick={() => void copyDocText().catch(() => undefined)}>
        Copy as plain text
      </button>
      <button type="button" class={button()} onClick={() => downloadDoc()}>
        Download .doc
      </button>
      <BusyButton
        class={button({ variant: dirty.value ? 'primary' : 'secondary' })}
        busy={saveBusy}
        onClick={() => void runSave(saveApplication)}
      >
        {dirty.value ? 'Save application •' : 'Save application'}
      </BusyButton>
      <BusyButton
        class={button({ variant: 'danger' })}
        busy={deleteBusy}
        onClick={() => void runDelete(deleteApplication)}
      >
        Delete
      </BusyButton>
    </div>
  );
}

const copy = (text: string) =>
  navigator.clipboard.writeText(text).then(
    () => toast('Copied.'),
    () => toast('Copy failed. Select the text and copy it by hand.', 'error'),
  );

function CopyRow({ label, text, hint }: { label: string; text: string; hint?: string }) {
  return (
    <li class="flex items-start gap-3 border-t border-line py-3 first:border-t-0">
      <div class="min-w-0 flex-1">
        <p class="placard">
          {label}
          {hint && <span class="text-ink-faint"> · {hint}</span>}
        </p>
        <p class="mt-1 whitespace-pre-wrap break-words text-sm text-ink">{text}</p>
      </div>
      <button type="button" class={button({ class: 'min-h-[40px] shrink-0' })} onClick={() => void copy(text)}>
        Copy
      </button>
    </li>
  );
}

/** Everything a hand submission needs, in the order the form asks for it. Saved applications only. */
export function Apply() {
  const a = app.value;
  const saved = applications.value.some((x) => x.id === a.id);
  const [loadBusy, runLoad] = useAction();
  const [draftBusy, runDraft] = useAction();
  const [appliedBusy, runApplied] = useAction();

  useEffect(() => {
    if (saved) void runLoad(loadApply);
  }, [saved, a.id]);

  if (!saved) return null;
  const data = applyData.value;
  const answers = a.answers ?? [];
  const questions = data?.questions ?? [];
  const draftedFor = (label: string) => answers.find((x) => x.label === label)?.answer;
  const href = data?.url || a.url;

  return (
    <section id="apply" class="panel mb-4 p-5">
      <p class="placard">Apply by hand</p>
      <div class="mt-3 flex flex-wrap gap-2">
        {href && (
          <a href={href} target="_blank" rel="noopener" class={button({ class: 'min-h-[40px]' })}>
            Open advert
          </a>
        )}
        {docOf() && (
          <button type="button" class={button({ class: 'min-h-[40px]' })} onClick={() => downloadDoc()}>
            Download {docKind.value === 'cv' ? 'CV' : 'letter'} (.doc)
          </button>
        )}
        {questions.some((q) => q.kind === 'textarea') && (
          <BusyButton class={button({ class: 'min-h-[40px]' })} busy={draftBusy} onClick={() => void runDraft(draftAnswers)}>
            {answers.length ? 'Redraft answers' : 'Draft answers'}
          </BusyButton>
        )}
        <BusyButton
          class={button({ variant: 'primary', class: 'min-h-[40px]' })}
          busy={appliedBusy}
          disabled={a.status === 'applied'}
          onClick={() => void runApplied(markApplied)}
        >
          {a.status === 'applied' ? 'Applied' : 'Mark applied'}
        </BusyButton>
      </div>

      {loadBusy && <p class="mt-3 text-xs text-ink-faint">Reading the form…</p>}
      {!!questions.length && (
        <>
          <p class="placard mt-5">The form asks</p>
          <ul class="mt-1">
            {questions.map((q) => {
              const hint = q.required ? 'required' : undefined;
              const text = q.kind === 'textarea' ? draftedFor(q.label) : undefined;
              if (text) return <CopyRow key={q.label} label={q.label} text={text} hint={hint} />;
              return (
                <li key={q.label} class="border-t border-line py-3 first:border-t-0">
                  <p class="placard">
                    {q.label}
                    {hint && <span class="text-ink-faint"> · {hint}</span>}
                  </p>
                  <p class="mt-1 text-xs text-ink-faint">
                    {q.kind === 'textarea'
                      ? 'Not drafted yet.'
                      : q.kind === 'file'
                        ? 'Attach the file above.'
                        : q.kind === 'select'
                          ? `You choose: ${(q.options ?? []).join(' / ')}`
                          : 'See the standard answers below.'}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {!!data?.standard.length && (
        <>
          <p class="placard mt-5">Standard answers</p>
          <ul class="mt-1">
            {data.standard.map((s) => (
              <CopyRow key={s.label} label={s.label} text={s.value} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function Preview({ frameRef }: { frameRef: { current: HTMLIFrameElement | null } }) {
  const doc = docOf();
  const localRef = useRef<HTMLIFrameElement>(null);

  // The srcdoc is reset only when the document itself changes — not on every
  // keystroke in a metadata field, which would blank a two-thirds-of-the-screen
  // iframe each time. `doc` is the cv/letter object, stable across meta edits.
  useEffect(() => {
    const frame = localRef.current;
    frameRef.current = frame;
    if (!frame) return;
    if (doc) frame.srcdoc = renderHtml(doc);
    else frame.removeAttribute('srcdoc');
  }, [doc]);

  return (
    <div class="panel p-1" hidden={!doc}>
      <iframe ref={localRef} title="Document preview" class="h-[70vh] w-full border-0 bg-white" />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* the raw JSON escape hatch                                                   */
/* -------------------------------------------------------------------------- */

export function RawJson() {
  const doc = docOf();
  const [value, setValue] = useState('');

  // Reflect the document whenever it changes underneath, the way the vanilla
  // screen rewrote the textarea on every render.
  useEffect(() => {
    setValue(doc ? JSON.stringify(doc, null, 2) : '');
  }, [doc]);

  const [busy, run] = useAction();

  return (
    <details class="panel mt-4 p-4">
      <summary class="placard cursor-pointer select-none">Edit the document directly (JSON)</summary>
      <p class="mt-3 text-xs leading-relaxed text-ink-faint">
        Every word is editable here. Changing anything and pressing Apply re-renders the preview immediately; nothing is
        sent anywhere.
      </p>
      <textarea
        rows={18}
        spellcheck={false}
        class="field mt-3 !text-xs leading-relaxed"
        value={value}
        onInput={(event) => setValue((event.currentTarget as HTMLTextAreaElement).value)}
      />
      <BusyButton class={button({ class: 'mt-3' })} busy={busy} onClick={() => void run(() => applyJson(value))}>
        Apply changes
      </BusyButton>
    </details>
  );
}
