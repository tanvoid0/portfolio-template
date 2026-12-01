/**
 * Every pipeline decision, written down in a form a model can be trained on.
 *
 * The job rows, the audit log and the chat history already
 * record what happened, but they are shaped for the dashboard: an input that
 * points at a record which is edited all day, an output flattened for display.
 * Neither replays. This does.
 *
 * The first layer of protection lives in the type below: an event has **no field that can
 * hold a raw sensitive value**. Identity arrives already masked, the private
 * record arrives only as `predicates`, whose types are closed enumerations. A
 * code path that forgets to call the masker cannot produce a valid event, which
 * is a stronger guarantee than remembering to call it.
 *
 * Three properties make the store a controlled environment rather than a log:
 *
 *  - **Inputs are snapshotted, not referenced.** A referenced record mutates; a
 *    snapshot replays. Running a candidate model over every stored input and
 *    diffing against the stored outputs *is* the eval.
 *  - **Prompt and schema versions ride along.** The constraint set and the
 *    verdict shape will drift, and an event is only trainable with the schema
 *    it was made under, so the export filters on it.
 *  - **`actor` separates teacher, student and human.** A local model's own
 *    decisions are recorded too, and never trained on unless something else
 *    confirmed them. A model must not feed on itself.
 *
 * @see ./masking.ts
 */

import { getStore } from './store';
import type { Predicates } from './masking';

/** Which sub-task produced this. One training project per value. */
export type DecisionTask = 'extraction' | 'screening' | 'scoring' | 'fieldmapping';

export type ActorKind =
  /** A frontier model. The teacher: its verdicts are the labels. */
  | 'model'
  /** A trained local model's own answer. Recorded, never trained on unmodified. */
  | 'local'
  /** The owner corrected or confirmed it. Outranks a teacher row, and is held
      out for eval rather than trained on, so the eval set stays honest. */
  | 'human'
  /** The keyword fallback. Free, and far weaker than either model — kept apart
      so it can never be mistaken for a label. */
  | 'heuristic';

export interface DecisionEvent {
  id: string;
  task: DecisionTask;
  /** The schema and prompt this was made under. An export filters on it. */
  version: string;
  input: {
    /** Advert text, already through `maskText`. */
    advert: string;
    company?: string;
    role?: string;
    /** Placeholders and public fields only — `maskedContact`. */
    contact: Record<string, string>;
    /** What the record settled, as closed enumerations. Never the values. */
    predicates: Predicates;
  };
  /** Whatever the task returns, already through `maskDeep`. */
  output: unknown;
  actor: { kind: ActorKind; id: string };
  jobId?: string;
  /** Filled in later by the registrar when an application moves. Not used for
      supervised training; it is the label a preference pass would need, and
      recording it now costs nothing. */
  outcome?: string | null;
  createdAt: string;
}

/**
 * How many events are kept.
 *
 * The store's `push` is a capped list, so this is a ring rather than a quota
 * that starts refusing writes. 5,000 is the upper end of what a
 * task needs (500 to 5,000 clean examples), across all four tasks — a real
 * distillation sweep past that should be exported between
 * rounds rather than held here, which is what the export route is for.
 */
export const MAX_EVENTS = 5_000;

/* Not in `KEYS` beside the others: those are keys the app serves pages from,
   and this one is written by a capture that must never be able to disturb them.
   Same store, its own namespace. */
export const DECISION_EVENTS_KEY = 'training:events';

const rid = (): string =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * Append one event.
 *
 * Never throws. A capture is a side effect of a decision the caller has already
 * made and returned to a person: a full disk or an unreachable database must
 * not turn a delivered verdict into a 500. The cost of losing one row is one
 * training example.
 */
export async function recordDecision(
  event: Omit<DecisionEvent, 'id' | 'createdAt'>,
): Promise<void> {
  try {
    await getStore().push<DecisionEvent>(
      DECISION_EVENTS_KEY,
      { ...event, id: rid(), createdAt: new Date().toISOString() },
      MAX_EVENTS,
    );
  } catch {
    /* see above */
  }
}

export async function readDecisions(max = MAX_EVENTS): Promise<DecisionEvent[]> {
  try {
    return await getStore().list<DecisionEvent>(DECISION_EVENTS_KEY, max);
  } catch {
    return [];
  }
}

/* -------------------------------------------------------------------------- */
/* export                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The student's system prompt, per task.
 *
 * Deliberately not the frontier prompt this repo sends. The teacher is given
 * the record and asked to reason; the student is given a masked advert and
 * pre-computed predicates and asked to answer. That is standard distillation —
 * teacher and student share the *label*, not the input format — and it is what
 * lets the owner's figures stay out of the dataset entirely. Comparing two
 * salary numbers happens in `salaryPredicate`, in code, where it belongs.
 */
export const TASK_SYSTEM: Record<DecisionTask, string> = {
  extraction:
    'Read a job advert and return its fields as JSON. Copy what the advert states. Never infer a value it does not give.',
  screening:
    'Decide whether this job can be TAKEN, which is not whether it could be done. Answer each of authorisation, location, open and salary with yes, no or unknown, and one sentence of why. PREDICATES holds what the applicant record already settles; use it rather than guessing. "unknown" is a real answer and the right one when the advert is silent.',
  scoring:
    'Rate how much of what this advert asks for the record can evidence. Return a score from 0 to 100, a level of green, amber or red, and one line per requirement with the evidence behind it. Nothing in the record supporting a requirement is red, not amber.',
  fieldmapping:
    'Map an application form field to the record path that answers it, or to "gate" when the answer is the applicant\'s own to give. Return the path only, never a value.',
};

/** One example in the chat JSONL shape fine-tuning tools ingest. */
export interface ChatExample {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}

/**
 * One event as a training example.
 *
 * The user message is JSON so a dataset builder can validate it
 * against the project's input schema — that stage parses `messages[0].content`
 * and drops anything that does not match, so a shape change here shows up as an
 * empty dataset rather than a bad model.
 */
export function toChatExample(event: DecisionEvent): ChatExample {
  return {
    messages: [
      { role: 'system', content: TASK_SYSTEM[event.task] },
      {
        role: 'user',
        content: JSON.stringify({
          advert: event.input.advert,
          ...(event.input.company ? { company: event.input.company } : {}),
          ...(event.input.role ? { role: event.input.role } : {}),
          contact: event.input.contact,
          predicates: event.input.predicates,
        }),
      },
      { role: 'assistant', content: JSON.stringify(event.output) },
    ],
  };
}

export interface ExportQuery {
  task?: DecisionTask;
  version?: string;
  /** `train` excludes human rows, `eval` is only human rows. @see split. */
  split?: 'train' | 'eval' | 'all';
}

/**
 * Which events go to training and which are held back.
 *
 * Human-corrected rows are the only ones known to be right, which is exactly
 * why they are the eval set and never the training set. Train on them and the
 * only honest measurement left is gone. Local-model rows are excluded from both
 * until something confirms them: a model trained on its own output drifts.
 */
export function split(event: DecisionEvent): 'train' | 'eval' | 'neither' {
  if (event.actor.kind === 'human') return 'eval';
  if (event.actor.kind === 'model') return 'train';
  return 'neither';
}

export function selectForExport(events: DecisionEvent[], query: ExportQuery): DecisionEvent[] {
  const want = query.split ?? 'train';
  return events.filter((event) => {
    if (query.task && event.task !== query.task) return false;
    if (query.version && event.version !== query.version) return false;
    const side = split(event);
    if (side === 'neither') return false;
    return want === 'all' || side === want;
  });
}

/** JSONL: one compact JSON object per line. */
export function toJsonl(events: DecisionEvent[]): string {
  return events.map((event) => JSON.stringify(toChatExample(event))).join('\n') + (events.length ? '\n' : '');
}
