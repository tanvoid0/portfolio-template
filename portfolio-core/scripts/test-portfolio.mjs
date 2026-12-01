/**
 * The `portfolio` tool on a throwaway copy of the fixture: reading, writing,
 * refusing what the schema refuses, and never overwriting a real record.
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'portfolio-tool-'));
const instance = join(scratch, 'instance');
cpSync(process.env.INSTANCE_DIR, instance, { recursive: true });

const tool = fileURLToPath(new URL('./portfolio.mjs', import.meta.url));
const run = (...args) => {
  const result = spawnSync(process.execPath, [tool, ...args], {
    encoding: 'utf8',
    env: { ...process.env, INSTANCE_DIR: instance },
  });
  return { status: result.status, out: result.stdout + result.stderr };
};
const json = (name) => JSON.parse(readFileSync(join(instance, name), 'utf8'));
const raw = () => readFileSync(join(instance, 'content.json'), 'utf8');

try {
  assert.match(run('get', 'profile.name').out, /"/, 'get prints JSON');
  assert.match(run('schema', 'projects').out, /"slug"/, 'schema describes a section');
  assert.match(run('schema', 'projects.status').out, /archived/, 'and a field inside one');
  assert.equal(run('schema', 'profile.nmae').status, 1, 'an unknown field is named, not dumped');
  assert.equal(run('check').status, 0, 'the fixture passes its own check');

  assert.equal(run('set', 'profile.headline', 'Staff nurse').status, 0);
  assert.equal(json('content.json').profile.headline, 'Staff nurse', 'plain text is a string');
  run('set', 'profile.yearsExperience', '7');
  assert.equal(json('content.json').profile.yearsExperience, 7, 'a number stays a number');
  run('set', 'projects.0.period', '2024');
  assert.equal(json('content.json').projects[0].period, '2024', 'a number-like value is text where text is wanted');

  const before = raw();
  const refused = run('set', 'projects.0.status', 'finished');
  assert.equal(refused.status, 1, 'a value the schema refuses fails');
  assert.match(refused.out, /projects\.0\.status/, 'and names the path');
  assert.equal(run('set', 'profile.nmae', 'x').status, 1, 'an unknown field is refused');
  assert.equal(raw(), before, 'a refused write leaves the file as it was');

  const count = json('content.json').education.length;
  const entry = { degree: 'BSc', field: 'Nursing', institution: 'Example University', location: 'Leeds', start: '2015', end: '2018' };
  const entryFile = join(scratch, 'entry.json');
  writeFileSync(entryFile, JSON.stringify(entry));
  assert.equal(run('add', 'education', '--file', entryFile).status, 0);
  assert.equal(json('content.json').education.length, count + 1, 'add appends');
  assert.equal(run('remove', `education.${count}`).status, 0);
  assert.equal(json('content.json').education.length, count, 'remove deletes');

  assert.equal(run('set', 'settings.locale', 'english').status, 1, 'settings are checked too');

  /* A new entry carries what is known; nothing factual is filled in for it. */
  const jobFile = join(scratch, 'job.json');
  writeFileSync(jobFile, JSON.stringify({ role: 'Staff Nurse', company: 'Example Hospital', start: '2021-09', end: null }));
  const added = run('add', 'employment', '--file', jobFile);
  assert.equal(added.status, 0, added.out);
  const job = json('content.json').employment.at(-1);
  assert.equal(job.id, 'staff-nurse-example-hospital');
  assert.equal(job.companyShort, 'Example Hospital');
  assert.deepEqual([job.team, job.duties, job.stack], ['', [], []]);
  writeFileSync(jobFile, JSON.stringify({ role: 'Staff Nurse', company: 'Example Hospital', end: null }));
  assert.match(run('add', 'employment', '--file', jobFile).out, /\.start/, 'a date is never made up');
  assert.match(run('add', 'projects', '{"name":"Ward rota"}').out, /status/, 'nor is a choice');
  assert.equal(run('help').status, 0);
  const spoken = run('add', 'profile.languagesSpoken', '{"name":"French"}');
  assert.equal(spoken.status, 0, spoken.out);
  assert.deepEqual(json('content.json').profile.languagesSpoken.at(-1), { name: 'French', level: '', code: '' }, 'a level is never made up');
  assert.equal(run('schema', 'skills').status, 0, 'skills is understood as the skill groups');

  /* A design reshapes the pages and look, and refuses colours nobody could read. */
  const designFile = join(scratch, 'design.json');
  const design = {
    look: 'clean',
    collections: { shifts: { label: 'Placements', fields: [{ key: 'ward', label: 'Ward', type: 'text' }], items: [] } },
    layout: { home: [{ block: 'hero' }, { block: 'cards', source: 'shifts' }], experience: [{ block: 'work' }] },
  };
  writeFileSync(designFile, JSON.stringify(design));
  const designed = run('design', '--file', designFile);
  assert.equal(designed.status, 0, designed.out);
  assert.equal(json('settings.json').look, 'clean');
  assert.equal(json('layout.json').home[1].source, 'shifts');
  run('add', 'collections.shifts.items', '{"ward":"Respiratory"}');
  assert.equal(run('design', '--file', designFile).status, 0);
  assert.equal(json('content.json').collections.shifts.items.length, 1, 'applying again keeps the entries');
  const wipe = run('set', 'collections', '{"other":{"label":"Other","fields":[{"key":"a","label":"A","type":"text"}],"items":[]}}');
  assert.equal(wipe.status, 1, 'the whole set of lists is not replaced over entries');
  assert.match(wipe.out, /shifts/);
  writeFileSync(designFile, JSON.stringify({ layout: { home: [{ block: 'hero' }] } }));
  assert.equal(run('design', '--file', designFile).status, 0, 'one page of a layout may be given alone');
  assert.ok(json('layout.json').experience.length, 'and the other is kept');
  writeFileSync(designFile, JSON.stringify({ colors: { light: { amber: '#ffee88' } } }));
  const pale = run('design', '--file', designFile);
  assert.equal(pale.status, 1);
  assert.match(pale.out, /4\.5/);

  /* A record somebody has filled in is not the demo, so init must not touch it. */
  const mine = raw();
  const blocked = run('init', '--name', 'Rowan Testcase', '--email', 'rowan@example.net');
  assert.equal(blocked.status, 1);
  assert.equal(raw(), mine, 'init never overwrites a real record without --force');

  writeFileSync(join(instance, 'settings.json'), JSON.stringify({ ...json('settings.json'), demo: true }));
  const made = run('init', '--name', 'Rowan Testcase', '--email', 'rowan@example.net', '--locale', 'en-US', '--currency', 'USD', '--city', 'Portland');
  assert.equal(made.status, 0, made.out);
  assert.equal(json('content.json').profile.name, 'Rowan Testcase');
  assert.deepEqual(json('content.json').projects, [], 'the demo content is gone');
  assert.equal(json('settings.json').demo, undefined, 'and the record is no longer the demo');
  assert.equal(json('record-seed.json').contact.lastName, 'Testcase');
  assert.deepEqual(json('record-seed.json').engagements, [], 'no demo history stays in the private seed');
  assert.ok(!readFileSync(join(instance, 'record-seed.json'), 'utf8').includes('Northwind'));
  assert.equal(run('check').status, 0, 'a blank record passes the check');

  /* A position in a list inserts there; a section naming nothing is refused. */
  assert.equal(run('add', 'layout.home.1', '{"block":"text","text":"Hello"}').status, 0);
  assert.equal(json('layout.json').home[1].block, 'text');
  const nowhere = run('add', 'layout.home', '{"block":"bars","source":"nothing"}');
  assert.equal(nowhere.status, 1);
  assert.match(nowhere.out, /no collection "nothing"/);

  /* Every pack's definition and made-up person pass, and init takes its shape. */
  const names = [...run('packs').out.matchAll(/^([a-z]+): /gm)].map((match) => match[1]);
  assert.ok(names.length >= 2, 'there are packs to choose from');
  const mark = () => writeFileSync(join(instance, 'settings.json'), JSON.stringify({ ...json('settings.json'), demo: true }));
  for (const name of names) {
    mark();
    const preview = run('demo', name);
    assert.equal(preview.status, 0, preview.out);
    assert.equal(run('check').status, 0, `${name}: the demo passes the check`);
    assert.equal(json('settings.json').accessLinks, undefined, 'a preview offers no private area');
    const started = run('init', '--name', 'Rowan Testcase', '--email', 'rowan@example.net', '--pack', name);
    assert.equal(started.status, 0, started.out);
    assert.ok(Object.values(json('content.json').collections).every((c) => c.items.length === 0), 'init takes the shape, not the demo entries');
    assert.equal(run('check').status, 0, `${name}: a blank record of this field passes`);
  }
  assert.equal(run('demo', names[0]).status, 1, 'a preview never overwrites a real record');
  assert.match(run('check').out, /empty \(fine to leave\):.*projects/, 'and says what is still empty');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log('test-portfolio: ok');
