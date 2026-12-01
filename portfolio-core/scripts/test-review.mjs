/**
 * Self-check for the suggested-changes review.
 *
 * The property that matters: whatever the model returns, the applicant's final
 * document is exactly the baseline plus the changes they actually kept. Keep
 * none and you have your record back verbatim; keep all and you have the
 * tailored document; amend one and that wording is what ships.
 *
 *   node scripts/test-review.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

const { defaultContent } = await import('@profile/data/site');
const { defaultPrivateData } = await import('@profile/data/private-default');
const { buildBaselineCv, buildBaselineLetter } = await import('../src/lib/documents.ts');
const { diffDocuments, applyChanges, reviewFields } = await import('../src/lib/review.ts');

const clone = (v) => structuredClone(v);

/* -- CV -------------------------------------------------------------------- */

const baseline = buildBaselineCv(defaultContent, defaultPrivateData, 'Pastry Cook');

const tailored = clone(baseline);
tailored.header.title = 'Head Gardener';
tailored.summary = 'Tailored summary aimed at this advert.';
tailored.experience[0].bullets = ['Reordered bullet one.', 'Reordered bullet two.'];
tailored.skills = [{ label: 'Pastry', items: ['lamination', 'tempering'] }];

assert.deepEqual(diffDocuments(baseline, baseline), [], 'an unchanged document suggests nothing');

const changes = diffDocuments(baseline, tailored);
const ids = changes.map((c) => c.id);

assert.deepEqual(
  ids.sort(),
  ['experience.0.bullets', 'header.title', 'skills', 'summary'],
  'every changed field is offered, and only those',
);
assert.equal(changes.find((c) => c.id === 'summary').before, baseline.summary);
assert.equal(changes.find((c) => c.id === 'summary').after, tailored.summary);

// Discard everything -> the record, untouched.
assert.deepEqual(applyChanges(baseline, tailored, {}), baseline, 'keeping nothing restores the baseline exactly');

// Keep everything -> the tailored document, field for field.
const keptAll = applyChanges(
  baseline,
  tailored,
  Object.fromEntries(changes.map((c) => [c.id, c.after])),
);
assert.equal(keptAll.header.title, tailored.header.title);
assert.equal(keptAll.summary, tailored.summary);
assert.deepEqual(keptAll.experience[0].bullets, tailored.experience[0].bullets);
assert.deepEqual(keptAll.skills, tailored.skills, 'skills survive the text round trip');

// Keep one, discard the rest.
const partial = applyChanges(baseline, tailored, { summary: tailored.summary });
assert.equal(partial.summary, tailored.summary);
assert.equal(partial.header.title, baseline.header.title, 'a discarded change leaves the record wording');
assert.deepEqual(partial.experience[0].bullets, baseline.experience[0].bullets);

// Amend before keeping.
const amended = applyChanges(baseline, tailored, {
  summary: 'My own wording.',
  'experience.0.bullets': 'Only this bullet.\n  \nAnd this one.',
});
assert.equal(amended.summary, 'My own wording.');
assert.deepEqual(amended.experience[0].bullets, ['Only this bullet.', 'And this one.'], 'blank lines are dropped');

// A model that reorders employers must not move bullets onto the wrong job.
if (baseline.experience.length > 1) {
  const shuffled = clone(baseline);
  shuffled.experience.reverse();
  shuffled.experience[0].bullets = ['Bullet for the last employer.'];

  const moved = diffDocuments(baseline, shuffled).filter((c) => c.id.startsWith('experience.'));
  assert.equal(moved.length, 1, 'reordering alone is not a change; only the rewritten bullets are');
  assert.equal(
    moved[0].label.includes(baseline.experience[baseline.experience.length - 1].company),
    true,
    'the change is attributed to the employer it belongs to',
  );
}

/* -- letter ---------------------------------------------------------------- */

const letter = buildBaselineLetter(defaultContent, defaultPrivateData, {
  company: 'Beispiel Bakery',
  role: 'Pastry Chef',
  today: '2026-07-28',
});

const letterTailored = clone(letter);
letterTailored.subject = 'Application for Pastry Chef (ref PST-2201)';
letterTailored.paragraphs = [...letter.paragraphs.slice(0, 3), 'A fifth paragraph the model added.', 'And a sixth.'];

const letterChanges = diffDocuments(letter, letterTailored);
assert.ok(
  letterChanges.some((c) => c.id === 'subject'),
  'the subject line is reviewable',
);
assert.ok(
  letterChanges.some((c) => c.id === `paragraphs.${letter.paragraphs.length}`),
  'a paragraph the model added is offered rather than dropped',
);

const letterPartial = applyChanges(letter, letterTailored, { subject: letterTailored.subject });
assert.equal(letterPartial.subject, letterTailored.subject);
assert.deepEqual(letterPartial.paragraphs, letter.paragraphs, 'discarded extra paragraphs leave no gaps');
assert.ok(
  letterPartial.paragraphs.every(Boolean),
  'the paragraph array never contains holes',
);

/* -- the adversarial read -------------------------------------------------- */

/* The other kind of review, and the one that exists because a writer cannot mark
   its own homework. `generate.ts` forbids introducing an unsupported claim, then
   checks its own output for one, and a document can still claim something with
   nothing behind it.
   What is under test is the half that involves no model at all, because that is
   the half that must never be wrong. */

/** The document with two dashes in it, shared with the route checks below. */
let flawed;

{
  const { dashAsPunctuation, mechanicalFindings, coerceFindings, critiquePrompt, blocking, rank, reviewNotes } = await import(
    '../src/lib/critique.ts'
  );

  /* -- the dash, which is why the mechanical pass runs field by field ------- */

  assert.equal(
    dashAsPunctuation('Built a platform — everything derives from one record.'),
    true,
    'an em dash between clauses',
  );
  assert.equal(dashAsPunctuation('Java, Spring – and Kafka.'), true, 'and an en dash used the same way');

  /* The false positive that would have made this worthless. A period is written
     with an en dash by `documents.ts` itself, so flagging ranges would put a
     finding on every document ever generated, which is the fastest way to teach
     somebody to stop reading a findings list. */
  assert.equal(dashAsPunctuation('2024 – present'), false, 'a period is a range, not punctuation');
  assert.equal(dashAsPunctuation('2021–2023'), false, 'with or without the spaces');
  assert.equal(dashAsPunctuation('Mar 2021 — Present'), false, 'and whatever case the profile wrote it in');
  /* An education period reads "Jan 2000 – Dec 2000", so a month name sits between the dash and the year,
     and a rule wanting a digit immediately after put a finding on every one. */
  assert.equal(dashAsPunctuation('Jan 2000 – Dec 2000'), false, 'a month-name range is still a range');
  assert.equal(dashAsPunctuation('Jan 2001 – Dec 2001'), false);

  /* The finding it gives up to buy that, stated so nobody is surprised by it.
     A number, a dash and another number is read as a range even when it was
     punctuation. One missed sentence beats a finding on every date. */
  assert.equal(dashAsPunctuation('Version 2 — 30% faster'), false, 'and the known cost of the same rule');
  assert.equal(
    dashAsPunctuation('baked 30 loaves before opening — and 12 more after'),
    true,
    'but a dash after a word is punctuation however many numbers surround it',
  );

  assert.equal(dashAsPunctuation('event-driven, read-only, one-time'), false, 'a hyphen is a word, never punctuation');
  assert.equal(dashAsPunctuation('Nothing here at all.'), false);

  /* -- what it finds on a real document ------------------------------------ */

  /* Built from the profile's own baseline with every dash taken out, rather than
     from the baseline as it stands. A stored record may well
     contain em dashes, which is the whole reason this check exists. Asserting
     "the profile is clean" would be asserting something that is not this module's
     to guarantee, and it would fail for the right reason in the wrong place. */
  const scrubbed = clone(baseline);
  for (const field of reviewFields(scrubbed, scrubbed)) {
    field.write(scrubbed, field.read(scrubbed).replace(/\s*[—–]\s*/g, ', '));
  }

  assert.deepEqual(
    mechanicalFindings(scrubbed),
    [],
    'a document with nothing wrong produces no findings, not a summary',
  );

  flawed = clone(scrubbed);
  flawed.summary = 'Backend engineer — eight years of it — shipping services.';
  flawed.certifications = [{ title: 'Forklift licence', issuer: 'Example Training Ltd', date: '2001–2003' }];

  const found = mechanicalFindings(flawed, ['tdd', 'ddd']);

  assert.equal(found.filter((f) => f.kind === 'unsupported').length, 2, 'every unsupported claim is its own finding');
  assert.ok(
    found.every((f) => f.blocking),
    'both kinds stop a document going out: an untrue claim, and the plainest signal a model wrote it',
  );
  assert.ok(
    found.some((f) => f.kind === 'unsupported' && f.problem.includes('tdd')),
    'and a finding names the claim rather than counting them',
  );

  const dashes = found.filter((f) => f.kind === 'dash');
  assert.equal(dashes.length, 1, 'the hyphen and the date range are not dashes used as punctuation');
  assert.equal(dashes[0].where, 'summary', 'a finding is addressable by the field it is in');
  assert.ok(
    diffDocuments(flawed, clone(flawed)).length === 0 &&
      reviewFields(flawed, flawed).some((f) => f.id === dashes[0].where),
    'and that id is one the change-review screen already edits by, not a name invented here',
  );
  assert.ok(dashes[0].problem.includes('eight years'), 'the sentence is quoted, so it can be found without hunting');
  assert.ok(!/[—–]/.test(dashes[0].fix), 'and the advice against dashes does not contain one');

  /* Nothing here rewrites. That is the whole separation: the reviewer says what a
     fix has to achieve and somebody else writes the sentence. */
  assert.ok(
    found.every((f) => f.fix && f.problem),
    'every finding carries both what is wrong and what a fix must achieve',
  );

  /* -- the model's half, which is the half that can be wrong ---------------- */

  const coerced = coerceFindings({
    findings: [
      { kind: 'missed', where: 'summary', problem: 'Kubernetes is evidenced and never mentioned.', fix: 'Name it.' },
      { kind: 'dash', where: 'summary', problem: 'A dash.', fix: 'Remove it.' },
      { kind: 'nonsense', where: 'summary', problem: 'Reads flat.', fix: 'Lead with the outcome.' },
      { kind: 'unsupported', where: '', problem: 'Implies leading a team of forty.', fix: 'State the real number.' },
      { kind: 'cost', problem: '', fix: 'Nothing to say.' },
    ],
  });

  assert.equal(coerced.length, 4, 'a finding with no problem in it is not a finding');
  assert.equal(coerced[0].kind, 'missed');
  /* A character is decided by a regular expression that cannot be wrong about it.
     Asking a model for a second opinion on one is only a chance to disagree. */
  assert.equal(coerced[1].kind, 'cost', 'the model does not get to raise a dash finding');
  assert.equal(coerced[2].kind, 'cost', 'nor does an unrecognised kind become a blocking one');
  assert.equal(coerced[3].where, 'document', 'a finding with nowhere still has somewhere');

  /* `blocking` is derived from the kind and never read from the answer: a model
     writing "blocking": true on a stylistic note would otherwise stop a document
     going out for a reason nobody can see. */
  assert.deepEqual(
    coerced.map((f) => f.blocking),
    [false, false, false, true],
    'blocking follows the kind, and only the two kinds that earn it',
  );
  assert.equal(
    coerceFindings({ findings: [{ kind: 'cost', problem: 'x', fix: 'y', blocking: true }] })[0].blocking,
    false,
    'and a model claiming its finding is blocking is not asked',
  );

  assert.deepEqual(coerceFindings(null), [], 'no answer is no findings, not a crash');
  assert.deepEqual(coerceFindings({ findings: 'lots' }), [], 'nor is a findings field that is not a list');
  assert.equal(
    coerceFindings({ findings: Array.from({ length: 40 }, () => ({ kind: 'cost', problem: 'x', fix: 'y' })) }).length,
    10,
    'a padded list is capped: it teaches the applicant to skim',
  );

  /* -- order, because a buried blocker is a missed one ---------------------- */

  const ranked = rank([...coerced, ...found]);
  assert.ok(
    ranked.slice(0, blocking(ranked).length).every((f) => f.blocking),
    'everything that stops the document comes first, whatever order it was found in',
  );
  assert.equal(blocking(ranked).length, 4, 'two unsupported claims, one dash, and the one the model reasoned out');
  assert.deepEqual(
    ranked.filter((f) => !f.blocking).map((f) => f.problem),
    coerced.filter((f) => !f.blocking).map((f) => f.problem),
    'and nothing is reordered within a half',
  );

  /* -- the prompt ----------------------------------------------------------- */

  const prompt = critiquePrompt(
    flawed,
    'Kubernetes and Kafka.',
    { skills: ['Java'] },
    {
      requirements: [{ requirement: 'Kubernetes', level: 'green', evidence: 'Three years.' }],
      fieldIds: reviewFields(flawed, flawed).map((f) => f.id),
      already: found,
    },
  );

  assert.ok(
    prompt.indexOf('SOURCE_DATA') < prompt.indexOf('DOCUMENT'),
    'the record comes before the document, so the cacheable part of the prompt is its opening',
  );
  assert.ok(prompt.includes('FIELD_IDS'), 'the field ids go in, so a finding can name one');
  assert.ok(prompt.includes('Kubernetes'), 'and the requirements the assessment already worked out');
  assert.ok(
    prompt.includes('eight years'),
    'the mechanical findings go in named, so the model stops rediscovering them and spends its output on what only it can see',
  );
  assert.ok(/Do not rewrite the document/.test(prompt), 'and it is told to report rather than to write');
  assert.ok(!/[—–]/.test(prompt.split('ALREADY_FOUND')[0]), 'the instructions do not contain the thing they ban');
}

/* -- the critique route ---------------------------------------------------- */

/* Runs with no model service at all, so what is under test is the wiring, the
   guard and the filing rather than an answer. That is also the case worth having:
   the mechanical pass is meant to work without a key, and a deployment that has
   none still has to catch a claim the record cannot evidence. */
{
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  process.chdir(await mkdtemp(join(tmpdir(), 'critique-check-')));
  process.env.SESSION_SECRET = 'test-secret-not-used-anywhere-real';

  const url = (p) => new URL(p, import.meta.url).href;
  const { createSession, SESSION_COOKIE } = await import(url('../src/lib/auth.ts'));
  const { POST } = await import(url('../src/pages/api/admin/critique.ts'));
  const { getStore, KEYS } = await import(url('../src/lib/store.ts'));

  const { cookie, csrf } = await createSession();
  const pair = cookie.split(';')[0];
  assert.ok(pair.startsWith(`${SESSION_COOKIE}=`));

  const post = async (body, headers) =>
    POST({
      request: new Request('https://x/api/admin/critique', {
        method: 'POST',
        headers: { Cookie: pair, 'X-CSRF-Token': csrf, ...headers },
        body: JSON.stringify(body),
      }),
    });

  const anonymous = await POST({
    request: new Request('https://x/api/admin/critique', { method: 'POST', body: '{}' }),
  });
  assert.equal(anonymous.status, 401, 'reading a document back is not something a stranger can spend a call on');

  const noCsrf = await POST({
    request: new Request('https://x/api/admin/critique', { method: 'POST', headers: { Cookie: pair }, body: '{}' }),
  });
  assert.equal(noCsrf.status, 403, 'and a session alone is not enough without the CSRF token');

  assert.equal((await post({})).status, 404, 'nothing to read is refused before anything is worked out');
  assert.equal(
    (await post({ document: flawed })).status,
    400,
    'and so is a critique with no advert: it is against one job, never in general',
  );

  /* An unsaved document is the dashboard's normal case, so it is answered rather
     than refused. It simply has nowhere to be filed, and the reply says so. */
  const loose = await (await post({ document: flawed, jobAd: 'Java, Spring Boot, TDD.' })).json();
  assert.equal(loose.ok, true);
  assert.equal(loose.filed, false, 'a document with no application behind it is read but not filed');
  assert.equal(loose.critique.reasoned, false, 'with no model service this is the mechanical pass, and it says so');
  assert.ok(loose.critique.reason.includes('mechanical'), 'in words rather than only in a flag');
  assert.ok(
    loose.critique.findings.some((f) => f.kind === 'dash' && f.where === 'summary'),
    'and it still finds the dash, which is the point of the pass running without a key',
  );

  const unknown = await post({ id: 'no-such-application', document: flawed, jobAd: 'Java.' });
  assert.equal((await unknown.json()).filed, false, 'an id nobody saved files nothing rather than failing the request');
  assert.equal(
    (await post({ id: 'no-such-application', jobAd: 'Java.' })).status,
    404,
    'but an id with no document to fall back on is a real error',
  );

  /* -- filing, which is what makes "has anybody checked this" answerable ---- */

  await getStore().set(KEYS.applications, [
    { id: 'app-1', company: 'Acme', role: 'Engineer', reference: '', jobAd: 'Java and Spring Boot.', cv: flawed, letter: null, createdAt: 'x', updatedAt: 'x' },
  ]);

  const filed = await (await post({ id: 'app-1' })).json();
  assert.equal(filed.filed, true, 'a saved application is somewhere to keep the answer');
  assert.ok(filed.critique.findings.length, 'the advert and the document both come off the row when neither is supplied');

  const stored = (await getStore().get(KEYS.applications))[0];
  assert.deepEqual(stored.critique.cv, filed.critique, 'and the answer is on the row, not only in the reply');
  assert.equal(stored.critique.letter, undefined, 'filed under the document it read, so the other is untouched');
  assert.equal(stored.cv.summary, flawed.summary, 'nothing here edits the document it was asked to read');

  /* The failure this keying prevents: a letter critique landing on top of the
     CV's, so a CV nobody re-read reads as reviewed. */
  await getStore().set(KEYS.applications, [{ ...stored, letter: { ...flawed, kind: 'letter', sender: {}, recipient: {}, subject: 'Application', greeting: 'Dear', paragraphs: ['One — two.'], closing: 'Yours', signature: '', date: '' } }]);
  await post({ id: 'app-1', kind: 'letter' });

  const both = (await getStore().get(KEYS.applications))[0];
  assert.equal(both.critique.cv.findings.length, filed.critique.findings.length, 'the CV critique survives the letter being read');
  assert.ok(
    both.critique.letter.findings.some((f) => f.kind === 'dash'),
    'and the letter gets its own, on its own paragraphs',
  );
}

/* -- the last critique, as the next draft's instructions ------------------- */

/* The one thing that makes the Writer and the Recruiter a loop rather than two
   steps that happen in order. Shared by the assistant's run_role and by the
   document screen, so a drift here is a screen that files findings and then
   quietly ignores them on the next draft. */
{
  const { reviewNotes } = await import(new URL('../src/lib/critique.ts', import.meta.url).href);

  const findings = [
    { kind: 'cost', blocking: false, where: 'summary', problem: 'Opens generically.', fix: 'Lead with the search work.' },
    { kind: 'unsupported', blocking: true, where: 'experience.0.bullets', problem: 'Claims Kafka.', fix: 'Remove it or evidence it.' },
  ];

  assert.equal(reviewNotes([], 'cv'), '', 'nothing to answer is an empty string, not a paragraph saying so');
  assert.equal(reviewNotes(undefined, 'cv'), '', 'and so is a document nobody has read back');

  const notes = reviewNotes(findings, 'cv');
  assert.ok(notes.includes('2 findings'), 'the count is stated, so the model knows how many to answer');
  assert.ok(notes.includes('CV'), 'and which document was read');
  assert.ok(notes.includes('1. [must fix]'), 'blocking findings come first, marked as must fix');
  assert.ok(notes.includes('2. [should fix]'), 'and the rest are marked as should fix');
  assert.ok(notes.includes('Remove it or evidence it.'), 'the fix is carried through as the instruction');
  assert.ok(
    !/[–—]/.test(notes),
    'and no dash goes into a prompt whose output is forbidden to contain one',
  );

  assert.ok(reviewNotes(findings, 'letter').includes('cover letter'), 'a letter is named as a letter');
}

console.log('review: all checks passed');
