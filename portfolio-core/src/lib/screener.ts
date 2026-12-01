/**
 * The local screener, running beside the frontier rather than instead of it.
 *
 * The promotion gate sets the bar a task model has to clear before it replaces a
 * frontier call: verdict agreement at 95% of the frontier's own self-consistency
 * on human-corrected rows, plus a privacy eval that does not exist yet. An
 * accuracy figure on a synthetic holdout is not that measurement.
 *
 * So this is shadow mode until a model clears that bar: ask the
 * local model the same advert, keep both answers, and never let its answer reach
 * the caller. What comes out is the disagreement rate, which is the number that
 * decides promotion. Nothing here sits on the path that produces the verdict a
 * person reads, and it is written so it cannot become one by accident:
 * `screenLocal` returns a reading and no caller in this repo spends it.
 *
 * Two things it has to match exactly or the number means nothing:
 *
 *  - **The payload shape.** The corpus writes the user turn as
 *    `{advert, company, role, location, predicates}` with `predicates.salaryFloorK`
 *    a number in thousands. The app's own `Predicates` carries a precomputed
 *    `salary` verdict instead, which is the copying shortcut the corpus
 *    deliberately removed. Feeding that to the tag would hand it the answer for
 *    `s` and measure the handover rather than the reading.
 *  - **No system turn.** The tag carries its instructions in its Modelfile and an
 *    explicit system message replaces them. That is the `--baked` half of the
 *    benchmark, and the one to measure.
 *
 * @see ../../scripts/bench-screener.mjs, which imports the filter and the parser
 *      below so one definition serves both the benchmark and the call site.
 */

import { predicatesFor, salaryFloor } from './masking';
import type { PrivateData } from '@profile/data/private-default';
import type { Constraints, JobDetail } from './jobs';

/**
 * The prompt and payload shape this was asked under. An export filters on it,
 * and so does `view=shadow`, which is what makes a run comparable to another.
 *
 * The advert filter is part of the shape, not a detail beneath it: the model
 * sees whatever it leaves, so two rows made under two filters are two
 * measurements. Several shapes can be written
 * on one day of measuring, which is not churn. `-1` is the first shape, `-2`
 * is the minimum advert length that the benchmark then rejected, and `-3` is
 * `-1`'s filter again with `frontierModel` recorded beside the comparison.
 */
export const SCREEN_SCHEMA_VERSION = 'screen-alos-3';

/**
 * The screener's system turn: one string, used three times.
 *
 * `build-screen-corpus.mjs` writes it into every corpus row, `export/system.txt`
 * bakes it into the served tag's Modelfile, and `label-corpus.mjs` asks a
 * frontier model under it. Two spellings of this is two prompts, and a
 * benchmark comparing rows written under one against a tag serving the other
 * measures the difference between the prompts.
 *
 * Two lines of it earned their place the hard way.
 *
 * The old closing line was "Answer unknown when the advert is silent", which
 * is wrong for `s`: that key has no `unknown`, only `unstated`. Every reply a
 * prompted gemma4 failed to parse was a well formed object saying
 * `{"s":"unknown"}`, the model obeying the sentence it was given and scoring
 * zero on all four keys for it.
 *
 * And `o` needed saying out loud. On the holdout, nearly every row labelled
 * `unknown` came back `yes`: the model was answering "is this posting live",
 * which is the sensible reading of "still open", where the label answers "did
 * the advert say so". That is a convention, not a fact, so it has to be stated
 * rather than left for the weights to infer.
 */
export const SCREEN_SYSTEM =
  'Screen a job advert. Answer whether the job can be TAKEN, not whether it could be done. ' +
  'Reply with exactly {"a":_,"l":_,"o":_,"s":_}: a=right to work, l=location, o=still open, ' +
  'each yes|no|unknown; s=salary, one of meets|below|unstated. PREDICATES holds what the ' +
  'applicant record already settles; the advert overrides it when it says otherwise. ' +
  'PREDICATES.salaryFloorK is the lowest acceptable salary for this location, in thousands: ' +
  'answer meets when the advert reaches it, below when it does not, unstated when it gives no figure. ' +
  'Report only what the advert states. Where it is silent answer unknown for a, l and o, and unstated for s; s is never unknown. ' +
  'o is what the advert says about closing, not whether a posting exists: answer unknown ' +
  'unless it names a deadline, says applications are open, or says it is closed. No prose.';

export const SCREEN_KEYS = ['a', 'l', 'o', 's'] as const;

export type ScreenKey = (typeof SCREEN_KEYS)[number];

/** Three of the keys share a closed set. `s` has its own, and it has no `unknown`. */
export type ScreenVerdict = { a: string; l: string; o: string; s: string };

const ALLOWED: Record<ScreenKey, readonly string[]> = {
  a: ['yes', 'no', 'unknown'],
  l: ['yes', 'no', 'unknown'],
  o: ['yes', 'no', 'unknown'],
  s: ['meets', 'below', 'unstated'],
};

/* -------------------------------------------------------------------------- */
/* the advert filter                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Cue words for a paragraph that could bear on one of the four questions.
 *
 * Recall biased on purpose, and it decides nothing. It keeps anything that COULD
 * answer and lets the model read it; a filter that starts answering one is the
 * regex this model exists to replace.
 */
export const SCREEN_CUES =
  /sponsor|visa|right to work|work permit|eligib|citizen|\bremote\b|\bhybrid\b|on-?site|\boffice\b|days a week|based in|relocat|commut|deadline|clos|no longer accepting|rolling|application|£|\$|€|salary|compensation|\bpay\b|package|\bband\b/i;

/**
 * The opening paragraph, plus any paragraph carrying a cue.
 *
 * Worth having on long adverts: it cuts most of the input, which saves latency
 * and improves accuracy, the rare change that pays for itself. Two things it cannot do: it cannot help the `a`
 * key, because a sentence refusing sponsorship and one offering it share every
 * cue word, and an advert with no blank lines in it comes back unchanged.
 *
 * **A minimum length was tried here and rejected on the measurement.** Keeping
 * paragraph zero is a corpus artefact: a generated advert opens with a sentence
 * and a real one often opens with a section heading, and on a posting
 * opening with the words "Role Overview", with no cue anywhere else, this
 * produces **the heading alone**. Sending the whole advert below a length floor
 * looked like the fix. It scored worse on the same rows, because the rows it
 * fired on are rows where the filter had worked and the answers were in what it
 * kept.
 *
 * What that leaves is the real reading: an advert saying nothing about the four
 * questions should be answered `unknown` three times and `unstated` once, and a
 * model that instead writes prose about thirteen characters has a prompt
 * problem, not an input-length problem. More text is not the answer to it.
 */
export function focusAdvert(advert: string): string {
  return advert
    .split(/\n\n+/)
    .filter((para, index) => index === 0 || SCREEN_CUES.test(para))
    .join('\n\n');
}

/* -------------------------------------------------------------------------- */
/* reading the reply                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The four verdicts, or null.
 *
 * Forgiving about wrapping and strict about the values. A small model wraps its
 * JSON in a fence or a sentence often enough that counting those as wrong would
 * measure the fence; but a value outside the closed set is not an answer, and
 * coercing it to one hides the failure the unparsed count exists to show.
 * The usual failure is a boolean or a bare word where a quoted enum belongs.
 */
export function parseVerdict(text: unknown): ScreenVerdict | null {
  const match = String(text ?? '').match(/\{[^{}]*\}/);
  if (!match) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(match[0]);
  } catch {
    return null;
  }
  const out: Record<string, string> = {};
  for (const key of SCREEN_KEYS) {
    const value = String(raw?.[key] ?? '').trim().toLowerCase();
    if (!ALLOWED[key].includes(value)) return null;
    out[key] = value;
  }
  return out as ScreenVerdict;
}

/* -------------------------------------------------------------------------- */
/* the payload                                                                 */
/* -------------------------------------------------------------------------- */

export interface ScreenPredicates {
  rightToWork: string;
  notice: string;
  /** The lowest acceptable salary for this location, in thousands. */
  salaryFloorK: number | null;
  location: string;
}

/**
 * What the record settles, in the shape the corpus taught.
 *
 * `salaryFloorK` rather than a `meets` verdict, deliberately: one precomputed
 * answer cannot be right in two places at once, since the same figure is
 * comfortable in one city and low in another, and handing the model the verdict
 * teaches copying rather than reading. The model gets the floor and compares it
 * against whatever the advert states.
 *
 * The floor is the owner's own figure and it goes into the live prompt. It does
 * not go into the stored event: `recordDecision` takes the app's `Predicates`,
 * whose `salary` is a closed enumeration, which is what is stored in place of
 * a band.
 */
export function screenerPredicates(
  priv: PrivateData | null,
  job: Partial<JobDetail>,
): ScreenPredicates {
  /* Three of the four come from the app's own masker rather than a second
     reading of the record. `rightToWorkPredicate` alone is four regexes with a
     negation ordered ahead of the term it negates, and a copy of it here would
     be a copy that drifts. Only `salary` differs, and it differs on purpose. */
  const { rightToWork, notice, location } = predicatesFor(priv, job);
  const floor = salaryFloor((priv?.contact as { salaryExpectation?: unknown } | undefined)?.salaryExpectation);

  return {
    rightToWork,
    notice,
    salaryFloorK: floor === null ? null : Math.round(floor / 1000),
    location,
  };
}

/** The user turn, in the shape `build-screen-corpus.mjs` writes. */
export function screenPayload(
  advert: string,
  about: { company?: string; role?: string; location?: string },
  predicates: ScreenPredicates,
): string {
  return JSON.stringify({
    advert: focusAdvert(advert),
    company: about.company ?? '',
    role: about.role ?? '',
    location: about.location ?? '',
    predicates,
  });
}

/* -------------------------------------------------------------------------- */
/* the call                                                                    */
/* -------------------------------------------------------------------------- */

export interface ScreenConfig {
  /** The OpenAI-compatible base, without a trailing slash. */
  base: string;
  model: string;
  apiKey?: string;
  provider?: string;
}

export interface ScreenReading {
  verdict: ScreenVerdict | null;
  /** The reply as it came, kept when it did not parse so the failure is visible. */
  text: string;
  outTokens: number;
  ms: number;
}

/**
 * Local only, and configured separately from `LLM_MODEL` on purpose.
 *
 * The tag bakes a SYSTEM turn, so anything it is asked comes back as four
 * screening keys. Pointing `LLM_MODEL` at it returns that shape from every CV,
 * cover letter, chat turn and SEO call the app makes, which is measured rather
 * than feared: asked for a page title and description it answered
 * `{"a":"unknown","l":"unknown","o":"unknown","s":"unstated"}`. It needs its own
 * variable and its own call site, which is this one.
 *
 * Null unless it has both a base and a tag, so the shadow is off by default and
 * off in production, which sets neither.
 *
 * `SCREEN_BASE_URL` exists for the one comparison the promotion gate actually
 * asks for. The bar is agreement with the **frontier**, and the app is on the
 * frontier exactly when `LLM_BASE_URL` is unset, which is when a shadow reading
 * `LLM_BASE_URL` alone would be switched off. With both on one
 * local server the number is one local model against the same model wearing a
 * different prompt, which is not the measurement and would be quoted as it. Set `SCREEN_BASE_URL` at the
 * local server, leave `LLM_BASE_URL` unset, and the assessment is Gemini's while
 * the screener stays local, which is the pair the gate is written about.
 */
export function screenConfig(env: {
  SCREEN_BASE_URL?: string | undefined;
  LLM_BASE_URL?: string | undefined;
  SCREEN_MODEL?: string | undefined;
  LLM_API_KEY?: string | undefined;
  LLM_PROVIDER?: string | undefined;
}): ScreenConfig | null {
  const base = env.SCREEN_BASE_URL || env.LLM_BASE_URL;
  if (!base || !env.SCREEN_MODEL) return null;
  return {
    base: base.replace(/\/+$/, ''),
    model: env.SCREEN_MODEL,
    apiKey: env.LLM_API_KEY,
    provider: env.LLM_PROVIDER,
  };
}

/**
 * One screening call.
 *
 * Greedy, capped just past the answer's length, and on a short leash. This runs
 * beside a verdict the caller has already paid for and is about to return, so a
 * slow or dead local model has to cost a moment and then stop mattering.
 * Nineteen output tokens is the whole answer, and a model that has not closed
 * the object in 96 is not going to.
 *
 * Throws rather than swallowing. The caller decides what a failed shadow means,
 * and where it is called it means one missing row.
 */
export async function screenLocal(
  config: ScreenConfig,
  payload: string,
  timeoutMs = 20_000,
  /* A model that has not been taught the task needs telling it. The served tag
     has, so this stays off at the call site; `label-corpus.mjs` passes
     `SCREEN_SYSTEM` because a general model handed the payload alone answers
     with nothing at all — measured, on gemma4: an empty string, twice. */
  system = '',
): Promise<ScreenReading> {
  const started = Date.now();
  const res = await fetch(`${config.base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: config.model,
      ...(config.provider ? { provider: config.provider } : {}),
      /* No system turn by default. The tag's Modelfile carries the instructions
         and an explicit one would replace them. @see the note at the top of
         this file. */
      messages: system ? [{ role: 'system', content: system }, { role: 'user', content: payload }] : [{ role: 'user', content: payload }],
      temperature: 0,
      max_tokens: 96,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`The screening model returned ${res.status}. ${detail.slice(0, 200)}`);
  }

  const body = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { completion_tokens?: number };
  };
  const text = String(body?.choices?.[0]?.message?.content ?? '');

  return {
    verdict: parseVerdict(text),
    text: text.slice(0, 300),
    outTokens: Number(body?.usage?.completion_tokens ?? 0),
    ms: Date.now() - started,
  };
}

/* -------------------------------------------------------------------------- */
/* comparing the two                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The frontier's four constraints, in the screener's vocabulary.
 *
 * Three map across unchanged. `salary` does not: the assessment answers it
 * yes|no|unknown and the screener answers meets|below|unstated, so the
 * comparison is made on the coarser of the two rather than by inventing a
 * distinction neither model was asked for. That is lossy in one direction and it
 * is worth saying plainly. An assessment that answered `unknown` because the
 * advert gave no figure and a screener that said `unstated` agree, which is
 * right; an assessment that answered `unknown` because it could not decide is
 * counted as agreeing too, which flatters the screener by however often that
 * happens.
 *
 * Read `a` first whatever the headline says. `location` and `open` are written
 * over by `withConstraints` from the record whenever the advert carries a place
 * or a closing date, so on those rows the frontier side of the comparison is not
 * the frontier at all, it is arithmetic the screener is being asked to match.
 * `authorisation` and `salary` are the two the models both actually answer.
 */
export function verdictFromConstraints(constraints: Constraints): ScreenVerdict {
  const salary = constraints.salary?.verdict;
  return {
    a: constraints.authorisation?.verdict ?? 'unknown',
    l: constraints.location?.verdict ?? 'unknown',
    o: constraints.open?.verdict ?? 'unknown',
    s: salary === 'yes' ? 'meets' : salary === 'no' ? 'below' : 'unstated',
  };
}

export interface Agreement {
  /** Per key, whether the two said the same thing. */
  keys: Record<ScreenKey, boolean>;
  /** How many of the four matched. */
  matched: number;
  /** All four, which is the only score that decides anything operationally. */
  exact: boolean;
}

/**
 * Which of the four the local model got the same as the frontier.
 *
 * An unreadable local reply is four disagreements rather than a skipped row. A
 * model that cannot hold the shape has not agreed about anything, and dropping
 * it would report a disagreement rate over the replies that happened to parse,
 * which is the flattering half of the truth.
 */
export function agreement(local: ScreenVerdict | null, frontier: ScreenVerdict): Agreement {
  const keys = Object.fromEntries(
    SCREEN_KEYS.map((key) => [key, local !== null && local[key] === frontier[key]]),
  ) as Record<ScreenKey, boolean>;
  const matched = SCREEN_KEYS.filter((key) => keys[key]).length;
  return { keys, matched, exact: matched === SCREEN_KEYS.length };
}

/* -------------------------------------------------------------------------- */
/* reading the shadow back                                                     */
/* -------------------------------------------------------------------------- */

export interface ShadowSummary {
  n: number;
  /** Rows where all four matched, as a percentage. */
  exact: number;
  /** Per key, the percentage that matched. */
  keys: Record<ScreenKey, number>;
  /** Rows whose local reply was not four verdicts at all, as a percentage. */
  unparsed: number;
  msPerAdvert: number;
  outTokensPerAdvert: number;
  /** Which tags produced these. A summary mixing two is not one number. */
  models: string[];
  /**
   * What the local model was compared against, which decides whether the number
   * means anything. `gemini:…` is the comparison the promotion gate is written
   * about. Anything else is the app's own local model on both sides of the
   * subtraction, which measures two prompts rather than two models.
   */
  frontiers: string[];
}

/**
 * The disagreement rate, which is the whole output of shadow mode.
 *
 * Counts only. No advert text, no reply text, nothing the leak scan would have
 * to clear, because a route that returns numbers cannot disclose a record and
 * that is worth more here than seeing the three replies that failed to parse.
 * The benchmark is where verbatim replies belong; it runs against a corpus
 * nobody's private record is in.
 *
 * Read `models` before the number. Rows from two different tags averaged
 * together are two measurements wearing one, which is the same mistake the
 * benchmark's `n` guard exists to refuse.
 */
export function shadowSummary(
  rows: { actor: { id: string }; output: unknown }[],
): ShadowSummary {
  const pct = (count: number): number => (rows.length ? Math.round((count / rows.length) * 1000) / 10 : 0);
  const reads = rows.map((row) => (row.output ?? {}) as {
    local?: ScreenVerdict | null;
    agreement?: Agreement;
    ms?: number;
    outTokens?: number;
    frontierModel?: string;
  });

  return {
    n: rows.length,
    exact: pct(reads.filter((read) => read.agreement?.exact).length),
    keys: Object.fromEntries(
      SCREEN_KEYS.map((key) => [key, pct(reads.filter((read) => read.agreement?.keys?.[key]).length)]),
    ) as Record<ScreenKey, number>,
    unparsed: pct(reads.filter((read) => !read.local).length),
    msPerAdvert: rows.length
      ? Math.round(reads.reduce((sum, read) => sum + (read.ms ?? 0), 0) / rows.length)
      : 0,
    outTokensPerAdvert: rows.length
      ? Math.round((reads.reduce((sum, read) => sum + (read.outTokens ?? 0), 0) / rows.length) * 10) / 10
      : 0,
    models: [...new Set(rows.map((row) => row.actor.id))].sort(),
    frontiers: [...new Set(reads.map((read) => read.frontierModel ?? 'unrecorded'))].sort(),
  };
}
