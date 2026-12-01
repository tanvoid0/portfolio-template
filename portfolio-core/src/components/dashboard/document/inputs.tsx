/**
 * The input side of the document screen: the application's metadata, the job
 * advert, and the controls that build a document from them.
 *
 * All of it reads and writes the one `app` signal. Editing a field never
 * rebuilds the preview — only generating, trimming or hand-editing the JSON
 * does — so typing in the advert box re-scores without blanking the iframe.
 */

import { useState } from 'preact/hooks';
import { APPLICATION_STATUSES } from '@lib/documents';
import { REGIONS, DEFAULT_REGION_ID } from '@lib/score';
import { api, toast } from '@core/scripts/shell';
import { app, brief, docKind, docOf, generate, patch, VARIANTS } from './store';
import { BusyButton, useAction } from './shared';
import { Field } from '@core/ui/Field.tsx';
import { button } from '@core/ui/button';

type MetaKey = 'company' | 'role' | 'reference' | 'status' | 'appliedAt' | 'followUpAt' | 'source' | 'notes';

function field(key: MetaKey): string {
  return (app.value[key] as string | undefined) ?? '';
}

/* -------------------------------------------------------------------------- */
/* metadata                                                                    */
/* -------------------------------------------------------------------------- */

export function Metadata() {
  const isCv = docKind.value === 'cv';
  const variantKeys = Object.keys(VARIANTS);

  return (
    <>
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
        <Field label="Company">
          <input
            class="field mt-1.5"
            placeholder="e.g. Acme Corp"
            value={field('company')}
            onInput={(e) => patch({ company: (e.currentTarget as HTMLInputElement).value })}
          />
        </Field>
        <Field label="Job title">
          <input
            class="field mt-1.5"
            placeholder="Exactly as written in the advert"
            value={field('role')}
            onInput={(e) => patch({ role: (e.currentTarget as HTMLInputElement).value })}
          />
        </Field>
        <Field label="Reference">
          <input
            class="field mt-1.5"
            placeholder="Vacancy reference (optional)"
            value={field('reference')}
            onInput={(e) => patch({ reference: (e.currentTarget as HTMLInputElement).value })}
          />
        </Field>
      </div>

      {isCv && variantKeys.length > 1 && (
        <Field label="Leads with" class="mt-4">
          <select
            class="field mt-1.5"
            value={app.value.variant ?? ''}
            onChange={(e) => patch({ variant: (e.currentTarget as HTMLSelectElement).value || undefined })}
          >
            <option value="">Read from the advert</option>
            {variantKeys.map((key) => (
              <option key={key} value={key}>
                {VARIANTS[key]}
              </option>
            ))}
          </select>
        </Field>
      )}

      {isCv && (
        <Field label="Hiring market" class="mt-4">
          <select
            class="field mt-1.5"
            value={app.value.region ?? DEFAULT_REGION_ID}
            onChange={(e) => patch({ region: (e.currentTarget as HTMLSelectElement).value })}
          >
            {REGIONS.map((region) => (
              <option key={region.id} value={region.id}>
                {region.label}
              </option>
            ))}
          </select>
        </Field>
      )}

      <div class="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
        <Field label="Status">
          <select
            class="field mt-1.5"
            value={field('status') || 'draft'}
            onChange={(e) => patch({ status: (e.currentTarget as HTMLSelectElement).value as typeof APPLICATION_STATUSES[number] })}
          >
            {APPLICATION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Applied on">
          <input
            type="date"
            class="field mt-1.5"
            value={field('appliedAt')}
            onInput={(e) => patch({ appliedAt: (e.currentTarget as HTMLInputElement).value })}
          />
        </Field>
        <Field label="Follow up on">
          <input
            type="date"
            class="field mt-1.5"
            value={field('followUpAt')}
            onInput={(e) => patch({ followUpAt: (e.currentTarget as HTMLInputElement).value })}
          />
        </Field>
        <Field label="Source">
          <input
            class="field mt-1.5"
            placeholder="Board, recruiter, referral"
            value={field('source')}
            onInput={(e) => patch({ source: (e.currentTarget as HTMLInputElement).value })}
          />
        </Field>
      </div>

      <label class="placard mt-4 block">Notes</label>
      <textarea
        rows={2}
        class="field mt-1.5 !text-xs"
        placeholder="Who you spoke to, what was promised, what to ask next."
        value={field('notes')}
        onInput={(e) => patch({ notes: (e.currentTarget as HTMLTextAreaElement).value })}
      />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* the advert                                                                  */
/* -------------------------------------------------------------------------- */

export function Advert() {
  const [busy, run] = useAction();
  const [previous, setPrevious] = useState<string | null>(null);

  const tidy = () =>
    run(async () => {
      const before = app.value.jobAd;
      if (!before.trim()) return;
      const payload = await api('/api/admin/format', {
        method: 'POST',
        body: JSON.stringify({ text: before, mode: 'markdown', what: 'job advert' }),
      });
      patch({ jobAd: payload.text as string });
      setPrevious(before);
      toast('Laid out again in the same words. Save to keep it.');
    });

  return (
    <>
      <div class="mt-4 flex flex-wrap items-center justify-between gap-2">
        <label class="placard">Job advert</label>
        <div class="flex gap-1">
          <BusyButton class={button({ size: 'sm' })} busy={busy} onClick={tidy}>
            Tidy
          </BusyButton>
          {previous !== null && (
            <button
              type="button"
              class={button({ size: 'sm' })}
              onClick={() => {
                patch({ jobAd: previous });
                setPrevious(null);
              }}
            >
              Undo
            </button>
          )}
        </div>
      </div>
      <textarea
        rows={10}
        spellcheck={false}
        class="field mt-1.5 !text-xs leading-relaxed"
        placeholder="Paste the full advert here: responsibilities, requirements, everything."
        value={app.value.jobAd}
        onInput={(e) => patch({ jobAd: (e.currentTarget as HTMLTextAreaElement).value })}
      />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* what goes on this CV (selection)                                            */
/* -------------------------------------------------------------------------- */

function SelectionGroup({
  group,
  entries,
}: {
  group: 'experience' | 'projects';
  entries: { label: string }[];
}) {
  if (!entries.length) return null;
  const chosen = app.value.selection?.[group];
  const all = entries.map((_, i) => i);

  const toggle = (index: number, checked: boolean) => {
    const current = app.value.selection ?? {};
    const now = new Set(current[group]?.length ? current[group]! : all);
    if (checked) now.add(index);
    else now.delete(index);
    patch({
      selection: {
        ...current,
        // Everything ticked is stored as "no selection".
        [group]: now.size === all.length ? undefined : [...now].sort((a, b) => a - b),
      },
    });
  };

  return (
    <>
      <p class="placard mt-3 first:mt-0 text-[0.54rem]">{group === 'experience' ? 'Roles' : 'Projects'}</p>
      {entries.map((entry, index) => {
        const checked = !chosen?.length || chosen.includes(index);
        return (
          <label key={index} class="flex items-start gap-2.5 text-xs leading-snug text-ink-dim">
            <input
              type="checkbox"
              class="accent-amber"
              checked={checked}
              onChange={(e) => toggle(index, (e.currentTarget as HTMLInputElement).checked)}
            />
            <span>{entry.label}</span>
          </label>
        );
      })}
    </>
  );
}

function Selection() {
  if (docKind.value !== 'cv') return null;
  const doc = app.value.cv;
  if (!doc) return null;

  return (
    <div class="mt-4 border-t border-line pt-4">
      <p class="placard">What goes on this CV</p>
      <p class="mt-1 text-xs leading-relaxed text-ink-faint">
        Everything, unless you say otherwise. Untick what this advert does not need and build again — the model only
        ever sees what is left.
      </p>
      <div class="mt-3 space-y-1.5">
        <SelectionGroup
          group="experience"
          entries={doc.experience.map((job) => ({ label: [job.role, job.company].filter(Boolean).join(' — ') }))}
        />
        <SelectionGroup group="projects" entries={(doc.projects ?? []).map((project) => ({ label: project.name }))} />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* generate                                                                    */
/* -------------------------------------------------------------------------- */

import { docStatus, generating, preparing, prepareApplication } from './store';

export function Generate() {
  const isCv = docKind.value === 'cv';
  const [typed, setTyped] = useState('');
  const [, run] = useAction();
  const hasDoc = Boolean(docOf('cv'));

  return (
    <>
      <label class="placard mt-4 block">Extra instructions</label>
      <textarea
        rows={2}
        class="field mt-1.5 !text-xs"
        placeholder="e.g. emphasise team leadership; keep it to one page"
        value={typed}
        onInput={(e) => setTyped((e.currentTarget as HTMLTextAreaElement).value)}
      />

      {isCv && <Selection />}

      <BusyButton
        class={button({ variant: 'primary', class: 'mt-6 w-full' })}
        busy={preparing.value}
        disabled={preparing.value || generating.value}
        onClick={() => void run(() => prepareApplication(typed))}
      >
        Prepare application
      </BusyButton>
      <p class="mt-1.5 text-xs leading-relaxed text-ink-faint">
        Tailors the CV and cover letter, saves both and reads each back.
      </p>
      <BusyButton
        class={button({ class: 'mt-4 w-full' })}
        busy={generating.value || preparing.value}
        onClick={() => void run(() => generate(true, typed))}
      >
        {isCv ? 'Tailor CV to this advert' : 'Write cover letter'}
      </BusyButton>
      <BusyButton class={button({ class: 'mt-2 w-full' })} busy={generating.value || preparing.value} onClick={() => void run(() => generate(false, typed))}>
        Build untailored version
      </BusyButton>
      {isCv && (
        <button type="button" class={button({ class: 'mt-2 w-full' })} disabled={!hasDoc} onClick={() => void run(brief)}>
          Cut to one page
        </button>
      )}

      <p class="mt-3 text-sm text-ink-faint">{docStatus.value}</p>

      <p class="mt-3 text-xs leading-relaxed text-ink-faint">
        "Untailored" uses your record as-is and asks no model anything. Tailoring needs a model service: either{' '}
        <span class="readout text-ink-dim">GEMINI_API_KEY</span> and <span class="readout text-ink-dim">GEMINI_MODEL</span>,
        or <span class="readout text-ink-dim">LLM_BASE_URL</span> and <span class="readout text-ink-dim">LLM_MODEL</span>{' '}
        pointed at a local one. Overview says which is configured.
      </p>
      {isCv && (
        <p class="mt-2 text-xs leading-relaxed text-ink-faint">
          "Cut to one page" trims whatever is on screen to the essentials a screener reads first: your three most recent
          roles at three bullets each, the skills, education and certifications. It asks no model anything, and building
          again brings the full version back.
        </p>
      )}
    </>
  );
}
