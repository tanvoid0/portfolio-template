/**
 * `pnpm jobs` end to end with no model service: an advert in, a brief out, an
 * answer saved through the app's own checks, a draft stored and rendered.
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'hunt-tool-'));
const tool = fileURLToPath(new URL('./jobs.mjs', import.meta.url));
const env = {
  ...process.env,
  PORTFOLIO_DATA_DIR: scratch,
  /* Empty, so a `.env` beside the site cannot point this at a real database or model. */
  DATABASE_URI: '',
  MONGODB_URI: '',
  GEMINI_API_KEY: '',
  LLM_BASE_URL: '',
  LLM_MODEL: '',
};
const run = (...args) => {
  const result = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8', env });
  return { status: result.status, out: result.stdout + result.stderr };
};
const file = (name, value) => {
  const path = join(scratch, name);
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
};
const made = [];

try {
  const advert = file('advert.txt', 'We need a backend engineer with Java, Spring Boot and PostgreSQL in Leeds. Kubernetes experience wanted. 55,000 a year.');
  assert.equal(run('add', '--file', advert).status, 1, 'an advert needs a title and a company');
  const added = run('add', '--file', advert, '--title', 'Backend Engineer', '--company', 'Globex', '--location', 'Leeds');
  assert.equal(added.status, 0, added.out);
  const id = added.out.match(/added (\S+)/)[1];
  assert.match(run('list').out, /not assessed/);

  /* The advert's details from a file, so no word of the advert is on a shell line. */
  const meta = { title: 'Platform Engineer $(echo ran)', company: 'Initech "North"', location: 'York', url: 'https://example.com/jobs/7', contract: 'Permanent', salaryMin: 50000, salaryMax: 60000, id: 'chosen-by-the-advert', description: 'not this' };
  const fromFile = run('add', '--file', advert, '--meta', file('meta.json', meta));
  assert.equal(fromFile.status, 0, fromFile.out);
  const metaId = fromFile.out.match(/added (\S+)/)[1];
  assert.notEqual(metaId, meta.id, 'the file names fields, never the id');
  const shown = run('show', metaId).out;
  for (const key of ['title', 'company', 'location', 'url', 'contract', 'salaryMin', 'salaryMax']) {
    assert.ok(shown.includes(`"${key}": ${JSON.stringify(meta[key])}`), `${key} is stored as written: ${shown}`);
  }
  assert.match(shown, /Spring Boot/, 'the advert text still comes from --file');
  assert.equal(run('add', '--file', advert, '--meta').status, 1, '--meta needs a file');

  const brief = run('brief', id).out;
  assert.match(brief, /Globex/);
  assert.match(brief, /Spring Boot/, 'the brief carries the advert and the record');

  assert.equal(run('assess', id, '--file', file('bad.json', { verdict: 'no score' })).status, 1);
  const verdict = { score: 81, level: 'green', verdict: 'A close match on the stack.', requirements: [] };
  const assessed = run('assess', id, '--file', file('verdict.json', `Here it is:\n\`\`\`json\n${JSON.stringify(verdict)}\n\`\`\``));
  assert.equal(assessed.status, 0, assessed.out);
  assert.match(run('list').out, /\d+ (green|amber|red)/, 'the verdict is stored on the advert');

  assert.match(run('draft-brief', id, '--kind', 'cv').out, /BASELINE_DOCUMENT/);
  const brieftext = run('draft-brief', id, '--kind', 'cv').out;
  const baseline = JSON.parse(brieftext.split('BASELINE_DOCUMENT\n')[1].split('\n')[0]);
  /* A claim the record does not hold has to be reported, not saved quietly. */
  const inflated = { ...baseline, summary: `${baseline.summary} Daily Kubernetes work in production.` };
  const drafted = run('draft', id, '--kind', 'cv', '--file', file('cv.json', inflated));
  assert.equal(drafted.status, 0, drafted.out);
  assert.match(drafted.out, /applicant tracking score \d+/);
  assert.match(drafted.out, /NOT SUPPORTED BY THE RECORD.*kubernete/, 'a planned certificate is not evidence');
  const page = drafted.out.match(/open (.+\.html) and print/)[1];
  made.push(page);
  assert.ok(existsSync(page), 'the document is rendered to a file');

  /* No telephone, street or unfilled placeholder reaches what a model reads. */
  const letterBrief = run('draft-brief', id, '--kind', 'letter').out;
  for (const out of [brief, brieftext, letterBrief]) {
    assert.doesNotMatch(out, /"phone"|"addressLine"|"dateOfBirth"|\[enter /);
  }

  /* A letter makes claims too, and carries no unfilled placeholder. */
  const letter = JSON.parse(letterBrief.split('BASELINE_DOCUMENT\n')[1].split('\n')[0]);
  assert.equal(letter.sender.addressLines, undefined, 'the sender\'s street is not shown either');
  letter.paragraphs = [...letter.paragraphs.slice(0, 3), 'I run Kubernetes in production every day.'];
  const sent = run('draft', id, '--kind', 'letter', '--file', file('letter.json', letter));
  assert.equal(sent.status, 0, sent.out);
  assert.match(sent.out, /NOT SUPPORTED BY THE RECORD.*kubernete/);
  const letterPage = sent.out.match(/open (.+\.html) and print/)[1];
  made.push(letterPage);
  for (const rendered of [page, letterPage]) assert.doesNotMatch(readFileSync(rendered, 'utf8'), /\[enter /);

  assert.match(run('applications').out, /Globex.*draft.*cv/);
  const store = JSON.parse(readFileSync(join(scratch, 'store.json'), 'utf8'));
  assert.ok(Object.keys(store).length, 'everything went to the scratch store, not the owner\'s');
} finally {
  for (const page of made) rmSync(page, { force: true });
  rmSync(scratch, { recursive: true, force: true });
}

console.log('test-hunt: ok');
