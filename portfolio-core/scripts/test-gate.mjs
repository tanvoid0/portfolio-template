/**
 * Self-check for the send gate and the dates a status change implies.
 *
 * The property: a row cannot be declared `applied` while a document carries a
 * blocking finding or has not been read back, and a row that does become
 * `applied` gets a date to be chased on.
 *
 *   node scripts/test-gate.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

const { sendGate } = await import('../src/lib/critique.ts');
const { transitionDates } = await import('../src/lib/documents.ts');

const finding = (blocking, where = 'summary') => ({ kind: blocking ? 'unsupported' : 'cost', blocking, where, problem: 'p', fix: 'f' });
const critique = (...findings) => ({ findings, reasoned: true, at: '2026-09-01T00:00:00.000Z' });

/* -- the gate -------------------------------------------------------------- */

assert.deepEqual(sendGate({ cv: null, letter: null }), { ok: true }, 'nothing to send is not stopped');
assert.deepEqual(sendGate({ cv: {}, critique: { cv: critique() } }), { ok: true }, 'a clean read back passes');
assert.deepEqual(sendGate({ cv: {}, critique: { cv: critique(finding(false)) } }), { ok: true }, 'a non-blocking finding only sorts');

let refused = sendGate({ cv: {}, critique: { cv: critique(finding(true, 'header')) } });
assert.equal(refused.ok, false, 'a blocking finding stops the send');
assert.match(refused.reasons[0], /^The CV, header:/);

refused = sendGate({ cv: {}, letter: {} , critique: { cv: critique() } });
assert.equal(refused.ok, false, 'a document never read back stops the send');
assert.match(refused.reasons[0], /^The letter has not been read back/);

refused = sendGate({ cv: {}, letter: {}, critique: { cv: critique(finding(true), finding(true)), letter: critique(finding(true)) } });
assert.equal(refused.reasons.length, 3, 'every blocking finding is named, across both documents');

/* -- the dates ------------------------------------------------------------- */

const now = new Date('2026-09-12T10:00:00.000Z');

let dates = transitionDates({ status: 'draft' }, { status: 'applied' }, now);
assert.equal(dates.appliedAt, '2026-09-12', 'reaching applied stamps the day');
assert.equal(dates.followUpAt, '2026-09-26', 'and a chase a fortnight out');

dates = transitionDates({ status: 'applied', appliedAt: '2026-09-01', followUpAt: '2026-09-15' }, { status: 'interview', appliedAt: '2026-09-01', followUpAt: '2026-09-15' }, now);
assert.equal(dates.appliedAt, '2026-09-01', 'appliedAt is never moved');
assert.equal(dates.followUpAt, '2026-09-14', 'an interview is chased in two days');

dates = transitionDates({ status: 'applied', followUpAt: '2026-09-15' }, { status: 'interview', followUpAt: '2026-10-01' }, now);
assert.equal(dates.followUpAt, '2026-10-01', 'a date the caller set on the same save wins');

dates = transitionDates({ status: 'applied', appliedAt: '2026-09-01', followUpAt: '2026-09-15' }, { status: 'applied', appliedAt: '2026-09-01', followUpAt: '2026-09-15' }, now);
assert.deepEqual(dates, { appliedAt: '2026-09-01', followUpAt: '2026-09-15' }, 'no transition, nothing touched');

dates = transitionDates({ status: 'applied', appliedAt: '2026-09-01', followUpAt: '2026-09-15' }, { status: 'rejected', appliedAt: '2026-09-01', followUpAt: '2026-09-15' }, now);
assert.equal(dates.followUpAt, '2026-09-15', 'a status with no chase keeps the date it had');

dates = transitionDates(undefined, { status: 'applied' }, now);
assert.equal(dates.appliedAt, '2026-09-12', 'a new row created already applied is stamped too');

/* -- which summary leads --------------------------------------------------- */

const theme = await import('@profile/theme');
const { defaultContent } = await import('@profile/data/site');
const { buildBaselineCv } = await import('@profile/cv');

if (theme.variants && defaultContent.profile.summaries) {
  const { variants } = theme;
  const keys = Object.keys(defaultContent.profile.summaries);
  assert.ok(keys.includes(variants.fallback), 'the fallback names a summary the record holds');
  for (const key of Object.keys(variants.labels)) assert.ok(keys.includes(key), `label ${key} names a summary the record holds`);

  const indoorAd = 'Venue Coordinator. Programme and hires for a small theatre. We hold one outdoor day each summer.';
  const outdoorAd = 'Events Lead, Festivals. Plan outdoor festivals: marquees, traders, stallholders and crowds.';
  assert.equal(variants.pick(indoorAd, 'Venue Coordinator'), 'general', 'one outdoor day is still a venue advert');
  assert.equal(variants.pick(outdoorAd, 'Events Lead, Festivals'), 'outdoor', 'a festival advert leads with outdoor work');
  assert.equal(variants.pick(outdoorAd, 'Events Coordinator'), 'outdoor', 'and so does one whose body is about it under a plain title');

  for (const key of keys) {
    const words = String(defaultContent.profile.summaries[key]).split(/\s+/).length;
    assert.ok(words >= 40 && words <= 130, `summary ${key} is ${words} words; the structure check wants 40 to 130`);
    assert.doesNotMatch(String(defaultContent.profile.summaries[key]), /[–—]/, `summary ${key} carries no dash`);
  }

  const general = buildBaselineCv(defaultContent, null);
  const aimed = buildBaselineCv(defaultContent, null, 'Events Coordinator');
  assert.ok(general.additional.some((row) => row.label === 'Availability'), 'the general CV says what it is open to');
  assert.ok(!aimed.additional.some((row) => row.label === 'Availability'), 'a CV aimed at one role does not');
}

console.log('test-gate: ok');
