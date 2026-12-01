/**
 * Self-check for the training capture: the masker, the predicates, the leak
 * scan and the export split.
 *
 * These are the four places where a mistake is silent and expensive. A dataset
 * becomes weights nobody can edit afterwards, so "the masker missed a field"
 * and "human rows leaked into the training split" are both discovered months
 * later, in a model, if they are not caught here.
 *
 * What is deliberately asserted, and would be easy to get wrong:
 *
 *  - masking is not cosmetic: the number written `07700 900123` in the record
 *    and `+44 7700 900123` on a page is the same number and both must go.
 *  - the city is NOT masked. Masking it would delete the location signal the
 *    screener is being trained to read.
 *  - "no sponsorship required" contains the word "sponsorship", and reading it
 *    as needing one is the single most likely bug in the predicates.
 *  - human-corrected rows never reach the training split. They are the only
 *    rows known to be right, which is why they are the eval set.
 *
 *   node scripts/test-training.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

register('./ts-resolve.mjs', import.meta.url);

process.chdir(await mkdtemp(join(tmpdir(), 'training-check-')));
process.env.SESSION_SECRET = 'test-secret-not-used-anywhere-real';

const {
  CONTACT_SENSITIVITY,
  PLACEHOLDER,
  maskText,
  maskDeep,
  maskedContact,
  findLiterals,
  predicatesFor,
  salaryFloor,
  salaryPredicate,
} = await import('../src/lib/masking.ts');

const { selectForExport, split, toChatExample, toJsonl } = await import('../src/lib/decision-events.ts');

/** A record with the shapes that actually cause trouble, not the seeded one. */
const priv = {
  contact: {
    firstName: 'Alex',
    lastName: 'Sample',
    fullName: 'Alex Sample',
    phone: '07700 900123',
    email: 'someone@example.co.uk',
    addressLine: '14 Made Up Street',
    postalCode: 'LS1 1AA',
    city: 'Leeds',
    country: 'United Kingdom',
    dateOfBirth: '1990-01-01',
    nationality: 'British',
    workAuthorisation: 'Authorised to work in the United Kingdom, no sponsorship required',
    permitDetail: '',
    noticePeriod: 'One month',
    earliestStart: '',
    salaryExpectation: '£31,000 - £37,000',
    remotePreference: 'Remote or hybrid',
    commutableTo: 'Leeds and nearby towns',
    linkedin: 'https://www.linkedin.com/in/someone',
    github: 'https://github.com/someone',
    website: '',
  },
};

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${name}: ${error.message}`);
  }
};

check('every private contact field is classified', () => {
  for (const field of Object.keys(priv.contact)) {
    assert.ok(
      CONTACT_SENSITIVITY[field],
      `${field} has no sensitivity class — add one in lib/masking.ts before it reaches a dataset`,
    );
  }
});

/* `replacements` skips an identity field that has no token, so a class without
   a placeholder scrubs nothing at all — and the L3 re-scan, reading the same
   table, does not notice either. The type system cannot catch this: PLACEHOLDER
   is a plain string map. This assertion is what does. */
check('every identity field has a placeholder to be replaced by', () => {
  for (const [field, sensitivity] of Object.entries(CONTACT_SENSITIVITY)) {
    if (sensitivity !== 'identity') continue;
    assert.ok(
      PLACEHOLDER[field],
      `${field} is classified identity but has no PLACEHOLDER entry, so maskText leaves it verbatim`,
    );
  }
});

check('identity values are replaced with placeholders', () => {
  const text =
    'Contact Alex Sample on 07700 900123 or someone@example.co.uk, at 14 Made Up Street, LS1 1AA.';
  const masked = maskText(text, priv);
  for (const leaked of ['Alex', 'Sample', '900123', 'example.co.uk', 'Made Up Street', 'LS1 1AA']) {
    assert.ok(!masked.includes(leaked), `"${leaked}" survived: ${masked}`);
  }
  assert.ok(masked.includes('{{NAME}}') && masked.includes('{{PHONE}}') && masked.includes('{{EMAIL}}'), masked);
});

check('a phone number is masked in a spelling the record does not hold', () => {
  // The record says "07700 900123". A page says any of these.
  for (const written of ['+44 7700 900123', '07700900123', '(07700) 900-123']) {
    const masked = maskText(`Call ${written} today`, priv);
    assert.ok(!/900.?123/.test(masked), `${written} survived as ${masked}`);
  }
});

check('the public fields are left alone', () => {
  const advert = 'Pastry chef in Leeds, United Kingdom. Hybrid, two days on site.';
  assert.equal(maskText(advert, priv), advert);
});

check('masking reaches into nested output', () => {
  const fit = {
    verdict: 'Strong match for Alex Sample.',
    requirements: [{ requirement: 'Java', evidence: 'Reachable from Leeds; contact someone@example.co.uk' }],
  };
  const masked = maskDeep(fit, priv);
  assert.ok(masked.verdict.includes('{{NAME}}'), masked.verdict);
  assert.ok(masked.requirements[0].evidence.includes('{{EMAIL}}'), masked.requirements[0].evidence);
  // …without flattening the structure or losing the public word.
  assert.ok(masked.requirements[0].evidence.includes('Leeds'));
  assert.equal(masked.requirements[0].requirement, 'Java');
});

check('the masked contact holds no private value at all', () => {
  const contact = maskedContact(priv);
  const serialised = JSON.stringify(contact);
  for (const leaked of ['Alex', '900123', 'example.co.uk', '55,000', 'One month', 'no sponsorship']) {
    assert.ok(!serialised.includes(leaked), `${leaked} in ${serialised}`);
  }
  // Predicate fields are absent rather than blank: an empty string in a slot
  // the model reads teaches it the field is usually empty.
  assert.equal('salaryExpectation' in contact, false);
  assert.equal('workAuthorisation' in contact, false);
  assert.equal(contact.city, 'Leeds');
  assert.equal(contact.email, '{{EMAIL}}');
});

check('the salary floor is read from prose', () => {
  assert.equal(salaryFloor('£31,000 - £37,000'), 31000);
  assert.equal(salaryFloor('31k'), 31000);
  assert.equal(salaryFloor('60'), 60000);
  assert.equal(salaryFloor('[enter in the dashboard]'), null);
  assert.equal(salaryFloor(''), null);
});

check('salary is compared on the top of the advert range', () => {
  // Negotiable, not a refusal: the advert can reach the floor.
  assert.equal(salaryPredicate({ salaryMin: 45000, salaryMax: 65000 }, 60000), 'meets');
  assert.equal(salaryPredicate({ salaryMin: 30000, salaryMax: 40000 }, 60000), 'below');
  assert.equal(salaryPredicate({ salaryMin: null, salaryMax: null }, 60000), 'unstated');
  assert.equal(salaryPredicate({ salaryMin: 90000, salaryMax: null }, null), 'unstated');
});

check('"no sponsorship required" does not read as needing sponsorship', () => {
  assert.equal(predicatesFor(priv, {}).rightToWork, 'authorised');

  const sponsored = { contact: { ...priv.contact, workAuthorisation: 'Visa sponsorship required' } };
  assert.equal(predicatesFor(sponsored, {}).rightToWork, 'needs_sponsorship');

  const silent = { contact: { ...priv.contact, workAuthorisation: '', permitDetail: '' } };
  assert.equal(predicatesFor(silent, {}).rightToWork, 'unstated');
});

check('notice and location come back as closed enumerations', () => {
  const p = predicatesFor(priv, { location: 'Leeds', salaryMin: 60000, salaryMax: 70000 });
  assert.equal(p.notice, 'up_to_1_month');
  assert.equal(p.location, 'reachable');
  assert.equal(p.salary, 'meets');

  assert.equal(predicatesFor(priv, { location: 'Aberdeen' }).location, 'out_of_reach');
  assert.equal(predicatesFor(priv, {}).location, 'unstated');
  const long = { contact: { ...priv.contact, noticePeriod: 'Three months' } };
  assert.equal(predicatesFor(long, {}).notice, 'over_1_month');
});

check('the leak scan finds what the masker missed, and quotes nothing', () => {
  const clean = { input: { advert: maskText('Call Alex Sample', priv) }, output: {} };
  assert.deepEqual(findLiterals(clean, priv), []);

  const leaked = { input: { advert: 'Call Alex Sample on 07700 900123' }, output: {} };
  const found = findLiterals(leaked, priv);
  assert.ok(found.length >= 2, JSON.stringify(found));
  const report = JSON.stringify(found);
  assert.ok(!report.includes('Alex') && !report.includes('900123'), `report quoted the value: ${report}`);
  assert.ok(found.every((f) => f.at.startsWith('$.input')), report);
});

/* ---------------------------------------------------------------------- */

const event = (task, kind, version = 'fit.v1') => ({
  id: `${task}-${kind}`,
  task,
  version,
  input: { advert: 'advert', contact: { city: 'Leeds' }, predicates: { rightToWork: 'authorised', notice: 'up_to_1_month', salary: 'meets', location: 'reachable' } },
  output: { score: 80 },
  actor: { kind, id: 'x' },
  createdAt: '2000-01-01T00:00:00.000Z',
});

check('human rows are the eval set and never the training set', () => {
  const rows = [
    event('scoring', 'model'),
    event('scoring', 'human'),
    event('scoring', 'local'),
    event('scoring', 'heuristic'),
  ];
  assert.deepEqual(rows.map(split), ['train', 'eval', 'neither', 'neither']);

  const train = selectForExport(rows, { task: 'scoring', split: 'train' });
  assert.equal(train.length, 1);
  assert.equal(train[0].actor.kind, 'model');

  const evalSet = selectForExport(rows, { task: 'scoring', split: 'eval' });
  assert.equal(evalSet.length, 1);
  assert.equal(evalSet[0].actor.kind, 'human');

  // A local model's own answers reach neither, whatever is asked for: a model
  // trained on its own output drifts.
  assert.equal(selectForExport(rows, { split: 'all' }).length, 2);
});

check('a schema version filters the corpus', () => {
  const rows = [event('scoring', 'model', 'fit.v1'), event('scoring', 'model', 'fit.v2')];
  assert.equal(selectForExport(rows, { version: 'fit.v2' }).length, 1);
  assert.equal(selectForExport(rows, {}).length, 2);
});

check('an exported row is the chat JSONL a training service ingests', () => {
  const line = toChatExample(event('screening', 'model'));
  assert.equal(line.messages.length, 3);
  assert.deepEqual(
    line.messages.map((m) => m.role),
    ['system', 'user', 'assistant'],
  );
  // The dataset builder parses messages[0].content as JSON and validates it against
  // the project's input schema, so it has to BE JSON.
  const user = JSON.parse(line.messages[1].content);
  assert.equal(user.predicates.salary, 'meets');
  JSON.parse(line.messages[2].content);

  const jsonl = toJsonl([event('screening', 'model'), event('screening', 'model')]);
  assert.equal(jsonl.trimEnd().split('\n').length, 2);
  assert.ok(jsonl.endsWith('\n'));
  assert.equal(toJsonl([]), '');
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall training checks passed');
process.exit(failures ? 1 : 0);
