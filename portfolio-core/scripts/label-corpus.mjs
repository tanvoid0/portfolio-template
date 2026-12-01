/**
 * Label the real adverts, so the eval set is real prose with an answer beside it.
 *
 *   node scripts/label-corpus.mjs --in ./corpus/real-unlabelled.jsonl \
 *     --out ./corpus/real-labelled.jsonl --model gemini-2.5-flash
 *
 * ## Why this exists and why it is not the local model
 *
 * The synthetic corpus is honest about the task and dishonest about the prose:
 * every advert in it was written from its own label by one generator. The real
 * adverts are the other way round — the prose is the distribution that matters
 * and nothing knows the answers. `build-screen-corpus.mjs` writes them out
 * unlabelled for exactly that reason, and until something labels them there is
 * no number saying whether any of the training transferred.
 *
 * So a model is asked, under the same system turn the corpus was written under,
 * and **it must not be the model being measured**. A screener grading its own
 * eval set measures nothing at all; a general local model grading it measures
 * that model. `--model` is therefore required, no default, and what answered is
 * stamped on every row as `labelledBy` so a benchmark run can say whose labels
 * it scored against. A row labelled by the thing under test is a row to throw
 * away, and only the stamp makes that visible.
 *
 * ## What it costs, and what stops it costing twice
 *
 * One call per advert against a frontier model. The output file is read back on
 * start and rows already in it are skipped, so an interrupted run resumes and a
 * second run over the same corpus is free. Nothing is ever relabelled in place:
 * to redo one, delete its line.
 *
 * A reply that does not parse is not written. It is counted and its id printed,
 * because a guessed label is worse than a missing one — the whole value of this
 * file is that it is the one set of answers nobody made up.
 */

import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

const { SCREEN_SYSTEM, SCREEN_SCHEMA_VERSION, screenPayload, screenerPredicates, screenLocal } =
  await import('../src/lib/screener.ts');
const { getPrivateData } = await import('../src/lib/private-data.ts');

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
};

const IN = arg('in', './corpus/real-unlabelled.jsonl');
const OUT = arg('out', './corpus/real-labelled.jsonl');
const MODEL = arg('model', '');
const BASE = (arg('base', process.env.LLM_BASE_URL ?? '') || '').replace(/\/$/, '');
const KEY = arg('key', process.env.LLM_API_KEY ?? '');
const LIMIT = Number(arg('limit', '0'));

if (!MODEL || !BASE) {
  console.error(
    'label-corpus needs --model and a base URL.\n\n' +
      '  --model   the model that answers. NOT the screener being measured, and not\n' +
      '            a model whose own accuracy is the open question.\n' +
      '  --base    an OpenAI-compatible base, or set LLM_BASE_URL.\n' +
      '  --key     an API key if the base wants one, or set LLM_API_KEY.\n',
  );
  process.exit(1);
}

const rows = (await readFile(IN, 'utf8'))
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line));

if (!rows.length) {
  console.error(`No adverts in ${IN}. Run build-screen-corpus.mjs first.`);
  process.exit(1);
}

/* Already answered, from a run that was interrupted or from a corpus this one
   overlaps. Every one of these is a call somebody has already paid for. */
const done = new Set(
  (await readFile(OUT, 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line).id),
);

/* The applicant's own record, because three of the four keys are answered
   against it. The same function the app calls, not a second reading of the
   record: `a` alone is four regexes with a negation ordered ahead of the term
   it negates. */
const priv = await getPrivateData();

await mkdir(dirname(OUT), { recursive: true });

const todo = rows.filter((row) => !done.has(row.id)).slice(0, LIMIT > 0 ? LIMIT : undefined);
console.log(`${todo.length} to label through ${MODEL}, ${done.size} already done, ${rows.length} in the corpus.\n`);

let written = 0;
const refused = [];

for (const [index, row] of todo.entries()) {
  const job = { title: row.title, company: row.company, location: row.location, description: row.advert };
  const payload = screenPayload(row.advert, { company: row.company, role: row.title, location: row.location }, screenerPredicates(priv, job));

  let reading;
  try {
    reading = await screenLocal(
      { base: BASE, model: MODEL, apiKey: KEY || undefined },
      payload,
      60_000,
      SCREEN_SYSTEM,
    );
  } catch (error) {
    refused.push({ id: row.id, why: error.message.slice(0, 120) });
    continue;
  }

  if (!reading.verdict) {
    refused.push({ id: row.id, why: JSON.stringify(reading.text.slice(0, 90)) });
    continue;
  }

  /* The corpus row shape, so `bench-screener.mjs` reads this file with no
     special case: the four keys as `label`, and the same three turns a
     synthetic row carries. */
  await appendFile(
    OUT,
    JSON.stringify({
      id: row.id,
      host: row.host,
      board: row.board,
      title: row.title,
      company: row.company,
      location: row.location,
      url: row.url,
      label: reading.verdict,
      labelledBy: { model: MODEL, base: BASE, at: new Date().toISOString(), schema: SCREEN_SCHEMA_VERSION },
      messages: [
        { role: 'system', content: SCREEN_SYSTEM },
        { role: 'user', content: payload },
        { role: 'assistant', content: JSON.stringify(reading.verdict) },
      ],
    }) + '\n',
    'utf8',
  );
  written++;

  process.stdout.write(`\r  ${index + 1}/${todo.length}  ${row.id.padEnd(28)}`);
}

process.stdout.write('\r');
console.log(`\nlabelled  ${written}`);
console.log(`refused   ${refused.length}`);
for (const miss of refused.slice(0, 8)) console.log(`    ${miss.id}  ${miss.why}`);
if (written) {
  console.log(`\nwritten to ${OUT}. Benchmark against it with:`);
  console.log(`  node scripts/bench-screener.mjs --set ${OUT} --model <the screener> --baked --label "real adverts"`);
}
console.log(
  `\nThese labels are ${MODEL}'s reading, not ground truth. Anything scored against them is` +
    `\nagreement with that model, and the file says so on every row.`,
);
