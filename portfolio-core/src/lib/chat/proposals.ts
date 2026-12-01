import { coerceJob, type JobDetail } from '../jobs';
import { asText, coerceValue, diffLines, getPath, setPath } from './values';
import type { DeleteResource, DiffLine, EditResource } from './values';

/* -------------------------------------------------------------------------- */
/* proposals                                                                   */
/* -------------------------------------------------------------------------- */

export interface Edit {
  path: string;
  /** Always a string on the wire; `coerceValue` decides what it means. */
  value: string;
}

export interface Change {
  path: string;
  before: string;
  after: string;
  diff: DiffLine[];
}

export interface EditProposal {
  kind: 'edit';
  resource: EditResource;
  reason: string;
  changes: Change[];
  /** The complete document the approval would save. Never saved from here. */
  next: unknown;
}

export interface DeleteProposal {
  kind: 'delete';
  resource: DeleteResource;
  id: string;
  reason: string;
  /** Whatever the collection knows about the record, so the diff shows what goes. */
  preview: string;
}

/** One thing to do to the page in the relay's work tab. */
export interface BrowserStep {
  action: 'click' | 'type' | 'select' | 'press';
  /** A CSS selector, or a `@r4821-7` ref from the last read. */
  selector: string;
  /** What to type, which option to choose, or which key to press. */
  text: string;
}

/**
 * The steps a proposal may contain — every one of them irreversible, which is
 * why they need a human and why the observing verbs are not on this list.
 */
export const STEP_ACTIONS = ['click', 'type', 'select', 'press'] as const;

export interface BrowserProposal {
  kind: 'browser';
  reason: string;
  /** Where the steps will land, so the card names a page and not just selectors. */
  url: string;
  steps: BrowserStep[];
}

/**
 * One advert to add to the Jobs inbox.
 *
 * The whole row travels, not a patch, because that is what `PUT /api/admin/jobs`
 * takes and because there is nothing to diff against: the record does not exist
 * yet. `preview` is what the approval card shows, so a human decides on the
 * advert rather than on a JSON blob.
 */
export interface JobProposal {
  kind: 'job';
  reason: string;
  job: JobDetail;
  preview: string;
}

/** One thing the owner can pick in an `ask` card. */
export interface AskOption {
  /** What the button says, and what is sent back as the answer, verbatim. */
  label: string;
  /** One line under it, for when the label alone does not settle the choice. */
  detail: string;
}

/**
 * A question put back to the owner, with the answers already written out.
 *
 * The other proposals ask permission for something the model wants to DO. This
 * one asks for something only the owner knows, and it exists because the model
 * used to guess: which of three adverts, CV or letter, publish now or later.
 * A guess costs a wasted run and a wrong document; a card costs one click.
 *
 * It is a proposal rather than an event of its own because the route already
 * ends a turn on a proposal and both clients already render one. Nothing is
 * performed on approval: picking an option appends the answer as the next
 * question, so the model sees a normal reply.
 */
export interface AskProposal {
  kind: 'ask';
  question: string;
  /** Why it is being asked, when the question alone does not carry it. */
  reason: string;
  options: AskOption[];
  /** Whether more than one may be chosen. */
  multi: boolean;
  /** Whether a box for an answer that is not on the list rides underneath. */
  other: boolean;
}

export type Proposal = EditProposal | DeleteProposal | BrowserProposal | JobProposal | AskProposal;

/**
 * Cleans a question the model wants to put back to the owner.
 *
 * Refuses a single option outright. One button is not a choice, it is a
 * confirmation the model should have written as a sentence, and a card around
 * it stops the turn for nothing.
 */
export function coerceAsk(args: Record<string, any>): AskProposal {
  const question = String(args?.question ?? '').trim().slice(0, 400);
  if (!question) throw new Error('ask_user needs a question.');

  const options: AskOption[] = [];
  for (const raw of (Array.isArray(args?.options) ? args.options : []).slice(0, 6)) {
    const label = String(raw?.label ?? raw ?? '').trim().slice(0, 90);
    if (!label || options.some((option) => option.label === label)) continue;
    options.push({ label, detail: String(raw?.detail ?? '').trim().slice(0, 180) });
  }

  if (options.length < 2) {
    throw new Error('ask_user needs at least two different options. Ask it in a sentence if there is only one.');
  }

  return {
    kind: 'ask',
    question,
    reason: String(args?.reason ?? '').trim().slice(0, 300),
    options,
    multi: Boolean(args?.multi),
    /* Present unless the model has a reason to close the list: most questions
       have an answer nobody wrote a button for. */
    other: args?.other !== false,
  };
}

/**
 * Cleans a list of proposed browser steps, or explains why it cannot.
 *
 * Rejects rather than repairs. A step with no selector is a step aimed at
 * "whatever is first on the page", and quietly dropping it from an approved
 * sequence would run the remaining steps against a page that never reached the
 * state they assumed.
 *
 * This is shape validation only. Whether the host may be clicked at all, and
 * whether a field may be typed into, are decided in the browser — the server is
 * not the right place for either, because the server cannot see the page and
 * its key can leak. @see `commands.js` in the extension.
 */
export function coerceSteps(input: unknown): BrowserStep[] | { error: string } {
  if (!Array.isArray(input) || !input.length) return { error: 'steps must be a non-empty list.' };
  if (input.length > 12) return { error: 'That is more than 12 steps. Propose a shorter sequence.' };

  const steps: BrowserStep[] = [];
  for (const raw of input as any[]) {
    const action = String(raw?.action ?? '').trim().toLowerCase();
    if (!(STEP_ACTIONS as readonly string[]).includes(action)) {
      return { error: `"${action}" is not a step. Use ${STEP_ACTIONS.join(', ')}.` };
    }

    const selector = String(raw?.selector ?? '').trim();
    if (!selector) return { error: `A ${action} step needs a selector or a ref.` };
    if (selector.length > 500) return { error: 'That selector is too long.' };

    /* `press` defaults rather than refusing: a step that says "press" and names
       no key means Enter every time, and rejecting it costs a whole round trip
       to be told something everyone already knew. */
    const needsText = action === 'type' || action === 'select';
    const text = needsText || action === 'press' ? String(raw?.text ?? '') : '';

    if (action === 'type' && !text) return { error: 'A type step needs the text to enter.' };
    if (action === 'select' && !text) return { error: 'A select step needs the option to choose.' };
    if (text.length > 4_000) return { error: 'That text is too long.' };

    if (action === 'press' && !['Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp'].includes(text || 'Enter')) {
      return { error: 'A press step supports Enter, Tab, Escape, ArrowDown and ArrowUp.' };
    }

    steps.push({
      action: action as BrowserStep['action'],
      selector,
      text: action === 'press' ? text || 'Enter' : text,
    });
  }
  return steps;
}

/**
 * Every edit in one model turn, applied to one clone, so a proposal touching
 * three fields is approved or declined as the single decision it actually is.
 *
 * An edit that changes nothing is dropped rather than shown: a change list with
 * a no-op in it trains the reviewer to skim.
 */
export function buildEdit(
  resource: EditResource,
  current: unknown,
  edits: Edit[],
  reason: string,
): EditProposal {
  let next = current;
  const changes: Change[] = [];

  for (const edit of edits) {
    /* `contact.fullName` is derived from the two stored halves and stripped
       before any write, so an edit aimed at it would apply to the proposal,
       show a convincing diff, be approved, and then vanish — with the model
       reporting it as saved. Refused where the proposal is built, so the model
       is told which field to aim at instead. */
    if (resource === 'private' && /(^|\.)fullName$/.test(edit.path)) {
      throw new Error(
        'contact.fullName is derived from contact.firstName and contact.lastName. Propose an edit to one of those.',
      );
    }

    const before = getPath(next, edit.path);
    const value = coerceValue(before, edit.value);
    next = setPath(next, edit.path, value);

    const beforeText = asText(before);
    const afterText = asText(value);
    if (beforeText !== afterText) {
      changes.push({ path: edit.path, before: beforeText, after: afterText, diff: diffLines(beforeText, afterText) });
    }
  }

  return { kind: 'edit', resource, reason, changes, next };
}

/**
 * An advert the model has read somewhere, as a row the owner can accept.
 *
 * `coerceJob` is the same door every other import comes through — a capture
 * from the extension, an agent with a job-board tool, a person with curl — so
 * an advert the assistant proposes is shaped, capped and de-duplicated by id
 * exactly like one that arrived any other way. Nothing here is trusted: the
 * fields were written by a model reading somebody else's page.
 *
 * A row with neither a title nor a description is refused rather than stored
 * blank, and the refusal goes back to the model as a tool error, which is the
 * correction it can act on.
 */
export function buildJobProposal(raw: unknown, reason: string): JobProposal {
  const job = coerceJob(raw);
  if (!job) throw new Error('An advert needs at least a title or a description before it can be stored.');

  const pay = job.salaryMin || job.salaryMax ? `${job.currency} ${job.salaryMin ?? '?'}–${job.salaryMax ?? '?'}` : '';
  const head = (
    [
      ['title', job.title],
      ['company', job.company],
      ['location', job.location],
      ['contract', job.contract],
      ['salary', pay],
      ['posted', job.posted],
      ['url', job.url],
      ['id', job.id],
    ] as const
  )
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`);

  return {
    kind: 'job',
    reason,
    job,
    preview: [...head, '', job.description.slice(0, 1_200)].join('\n').trim(),
  };
}
