/**
 * Writing with the model: a topic, or notes and links, while the body is empty,
 * and follow-up changes once there is one. Nothing here saves a draft or
 * publishes: the result sits in the form until the owner does.
 */

import { diffLines } from 'diff';
import { useState } from 'preact/hooks';
import type { PostKind, PostPlan, Revisable } from '@lib/blog/types';
import { toast } from '@core/scripts/shell';
import { Field } from '@core/ui/Field.tsx';
import { button } from '@core/ui/button';
import { BusyButton, useAction } from '../document/shared';
import * as store from './store';
import { edit, form, thread } from './store';

type Failed = { url: string; error: string }[];

const typed = (event: Event): string => (event.currentTarget as HTMLInputElement).value;
const choice = (on: boolean) => button({ size: 'sm', variant: on ? 'primary' : 'secondary' });

/** Said while a call runs: a whole post takes long enough to look stuck. */
const Waiting = ({ on }: { on: boolean }) =>
  on ? (
    <p class="text-sm text-ink-dim" role="status">
      Writing. This can take a minute or two.
    </p>
  ) : null;

const PLAN_FIELDS = [
  ['title', 'Title'],
  ['slug', 'Slug'],
  ['description', 'Description'],
  ['category', 'Category'],
] as const;

function Start({ onFailed }: { onFailed: (failed: Failed) => void }) {
  const [mode, setMode] = useState<'topic' | 'material'>('topic');
  const [kind, setKind] = useState<PostKind>('article');
  const [topic, setTopic] = useState('');
  const [material, setMaterial] = useState('');
  const [links, setLinks] = useState('');
  const [plan, setPlan] = useState<PostPlan | null>(null);
  const [busy, run] = useAction();

  const outline = () =>
    run(async () => {
      if (!topic.trim()) return toast('Give a topic first.', 'error');
      setPlan(await store.makePlan(topic, kind));
    });
  const write = () =>
    run(async () => {
      onFailed([]);
      const request = mode === 'topic' ? { kind, topic, plan: plan! } : { kind, topic, material, links };
      onFailed(await store.writeDraft(request));
      toast('Draft written. Read it, then save or publish.');
    });
  const tab = (id: typeof mode, label: string) => (
    <button type="button" aria-pressed={mode === id} class={choice(mode === id)} onClick={() => setMode(id)}>
      {label}
    </button>
  );

  return (
    <div class="space-y-4">
      <p class="text-sm text-ink-dim">Or just write below. A draft from the model is not saved until you save it.</p>
      <div class="flex flex-wrap gap-2">
        {tab('topic', 'From a topic')}
        {tab('material', 'From notes and links')}
      </div>
      <div class="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field label="Shape">
          <select class="field mt-1.5" value={kind} onChange={(e) => setKind(typed(e) as PostKind)}>
            <option value="article">Article</option>
            <option value="tutorial">Tutorial</option>
          </select>
        </Field>
        <Field label={mode === 'topic' ? 'Topic' : 'Topic (optional)'}>
          <input class="field mt-1.5" value={topic} onInput={(e) => setTopic(typed(e))} />
        </Field>
      </div>

      {mode === 'material' && (
        <>
          <Field label="Outline, notes or code">
            <textarea class="field mt-1.5 font-mono" rows={8} value={material} onInput={(e) => setMaterial(typed(e))} />
          </Field>
          <Field label="Links to read" hint="One https address per line, five at most.">
            <textarea class="field mt-1.5" rows={2} value={links} onInput={(e) => setLinks(typed(e))} />
          </Field>
        </>
      )}

      {mode === 'topic' && plan && (
        <div class="grid gap-4 sm:grid-cols-2">
          {PLAN_FIELDS.map(([name, label]) => (
            <Field key={name} label={label}>
              <input class="field mt-1.5" value={plan[name]} onInput={(e) => setPlan({ ...plan, [name]: typed(e) })} />
            </Field>
          ))}
          <Field label="Tags" hint="Separated by commas." class="sm:col-span-2">
            <input class="field mt-1.5" value={plan.tags.join(',')} onInput={(e) => setPlan({ ...plan, tags: typed(e).split(',') })} />
          </Field>
          <Field label="Outline" class="sm:col-span-2">
            <textarea class="field mt-1.5" rows={8} value={plan.outline} onInput={(e) => setPlan({ ...plan, outline: typed(e) })} />
          </Field>
        </div>
      )}

      <div class="flex flex-wrap gap-2">
        {mode === 'topic' && (
          <BusyButton class={button()} busy={busy} onClick={outline}>
            {plan ? 'Plan again' : 'Make a plan'}
          </BusyButton>
        )}
        {(mode === 'material' || plan) && (
          <BusyButton class={button({ variant: 'primary' })} busy={busy} onClick={write}>
            Write the draft
          </BusyButton>
        )}
      </div>
      <Waiting on={busy} />
    </div>
  );
}

/** Changed lines, with two of what surrounds them. */
function Diff({ before, after }: { before: string; after: string }) {
  const parts = diffLines(`${before}\n`, `${after}\n`);
  return (
    <pre class="max-h-96 overflow-auto whitespace-pre-wrap break-words border border-line p-3 font-mono text-xs leading-relaxed text-ink-dim">
      {parts.map((part, index) => {
        if (part.added) {
          return (
            <ins key={index} class="block bg-signal/15 text-signal no-underline">
              {part.value}
            </ins>
          );
        }
        if (part.removed) {
          return (
            <del key={index} class="block bg-caution/10 text-caution">
              {part.value}
            </del>
          );
        }
        const lines = part.value.replace(/\n$/, '').split('\n');
        const kept = lines.length > 5 ? [...lines.slice(0, 2), '[unchanged]', ...lines.slice(-2)] : lines;
        return (
          <span key={index} class="block">
            {kept.join('\n')}
          </span>
        );
      })}
    </pre>
  );
}

const META = [
  ['title', 'Title'],
  ['description', 'Description'],
  ['category', 'Category'],
  ['tags', 'Tags'],
  ['seoTitle', 'SEO title'],
] as const;

const shown = (value: string | string[] | undefined): string => [value ?? ''].flat().join(', ');

function FollowUp() {
  const [instruction, setInstruction] = useState('');
  const [proposal, setProposal] = useState<{ draft: Revisable; reply: string } | null>(null);
  const [busy, run] = useAction();

  const ask = () =>
    run(async () => {
      if (!instruction.trim()) return toast('Say what to change.', 'error');
      setProposal(await store.revise(instruction));
      setInstruction('');
    });
  const accept = () => {
    const { tags, ...rest } = proposal!.draft;
    edit({ ...rest, tags: tags.join(', ') });
    setProposal(null);
    toast('Applied. Not saved yet.');
  };
  // Against the form as it is now, so typing done while waiting shows as something accepting would undo.
  const current = store.revisable(form.value);

  return (
    <div class="space-y-4">
      {thread.value.length > 0 && (
        <ul class="max-h-48 space-y-1 overflow-y-auto text-sm" aria-label="Earlier changes">
          {thread.value.map((entry, index) => (
            <li key={index} class={`wrap-anywhere ${entry.role === 'owner' ? 'text-ink' : 'text-ink-dim'}`}>
              <span class="font-600">{entry.role === 'owner' ? 'You: ' : 'Model: '}</span>
              {entry.text}
            </li>
          ))}
        </ul>
      )}
      <Field label="Ask for changes" hint="You see what would change before any of it is applied.">
        <textarea class="field mt-1.5" rows={2} value={instruction} onInput={(e) => setInstruction(typed(e))} />
      </Field>
      <BusyButton class={button()} busy={busy} onClick={ask}>
        Revise
      </BusyButton>
      <Waiting on={busy} />

      {proposal && (
        <div class="space-y-3">
          <p class="text-sm text-ink" role="status">
            {proposal.reply}
          </p>
          {META.filter(([name]) => shown(current[name]) !== shown(proposal.draft[name])).map(([name, label]) => (
            <p key={name} class="text-sm text-ink-dim wrap-anywhere">
              <span class="font-600">{label}: </span>
              <del>{shown(current[name])}</del> <ins class="text-signal no-underline">{shown(proposal.draft[name])}</ins>
            </p>
          ))}
          <Diff before={current.markdown} after={proposal.draft.markdown} />
          <div class="flex flex-wrap gap-2">
            <button type="button" class={button({ variant: 'primary', size: 'sm' })} onClick={accept}>
              Accept
            </button>
            <button type="button" class={button({ size: 'sm' })} onClick={() => setProposal(null)}>
              Discard
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function AiPanel() {
  const [failed, setFailed] = useState<Failed>([]);
  return (
    <section class="panel p-4 sm:p-6">
      <h2 class="placard mb-4">Write with a model</h2>
      {failed.length > 0 && (
        <ul class="mb-4 space-y-1 text-sm text-caution wrap-anywhere" role="alert">
          {failed.map((link) => (
            <li key={link.url}>
              Not read: {link.url}. {link.error}
            </li>
          ))}
        </ul>
      )}
      {form.value.markdown.trim() ? <FollowUp /> : <Start onFailed={setFailed} />}
    </section>
  );
}
