/**
 * Self-check for the CV score.
 *
 * The properties that matter: the score has to MOVE in the right direction
 * when the CV gets better or worse, and it must never invite the applicant to
 * claim something the record does not support.
 *
 *   node scripts/test-score.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

const { defaultContent } = await import('@profile/data/site');
const { defaultPrivateData } = await import('@profile/data/private-default');
const { buildBaselineCv } = await import('../src/lib/documents.ts');
const { scoreCv, advertTerms, REGIONS, regionById, selectSkills } = await import('../src/lib/score.ts');
const theme = await import('@profile/theme');

const clone = (v) => structuredClone(v);

/* The private record ships as a template of `[enter ... in the dashboard]`
   placeholders. A CV built straight from it is one the structure band correctly
   refuses, which is what the placeholder assertion below checks — but it is the
   wrong baseline for every other property here, so the fixture is filled in
   first and the unfilled case is constructed on purpose. */
const filledPrivate = JSON.parse(JSON.stringify(defaultPrivateData), (_key, value) =>
  typeof value === 'string' ? value.replace(/\[[^[\]]*enter[^[\]]*\]/gi, 'supplied') : value,
);

const record = JSON.stringify(defaultContent) + JSON.stringify(filledPrivate);

const advert = `Pastry Chef, patisserie and bakery section working to HACCP-2 records. Dough
lamination for croissants and viennoiserie. Allergen labelling and stock rotation,
oven logs for the RM60 deck oven. Ordering software V2.5 experience required.
Chocolate tempering to written recipe cards. Cleaning schedules and temperature
sheets. Weekend working, with early starts.`;

/* -- keyword extraction ---------------------------------------------------- */

const terms = advertTerms(advert).map((t) => t.term);

assert.ok(terms.includes('haccp-2'), 'regulatory codes survive tokenisation');
assert.ok(terms.includes('rm60'), 'equipment designations survive tokenisation');
assert.ok(!terms.includes('and') && !terms.includes('of'), 'stop words are dropped');
assert.ok(
  terms.every((t) => !/[.\-/+]$/.test(t)),
  'no term keeps a trailing full stop or hyphen',
);
assert.ok(terms.includes('v2.5'), 'a full stop inside a designation is not a sentence break');
assert.ok(
  !terms.some((t) => t === 'viennoiserie allergen' || t === 'required chocolate'),
  'word pairs never straddle a sentence boundary',
);
assert.ok(terms.includes('dough lamination'), 'a real phrase inside one clause survives');
assert.ok(terms.length <= 30, 'the term list stays reviewable');
assert.ok(
  advertTerms(advert)[0].weight >= advertTerms(advert)[advertTerms(advert).length - 1].weight,
  'terms come back ranked',
);

/* -- direction of travel --------------------------------------------------- */

const base = buildBaselineCv(defaultContent, filledPrivate, 'Pastry Chef');
const baseScore = scoreCv(base, advert, 'de', record);

assert.ok(baseScore.total > 0 && baseScore.total <= 100, 'the total is a percentage');
assert.equal(baseScore.bands.length, 5);
assert.ok(baseScore.pages >= 1);

// Strip the CV of everything a parser looks for: the score must fall hard.
const gutted = clone(base);
gutted.header = { ...gutted.header, email: '', phone: '', title: '', linkedin: '' };
gutted.summary = '';
gutted.certifications = [];
gutted.skills = [];
// Optional section: only some profiles have one, and "strip everything a
// parser looks for" has to include it or a projects-heavy CV keeps most of its
// evidence and the drop never lands.
if (gutted.projects) gutted.projects = [];
const guttedScore = scoreCv(gutted, advert, 'de', record);
const structureOf = (s) => s.bands.find((b) => b.id === 'structure');

assert.ok(guttedScore.total < baseScore.total - 10, 'losing the parseable fields costs real marks');
assert.ok(
  structureOf(guttedScore).score < structureOf(baseScore).score - 40,
  'and the structure band collapses rather than drifting',
);
assert.ok(
  structureOf(guttedScore).notes.some(
    (n) => n.severity === 'fix' && n.text === theme.scoring.noCertifications,
  ),
  "the empty qualifications section is called out as a fix, in this profile's own words",
);

for (const missing of ['email', 'phone']) {
  assert.ok(
    structureOf(guttedScore).notes.some((n) => n.severity === 'fix' && n.text.toLowerCase().includes(missing)),
    `the missing ${missing} is called out as a fix, not buried in the total`,
  );
}

// An unfilled record placeholder must be called out as a fix. It is a truthy
// string, so every "is this field present" check passes on it and the CV goes
// out reading "[enter your phone number in the dashboard]".
const unfilled = clone(base);
unfilled.header.phone = '[enter your phone number in the dashboard]';
assert.ok(
  structureOf(scoreCv(unfilled, advert, 'de', record)).notes.some(
    (n) => n.severity === 'fix' && /placeholder/i.test(n.text),
  ),
  'a template placeholder left in the document is a fix, not a pass',
);

assert.equal(
  structureOf(baseScore).notes.some((n) => /placeholder/i.test(n.text)),
  false,
  'a document with no placeholders in it is not accused of having one',
);

// Bullets that are noun lists score worse than bullets that lead with a verb
// and carry a number.
const weak = clone(base);
weak.experience[0].bullets = ['Responsibility for desserts.', 'Various tasks in the kitchen.'];
const strong = clone(base);
strong.experience[0].bullets = [
  'Prepared 120 covers across two services with no allergen mistakes.',
  'Reduced flour waste by 18 percent over 6 weeks of service.',
];
assert.ok(
  scoreCv(strong, advert, 'de', record).bands.find((b) => b.id === 'evidence').score >
    scoreCv(weak, advert, 'de', record).bands.find((b) => b.id === 'evidence').score,
  'verb-led, quantified bullets beat a duty list',
);

// Using the advert's own words raises the advert band.
const mirrored = clone(base);
mirrored.summary = `${base.summary} Dough lamination, allergen labelling and stock rotation to written recipe cards.`;
assert.ok(
  scoreCv(mirrored, advert, 'de', record).bands.find((b) => b.id === 'advert').score >=
    baseScore.bands.find((b) => b.id === 'advert').score,
  'mirroring the advert raises the advert band',
);

/* -- honesty --------------------------------------------------------------- */

// "Free marks" must be things the record actually supports; anything else is a
// gap, and a gap must never be suggested as a keyword to add.
const withRecord = scoreCv(base, advert, 'de', record);
const recordHay = record.toLowerCase();
for (const term of withRecord.missing) {
  assert.ok(
    term.split(' ').every((word) => recordHay.includes(word)),
    `"${term}" is offered as a free mark, so the record must support it`,
  );
}
assert.ok(withRecord.gaps.length > 0, 'an advert asking for things you lack produces gaps');
assert.equal(
  withRecord.missing.some((t) => withRecord.gaps.includes(t)),
  false,
  'no term is both a free mark and a gap',
);

// A phrase whose every word is already in the CV is not something the
// applicant lacks, so it must not be reported as a gap.
const matchedWords = new Set(withRecord.matched.flatMap((t) => t.split(' ')));
assert.ok(
  withRecord.gaps.every((term) => term.split(' ').some((word) => !matchedWords.has(word))),
  'no gap is made up entirely of words the CV already uses',
);

// With no record supplied, nothing can be verified, so nothing is a free mark.
assert.deepEqual(scoreCv(base, advert, 'de', '').missing, [], 'no record means no suggestions to add');

/* -- claiming what the record cannot back up ------------------------------- */

/* The property this whole file exists for, asserted against the CV rather than
   the advice: a document may not quietly claim a qualification the record has
   never heard of. A tailoring model handed an advert WILL absorb its vocabulary
   and claim it as experience. Without this the band would count such a term as a
   match and pay marks for it. */
const invented = 'zorbling';
assert.ok(!record.toLowerCase().includes(invented), 'the fixture term must be absent from the record');

/* The CV echoes the advert's phrase exactly, which is what a tailoring model
   does and what an ATS matches on. */
const boastful = clone(base);
boastful.summary = `${base.summary} ${invented} certification held since 2019.`;

const boasted = scoreCv(boastful, `${advert}\n${invented} certification required.`, 'de', record);
assert.ok(
  boasted.unsupported.some((term) => term.includes(invented)),
  'a term the CV claims and the record cannot evidence is reported as unsupported',
);
assert.ok(
  boasted.bands
    .find((b) => b.id === 'advert')
    .notes.some((n) => n.severity === 'fix' && n.text.includes(invented)),
  'and it is raised as a fix, not buried in a list',
);

// Every unsupported term is, by definition, one the CV uses: it is a claim
// being made, not a gap being left.
for (const term of boasted.unsupported) {
  assert.ok(boasted.matched.includes(term), `"${term}" is claimed by the CV, so it is also matched`);
  assert.ok(!boasted.gaps.includes(term), `"${term}" is a claim, not a gap`);
}

// Nothing to check against means no accusations.
assert.deepEqual(
  scoreCv(boastful, advert, 'de', '').unsupported,
  [],
  'with no record supplied, no claim can be called unsupported',
);

// The honest CV makes no unsupported claim at all.
assert.deepEqual(withRecord.unsupported, [], 'the baseline CV claims nothing the record lacks');

/* -- no advert ------------------------------------------------------------- */

const untargeted = scoreCv(base, '', 'de', record);
assert.ok(untargeted.total > 0, 'a CV with no advert is still scored on its own merits');
assert.equal(
  untargeted.bands.find((b) => b.id === 'advert').score,
  0,
  'the advert band reads zero when there is no advert',
);
assert.ok(
  untargeted.total > scoreCv(base, advert, 'de', record).bands.find((b) => b.id === 'advert').score,
  'but the empty advert band is excluded from the total rather than dragging it down',
);

/* -- regions --------------------------------------------------------------- */

// Checked by id rather than a magic count: a region added or removed should
// not silently desync this file from the one it is testing.
const regionIds = REGIONS.map((r) => r.id);
assert.equal(new Set(regionIds).size, regionIds.length, 'region ids are unique');
for (const id of ['de', 'uk', 'us', 'cn', 'intl']) {
  assert.ok(regionIds.includes(id), `REGIONS is missing the expected '${id}' market`);
}
assert.equal(regionById('xx'), REGIONS[0], 'an unknown region falls back rather than throwing');

// The same CV is judged differently by market: a two-page CV is normal in
// Germany and too long for the US.
//
// The document has to sit BETWEEN the two page limits for the difference to
// show, so it is grown one entry at a time until it does rather than tripled
// blindly — a CV long enough to bottom out both regions scores zero in each
// and proves nothing. Some baselines are much longer than others.
const lengthAt = (doc, id) => scoreCv(doc, advert, id, record).bands.find((b) => b.id === 'length').score;

let straddles = clone(base);
for (let i = 0; i < 12 && !(lengthAt(straddles, 'us') < lengthAt(straddles, 'de')); i += 1) {
  straddles = clone(straddles);
  straddles.experience = [...straddles.experience, base.experience[0]];
}

assert.ok(
  lengthAt(straddles, 'us') < lengthAt(straddles, 'de'),
  'the US page limit is stricter than the German one',
);

// Germany reads the languages section, so a CV aimed at it is marked down for
// saying nothing about German and recovers those marks the moment it does.
//
// The pair is built here rather than taken from the fixture: which languages
// a record lists varies, and a self-check
// that breaks when somebody edits their own languages section is testing the
// content rather than the scorer.
const regionOf = (doc, id) => scoreCv(doc, advert, id, record).bands.find((b) => b.id === 'region');

const withoutGerman = clone(base);
withoutGerman.languages = base.languages.filter((line) => !/german|deutsch/i.test(line));

const withGerman = clone(base);
withGerman.languages = [...withoutGerman.languages, 'German — A2, in progress'];

assert.ok(
  regionOf(withoutGerman, 'de').notes.some((n) => /german level/i.test(n.text)),
  'a CV for the German market with no German level is told so',
);
assert.ok(
  regionOf(withGerman, 'de').score > regionOf(withoutGerman, 'de').score,
  'stating a German level recovers those marks',
);
assert.equal(
  regionOf(withGerman, 'uk').score,
  regionOf(withoutGerman, 'uk').score,
  'and it is not scored at all in a market that does not read it',
);

// Personal details are flagged wherever they appear.
const personal = clone(base);
personal.additional = [...personal.additional, { label: 'Date of birth', value: '1 January 1990' }];
const flagged = scoreCv(personal, advert, 'de', record)
  .bands.find((b) => b.id === 'region')
  .notes.some((n) => n.severity === 'fix' && /personal details/i.test(n.text));
assert.ok(flagged, 'a date of birth is flagged for removal');

/* But the check reads the label, not any word that could be a value. Technical
   prose is full of "single", and matching it accused every author of a single
   endpoint or a single point of failure of putting their marital status on
   their CV. */
const technical = clone(base);
technical.experience[0].bullets = [
  'Served every branch from a single endpoint.',
  'Removed the single point of failure in the booking service.',
];
assert.equal(
  scoreCv(technical, advert, 'de', record)
    .bands.find((b) => b.id === 'region')
    .notes.some((n) => /personal details/i.test(n.text)),
  false,
  '"a single endpoint" is not a marital status',
);

/* The same mistake one word along: `photograph` unbounded also matches
   "photographed", "photographs", "photographer" and "photography". Only the
   label a person actually writes may trip it. */
const imaging = clone(base);
imaging.experience[0].bullets = [
  'Wrote captions for items as they were photographed.',
  'Booked a photographer for the product catalogue.',
];
assert.equal(
  scoreCv(imaging, advert, 'de', record)
    .bands.find((b) => b.id === 'region')
    .notes.some((n) => /personal details/i.test(n.text)),
  false,
  'work that is about photographs is not a photo on the CV',
);

const labelled = clone(base);
labelled.experience[0].bullets = ['Photograph: attached, see page two.'];
assert.ok(
  scoreCv(labelled, advert, 'de', record)
    .bands.find((b) => b.id === 'region')
    .notes.some((n) => /personal details/i.test(n.text)),
  'but an actual photograph label is still caught',
);

/* -- selecting the skills worth printing ---------------------------------- */

/* The record is an inventory and the CV is an argument. A long skills list
   is printed unchanged, because a model returns the array it was given however
   the prompt is worded. */
{
  const advert = 'Hands-on software development experience with Java or Kotlin and Spring. Experience with Docker and Kubernetes.';

  const groups = [
    { label: 'Languages', items: ['Python', 'Java', 'C', 'Ruby', 'PHP', 'Scala', 'Swift', 'Elixir', 'Kotlin', 'Dart', 'C#', 'Go'] },
    { label: 'Short', items: ['Docker', 'Jenkins'] },
  ];

  const picked = selectSkills(groups, advert, 8);
  const languages = picked.find((g) => g.label === 'Languages').items;

  assert.equal(languages.length, 8, 'a long group is cut to the cap');

  /* Kotlin is written ninth in the record and the advert asks for it by name, so
     it survives a cut that ends at eight. This is the whole point: the trim must
     not lose the item the advert came for. */
  assert.ok(languages.includes('Kotlin'), 'a skill the advert names survives the cut from deep in the list');
  assert.ok(languages.includes('Java'), 'and so does one it names at the front');
  assert.ok(!languages.includes('Go'), 'while an unasked-for tail is dropped');

  /* Order is evidence about depth and the advert does not have it. Naming Kotlin
     protects it from the cut; it does not promote it over Python or Java. */
  const order = ['Python', 'Java', 'C', 'Ruby', 'PHP', 'Scala', 'Swift', 'Kotlin'];
  assert.deepEqual(languages, order, 'what survives keeps the record order, it is not re-sorted by the advert');

  /* A group already inside the cap is untouched, including one the advert never
     mentions: silence is not a judgement. */
  assert.deepEqual(
    picked.find((g) => g.label === 'Short').items,
    ['Docker', 'Jenkins'],
    'a group within the cap is left exactly as the record wrote it',
  );
}

console.log('score: all checks passed');
