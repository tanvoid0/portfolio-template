/**
 * The job hunt from a terminal, with no model service: the agent at the keyboard
 * (Claude Code) is the model. A `brief` command prints exactly what the
 * dashboard would send one, and the matching save command puts the answer
 * through the same checks before storing it where the dashboard reads it.
 *
 *   pnpm jobs add --file advert.txt --meta meta.json
 *       meta: title, company, location, url, contract, salaryMin, salaryMax.
 *       Use it for anything copied from an advert: on a shell line a `$(...)`
 *       in a title would run.
 *   pnpm jobs add --file advert.txt --title T --company C
 *       optional: --location L --url U --contract K --salary-min N --salary-max N
 *   pnpm jobs add --file advert.json
 *   pnpm jobs list
 *   pnpm jobs show <id>
 *   pnpm jobs brief <id>                       the fit assessment to answer
 *   pnpm jobs assess <id> --file verdict.json  save that answer
 *   pnpm jobs draft-brief <id> --kind cv|letter
 *   pnpm jobs draft <id> --kind cv|letter --file document.json
 *   pnpm jobs applications
 *
 * What a brief prints includes the private record's fields a model is given. It
 * is for answering, not for repeating.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { join, resolve } from 'node:path';

/* Before the imports: the store reads DATABASE_URI as it loads. A variable the
   shell already holds wins over the file. */
if (existsSync('.env')) process.loadEnvFile('.env');
register('./ts-resolve.mjs', import.meta.url);

const lib = (path) => import(`../src/${path}`);
const jobs = await lib('lib/jobs.ts');
const documents = await lib('lib/documents.ts');
const { upsertJobs, fitKey } = await lib('pages/api/admin/jobs.ts');
const { readInbox, readApplications } = await lib('lib/records.ts');
const { getStore, KEYS } = await lib('lib/store.ts');
const { getSiteContent } = await lib('lib/content.ts');
const { getPrivateData } = await lib('lib/private-data.ts');
const { predicatesFor } = await lib('lib/masking.ts');
const { scoreCv, DEFAULT_REGION_ID } = await lib('lib/score.ts');
const { baselineFor, evidenceOf, finishTailored, lead, tailorPrompt } = await lib('lib/tailor.ts');
const { renderHtml } = documents;

class Failure extends Error {}
const fail = (message) => {
  throw new Failure(message);
};

function parse(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) positional.push(args[i]);
    else flags[args[i].slice(2)] = args[i + 1] === undefined || args[i + 1].startsWith('--') ? true : args[++i];
  }
  return { positional, flags };
}

const text = (path) => {
  if (typeof path !== 'string') fail('--file <path> is needed.');
  return readFileSync(resolve(path), 'utf8');
};

/** A model's answer may arrive fenced or with a sentence around it. */
function answerIn(path) {
  const raw = text(path);
  const from = raw.indexOf('{');
  const to = raw.lastIndexOf('}');
  if (from < 0 || to < from) fail('That file holds no JSON object.');
  try {
    return JSON.parse(raw.slice(from, to + 1));
  } catch (error) {
    fail(`That file is not valid JSON: ${error.message}`);
  }
}

async function jobOf(id) {
  const inbox = await readInbox();
  const job = inbox.find((entry) => entry.id === id);
  if (!job) fail(id ? `No job "${id}". \`pnpm jobs list\` shows the ids.` : 'Name a job id.');
  return job;
}

async function record() {
  const [content, priv] = await Promise.all([getSiteContent(), getPrivateData().catch(() => null)]);
  return { content, priv };
}

/** What the record settles without a model, laid over any verdict. */
const settled = (job, priv) =>
  jobs.recordConstraints(job, jobs.placesFor(priv?.contact ?? {}), predicatesFor(priv, {}).rightToWork === 'needs_sponsorship');

const capped = (fit, job, content, priv) =>
  jobs.seniorityCap(jobs.withConstraints(fit, settled(job, priv)), job.title, content);

const blocks = (fit) =>
  Object.entries(fit?.constraints ?? {})
    .filter(([, value]) => value?.verdict === 'no')
    .map(([key]) => key);

/* -- commands --------------------------------------------------------------- */

const commands = {
  async add({ flags }) {
    const path = flags.file;
    const given = typeof path === 'string' && path.endsWith('.json') ? answerIn(path) : { description: text(path), title: flags.title, company: flags.company };
    if (flags.meta !== undefined) {
      if (typeof flags.meta !== 'string') fail('--meta <json file> is needed.');
      const meta = answerIn(flags.meta);
      /* Named keys only: the file is written from a stranger's advert, which has no say in the id. */
      for (const key of ['title', 'company', 'location', 'url', 'contract', 'salaryMin', 'salaryMax']) if (meta[key] !== undefined) given[key] = meta[key];
    }
    for (const key of ['title', 'company', 'location', 'url', 'contract']) if (typeof flags[key] === 'string') given[key] = flags[key];
    for (const [flag, key] of [['salary-min', 'salaryMin'], ['salary-max', 'salaryMax']]) if (typeof flags[flag] === 'string') given[key] = Number(flags[flag]);
    if (!given.title || !given.company) fail('Give the advert a --title and a --company.');
    const job = jobs.coerceJob(given);
    if (!job) fail('There is no advert in that.');
    await upsertJobs([job]);
    console.log(`added ${job.id}`);
  },

  async list() {
    const [inbox, { content, priv }] = [await readInbox(), await record()];
    if (!inbox.length) return console.log('No adverts yet. `pnpm jobs add` takes one.');
    for (const job of inbox) {
      const fit = job.fit ? capped(job.fit, job, content, priv) : undefined;
      const stop = fit ? blocks(fit) : [];
      console.log([job.id, job.company, job.title, fit ? `${fit.score} ${fit.level}` : 'not assessed', stop.length ? `blocked: ${stop.join(', ')}` : ''].filter(Boolean).join('  |  '));
    }
  },

  async show({ positional }) {
    const { description, snippet, fit, fitKey: _, ...job } = await jobOf(positional[0]);
    console.log(JSON.stringify(job, null, 2));
    console.log(`\n${description}`);
    if (!fit) return;
    const { content, priv } = await record();
    const now = capped(fit, { ...job, description }, content, priv);
    console.log(`\nverdict: ${now.score} ${now.level}. ${now.verdict}`);
    for (const entry of now.requirements) console.log(`  ${entry.level}: ${entry.requirement}. ${entry.evidence}`);
    for (const [key, value] of Object.entries(now.constraints ?? {})) console.log(`  ${key}: ${value.verdict}. ${value.note ?? ''}`);
  },

  async brief({ positional }) {
    const job = await jobOf(positional[0]);
    const { content, priv } = await record();
    const source = documents.modelSource(content, priv, { pay: true });
    console.log(jobs.fitPrompt(job.description, source, { company: job.company, role: job.title }));
    console.log(`\n--- Save your JSON answer to a file, then: pnpm jobs assess ${job.id} --file <file>`);
  },

  async assess({ positional, flags }) {
    const job = await jobOf(positional[0]);
    const raw = answerIn(flags.file);
    if (typeof raw.score !== 'number' || !raw.verdict) fail('The answer needs at least a numeric "score" and a "verdict". `pnpm jobs brief` shows the shape.');
    const { content, priv } = await record();
    const fit = capped(jobs.coerceFit(raw), job, content, priv);
    const source = documents.modelSource(content, priv, { pay: true });
    const inbox = await readInbox();
    const index = inbox.findIndex((entry) => entry.id === job.id);
    inbox[index] = { ...inbox[index], fit, fitKey: await fitKey(job.description, source) };
    await getStore().set(KEYS.jobInbox, inbox);
    console.log(`saved: ${fit.score} ${fit.level}. ${fit.verdict}`);
    if (fit.score !== raw.score) console.log(`note: the score was changed from ${raw.score} by the record's own rules (a constraint, or a title above your level).`);
    for (const key of blocks(fit)) console.log(`blocked on ${key}: ${fit.constraints[key].note ?? ''}`);
  },

  async 'draft-brief'({ positional, flags }) {
    const { job, kind, source, baseline, jobAd } = await prepare(positional[0], flags);
    console.log(tailorPrompt({ kind, source, baseline, company: job.company, role: job.title, jobAd }));
    console.log(`\n--- Save your JSON answer to a file, then: pnpm jobs draft ${job.id} --kind ${kind} --file <file>`);
  },

  async draft({ positional, flags }) {
    const { job, kind, source, baseline, jobAd, variant } = await prepare(positional[0], flags);
    const raw = answerIn(flags.file);
    const { document, unsupported } = finishTailored({ kind, raw, baseline, jobAd, company: job.company, role: job.title, source });

    const applications = await readApplications();
    const at = applications.findIndex((entry) => entry.jobId === job.id);
    const now = new Date().toISOString();
    const previous = at >= 0 ? applications[at] : { id: job.id, jobId: job.id, company: job.company, role: job.title, reference: '', jobAd, url: job.url, cv: null, letter: null, status: 'draft', createdAt: now };
    /* A changed document drops its review, as the dashboard does. */
    const critique = { ...previous.critique };
    delete critique[kind];
    const saved = { ...previous, [kind]: document, critique, fit: job.fit ?? previous.fit, variant: variant || previous.variant, updatedAt: now };
    if (at >= 0) applications[at] = saved;
    else applications.unshift(saved);
    await getStore().set(KEYS.applications, applications);

    mkdirSync('JOB', { recursive: true });
    const file = join('JOB', `${document.filename || `${kind}_${job.id}`}.html`);
    writeFileSync(file, renderHtml(document));

    console.log(`saved the ${kind} on the application for ${job.company}; open ${resolve(file)} and print it to PDF`);
    if (kind === 'cv') {
      const score = scoreCv(document, jobAd, DEFAULT_REGION_ID, evidenceOf(source));
      console.log(`applicant tracking score ${score.total}: ${score.verdict}`);
      for (const band of score.bands) for (const note of band.notes ?? []) if (note.level === 'fix') console.log(`  fix: ${note.text}`);
      if (score.missing.length) console.log(`advert terms not in the CV: ${score.missing.slice(0, 15).join(', ')}`);
    }
    const person = document.header ?? document.sender;
    if (!person.phone) console.log('No phone number on it: add one in the dashboard, or write it in before sending.');
    if (unsupported.length) console.log(`NOT SUPPORTED BY THE RECORD, remove these: ${unsupported.join(', ')}`);
    if (/[–—]/.test(JSON.stringify(document))) console.log('The text holds an em or en dash: rewrite that sentence and save again.');
  },

  async applications() {
    const list = await readApplications();
    if (!list.length) return console.log('No applications yet.');
    for (const entry of list) {
      console.log(`${entry.id}  |  ${entry.company}  |  ${entry.role}  |  ${entry.status ?? 'draft'}  |  ${[entry.cv && 'cv', entry.letter && 'letter'].filter(Boolean).join(' and ') || 'no documents'}`);
    }
  },
};

async function prepare(id, flags) {
  const kind = flags.kind === 'letter' ? 'letter' : flags.kind === 'cv' ? 'cv' : fail('--kind cv or --kind letter.');
  const job = await jobOf(id);
  const stored = await record();
  const jobAd = job.description;
  const { variant, content } = lead(stored.content, jobAd, job.title);
  const baseline = baselineFor({ kind, content, priv: stored.priv, company: job.company, role: job.title });
  return { job, kind, jobAd, variant, baseline, source: documents.modelSource(content, stored.priv) };
}

const [name, ...rest] = process.argv.slice(2);
try {
  if (!commands[name]) {
    console.log(`usage: pnpm jobs <${Object.keys(commands).join('|')}> (see the header of jobs.mjs)`);
    process.exitCode = name && !['help', '--help', '-h'].includes(name) ? 1 : 0;
  } else await commands[name](parse(rest));
} catch (error) {
  if (!(error instanceof Failure)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
/* A database connection would otherwise keep the process open. */
if (process.env.DATABASE_URI || process.env.MONGODB_URI) process.exit(process.exitCode ?? 0);
