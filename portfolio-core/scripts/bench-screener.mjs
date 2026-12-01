/**
 * Benchmark a screening model, and keep the result so runs can be compared.
 *
 *   node scripts/bench-screener.mjs --model gemma3:4b --set ./corpus/holdout.jsonl --label baseline
 *   node scripts/bench-screener.mjs --model my-screener --label "lora v1"
 *
 * Every run appends one line to `bench/screener.jsonl` and rewrites
 * `bench/screener.md`, which is the table a person reads. Nothing is ever
 * overwritten, so a run that made things worse stays in the record — that is
 * the only way to know a change was a change.
 *
 * ## What is measured, and why cost is measured beside accuracy
 *
 * A screener that is two points more accurate and four times slower is not an
 * improvement: the whole reason to move this off a frontier model is that a
 * sweep screens tens of adverts and pays for every one. So each run records
 *
 *   exact       every one of the four verdicts right. The only score that
 *               matters operationally — three right out of four still parks a
 *               job that was takeable.
 *   per-key     which of the four a model is getting wrong, because they fail
 *               for different reasons and the fix differs.
 *   out_tokens  mean tokens generated per advert. This is the bill.
 *   ms          mean wall clock per advert.
 *   unparsed    replies that were not the answer shape at all. Counted apart
 *               from wrong answers: a model that cannot hold the format is a
 *               different problem from one that reads an advert badly.
 *
 * Ollama reports `eval_count` and `eval_duration` per request, so the token
 * numbers are the server's own count rather than an estimate from characters.
 */

import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

/* The advert filter and the reply parser come from the app rather than from a
   copy here. Both were duplicated once and both are load bearing: the filter is
   worth several points, so a benchmark filtering differently from the call site
   scores a model nobody runs, and a parser that is stricter or laxer in one of
   the two moves the unparsed rate without any model changing. */
const { SCREEN_KEYS, focusAdvert, parseVerdict } = await import('../src/lib/screener.ts');

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
};

const MODEL = arg('model', 'gemma3:4b');
const SET = arg('set', './corpus/holdout.jsonl');
const LABEL = arg('label', MODEL);
const LIMIT = Number(arg('limit', '120'));
const FOCUS = process.argv.includes('--focus');
/* Drop the corpus's system turn and let the model's own baked prompt answer.
   A custom Ollama tag carries the instructions in its Modelfile, and an
   explicit system message in the request replaces them, so without this the
   run scores the corpus prompt through that tag and says nothing about what
   the tag would do at the call site, where nobody sends a system turn. */
const BAKED = process.argv.includes('--baked');
const RESULTS = arg('results', './bench/screener.jsonl');
const REPORT = arg('report', './bench/screener.md');
const BASE = (process.env.OLLAMA_API_BASE ?? 'http://127.0.0.1:11434').replace(/\/$/, '');

const KEYS = SCREEN_KEYS;

/**
 * The same paragraph filter the call site applies, over a corpus row's messages.
 *
 * Only the wrapper lives here. `focusAdvert` is imported, because a benchmark
 * that filters differently from the thing being benchmarked measures neither.
 */
function focus(messages) {
  return messages.map((message) => {
    if (message.role !== 'user') return message;
    let payload;
    try {
      payload = JSON.parse(message.content);
    } catch {
      return message; // not the structured shape; leave it alone
    }
    if (typeof payload?.advert !== 'string') return message;
    payload.advert = focusAdvert(payload.advert);
    return { ...message, content: JSON.stringify(payload) };
  });
}

async function ask(messages) {
  const started = Date.now();
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      stream: false,
      messages,
      /* Greedy. A benchmark that samples is a benchmark that moves between
         runs, and the comparison is the point. */
      options: { temperature: 0, num_predict: 96 },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`ollama ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return {
    text: data?.message?.content ?? '',
    outTokens: Number(data?.eval_count ?? 0),
    ms: Date.now() - started,
  };
}

/* -------------------------------------------------------------------------- */

const rows = (await readFile(SET, 'utf8'))
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .slice(0, LIMIT);

if (!rows.length) {
  console.error(`No rows in ${SET}. Run build-screen-corpus.mjs first.`);
  process.exit(1);
}

/**
 * Answers generated elsewhere, keyed by row id.
 *
 * A freshly trained adapter is not yet a GGUF and not yet in Ollama, so a
 * separate predictor writes its answers to a file and this scores
 * them with the same code that scores a served model. One scorer for both:
 * a benchmark whose halves disagree about what counts as right is not one.
 */
const PREDICTIONS = arg('predictions', '');
const canned = PREDICTIONS
  ? new Map(
      (await readFile(PREDICTIONS, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .map((p) => [p.id, p]),
    )
  : null;

/* Who wrote the answers this run is scored against. A synthetic row's label is
   known by construction and carries no stamp; a real advert's was written by
   whatever model `label-corpus.mjs` was pointed at, so scoring against those
   measures agreement with that model rather than accuracy. Printed and stored,
   because it is the difference between a number and the wrong number. */
const labeller = rows.find((row) => row.labelledBy)?.labelledBy?.model ?? '';

console.log(
  `${LABEL}: ${rows.length} adverts ${canned ? `from ${PREDICTIONS}` : `through ${MODEL}`}` +
    (labeller ? `\n  labels written by ${labeller}, so this is agreement with it, not ground truth` : '') +
    `\n`,
);

const perKey = Object.fromEntries(KEYS.map((k) => [k, 0]));
/* Which value the model said where the label said something else, per key.
   per-key says *that* a key is wrong; this says *how*, which is the difference
   between "the model cannot read" and "the model applies a different rule from
   the one the labels encode". Cheap, and it replaces reading adverts by hand. */
const confusion = Object.fromEntries(KEYS.map((k) => [k, {}]));
let exact = 0;
let unparsed = 0;
let tokens = 0;
let millis = 0;
const wrong = [];
/* A run that is mostly unparsed reports four zeros and no reason for them.
   Keeping a few of the actual replies is the difference between "cannot read
   an advert" and "read it and forgot the quotes", which are not the same
   problem and do not have the same fix. */
const unreadable = [];

for (const [index, row] of rows.entries()) {
  // The assistant turn is the answer; the model must not be shown it.
  const shown = row.messages.filter(
    (m) => m.role !== 'assistant' && !(BAKED && m.role === 'system'),
  );
  const prompt = FOCUS ? focus(shown) : shown;
  let reply;
  if (canned) {
    const found = canned.get(row.id);
    // A missing row is a hole in the prediction file, and scoring around it
    // would quietly benchmark a smaller set than the label says.
    if (!found) {
      console.error(`\nNo prediction for ${row.id} in ${PREDICTIONS}.`);
      process.exit(1);
    }
    reply = { text: found.text, outTokens: Number(found.out_tokens ?? 0), ms: Number(found.ms ?? 0) };
  } else {
    try {
      reply = await ask(prompt);
    } catch (error) {
      console.error(`\n${error.message}`);
      process.exit(1);
    }
  }
  tokens += reply.outTokens;
  millis += reply.ms;

  const got = parseVerdict(reply.text);
  if (!got) {
    unparsed += 1;
    if (unreadable.length < 3) unreadable.push({ id: row.id, text: reply.text.trim().slice(0, 160) });
  } else {
    let all = true;
    for (const key of KEYS) {
      if (got[key] === row.label[key]) perKey[key] += 1;
      else {
        all = false;
        const pair = `${row.label[key]} -> ${got[key]}`;
        confusion[key][pair] = (confusion[key][pair] ?? 0) + 1;
      }
    }
    if (all) exact += 1;
    else if (wrong.length < 8) wrong.push({ id: row.id, want: row.label, got });
  }

  if ((index + 1) % 20 === 0 || index === rows.length - 1) {
    process.stdout.write(`\r  ${index + 1}/${rows.length}  exact ${((exact / (index + 1)) * 100).toFixed(1)}%   `);
  }
}

const n = rows.length;
const run = {
  at: new Date().toISOString(),
  label: LABEL,
  model: MODEL,
  set: SET,
  labelledBy: labeller || undefined,
  focus: FOCUS,
  n,
  exact: +((exact / n) * 100).toFixed(2),
  perKey: Object.fromEntries(KEYS.map((k) => [k, +((perKey[k] / n) * 100).toFixed(2)])),
  unparsed: +((unparsed / n) * 100).toFixed(2),
  confusion,
  outTokens: +(tokens / n).toFixed(1),
  ms: Math.round(millis / n),
  tokensPerSec: +((tokens / millis) * 1000).toFixed(1),
};

await mkdir(dirname(RESULTS), { recursive: true });
await appendFile(RESULTS, JSON.stringify(run) + '\n', 'utf8');

/* ---- the report ---------------------------------------------------------- */

const history = (await readFile(RESULTS, 'utf8').catch(() => ''))
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line));

const row = (r) =>
  `| ${r.label} | ${r.model} | ${r.n} | **${r.exact.toFixed(1)}%** | ` +
  KEYS.map((k) => `${r.perKey[k].toFixed(0)}%`).join(' / ') +
  ` | ${r.unparsed.toFixed(1)}% | ${r.outTokens.toFixed(0)} | ${r.ms} | ${r.at.slice(0, 16).replace('T', ' ')} |`;

await writeFile(
  REPORT,
  [
    '# Screener benchmark',
    '',
    'Appended by `pnpm bench:screener`. Newest last, nothing ever overwritten:',
    'a run that made things worse is the most useful row in the table.',
    '',
    '`exact` is all four verdicts right on one advert, which is the only score that',
    'decides anything — three of four still parks a job that could have been taken.',
    '`out tok` is the mean generated tokens per advert, which is the bill, and it is',
    'read beside the accuracy rather than after it.',
    '',
    '| run | model | n | exact | a / l / o / s | unparsed | out tok | ms | at |',
    '|---|---|---:|---:|---|---:|---:|---:|---|',
    ...history.map(row),
    '',
    '- **a** right to work · **l** location · **o** still open · **s** salary',
    '- `unparsed`: replies that were not the answer shape at all, counted apart from wrong answers.',
    '- Greedy decoding (`temperature: 0`), but generation is still not reproducible: identical',
    '  runs can differ by a couple of points. Treat anything under about two points at',
    '  n=100 as noise and re-run before believing it. Re-scoring a saved `--predictions` file IS',
    '  deterministic, because it freezes one generation run.',
    '',
  ].join('\n'),
  'utf8',
);

/* ---- what it says -------------------------------------------------------- */

console.log(`\n\n  exact        ${run.exact.toFixed(1)}%`);
for (const key of KEYS) console.log(`  ${key}            ${run.perKey[key].toFixed(1)}%`);
console.log(`  unparsed     ${run.unparsed.toFixed(1)}%`);
console.log(`  out tokens   ${run.outTokens} per advert`);
console.log(`  latency      ${run.ms} ms per advert  (${run.tokensPerSec} tok/s)`);

/* The weakest key, and what it said instead. One mistake repeated is a rule the
   model learned differently; a spread is a model that cannot read the advert. */
const worst = KEYS.reduce((a, b) => (run.perKey[b] < run.perKey[a] ? b : a));
const pairs = Object.entries(confusion[worst]).sort((a, b) => b[1] - a[1]);
if (pairs.length) {
  console.log(`
  worst key: ${worst} at ${run.perKey[worst].toFixed(1)}%. Wanted -> said:`);
  for (const [pair, count] of pairs) {
    console.log(`    ${pair.padEnd(20)} ${String(count).padStart(4)}  ${((count / n) * 100).toFixed(1)}% of the set`);
  }
}

// Same file AND same number of rows. `--limit` defaults to less than a full
// holdout, so a short run against a long best is two different measurements
// wearing the same label, and an arrow between them means nothing.
const prior = history.slice(0, -1).filter((r) => r.set === run.set && r.n === run.n);
if (prior.length) {
  const best = prior.reduce((a, b) => (b.exact > a.exact ? b : a));
  const dAcc = run.exact - best.exact;
  const dTok = run.outTokens - best.outTokens;
  console.log(
    `\n  vs best so far (${best.label}, ${best.exact.toFixed(1)}%): ` +
      `${dAcc >= 0 ? '+' : ''}${dAcc.toFixed(1)} points, ` +
      `${dTok >= 0 ? '+' : ''}${dTok.toFixed(0)} tokens per advert`,
  );
  // Both directions matter and they trade against each other, so the verdict
  // is spelled out rather than left to whoever reads two numbers.
  console.log(
    dAcc > 0.5 && dTok <= 0
      ? '  BETTER: more accurate and no dearer.'
      : dAcc > 0.5
        ? '  BETTER on accuracy, dearer per advert. Worth it if the sweep is small.'
        : dAcc < -0.5
          ? '  WORSE on accuracy. Do not activate this one.'
          : dTok < -2
            ? '  Same accuracy, cheaper. Take it.'
            : '  No material change.',
  );
}

if (unreadable.length) {
  console.log(`\n  did not parse, verbatim:`);
  for (const reply of unreadable) console.log(`    ${reply.id}  ${JSON.stringify(reply.text)}`);
}

if (wrong.length) {
  console.log(`\n  first misses:`);
  for (const miss of wrong.slice(0, 5)) {
    const keys = KEYS.filter((k) => miss.want[k] !== miss.got[k]);
    console.log(`    ${miss.id}  ${keys.map((k) => `${k}: want ${miss.want[k]}, got ${miss.got[k]}`).join('; ')}`);
  }
}

console.log(`\n  ${REPORT}`);
