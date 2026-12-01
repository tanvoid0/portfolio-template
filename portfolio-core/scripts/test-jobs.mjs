/**
 * Self-check for imported adverts and the fit verdict.
 *
 * Two things are worth a test here and the rest is plumbing:
 *
 *  1. What comes back from an import is not trusted. A missing field, a date in
 *     the wrong order, or HTML where text was expected must produce a dull
 *     empty string rather than "NaN", "undefined" or a tag in the CV.
 *  2. The fit verdict must never colour something green that the record does
 *     not evidence. That is the whole point of the panel, and it is the one
 *     failure that would cost somebody an interview they walked into unready.
 *
 *   node scripts/test-jobs.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

register('./ts-resolve.mjs', import.meta.url);

// The file store writes under the working directory; keep it out of the repo.
process.chdir(await mkdtemp(join(tmpdir(), 'jobs-check-')));
process.env.SESSION_SECRET = 'test-secret-not-used-anywhere-real';

const {
  toPlainText,
  keywordFit,
  coerceFit,
  coerceJob,
  jobFromCapture,
  parseSalary,
  jobsFromGreenhouse,
  jobsFromLever,
  jobsFromAshby,
  jobsFromWorkable,
  matchApplications,
  BOARDS,
  boardSpec,
  employerFromToken,
  fitNotes,
  employerName,
  placesFor,
  reachable,
  fitLevel,
  fitPrompt,
  CONSTRAINT_KEYS,
  coerceConstraints,
  recordConstraints,
  atsRef,
  seniorityCap,
  withConstraints,
  blockers,
  constraintsAnswered,
  byReachability,
} = await import('../src/lib/jobs.ts');
const { matchSponsor, normaliseName, skilledWorkerNames, sponsorIndex } = await import('../src/lib/sponsors.ts');
const { advertTerms } = await import('../src/lib/score.ts');

const { formatPrompt, reworded, verifyFormat } = await import('../src/lib/reformat.ts');

const {
  agreement,
  focusAdvert,
  parseVerdict,
  screenConfig,
  screenPayload,
  shadowSummary,
  verdictFromConstraints,
} = await import('../src/lib/screener.ts');

/**
 * A synthetic record, not the profile's own.
 *
 * A test whose expectations depend on whose CV it is passes in one copy and
 * fails in the next for no reason worth chasing. What is under test is the
 * arithmetic, and the arithmetic does not care whose words these are.
 */
const record = `Backend engineer. Eight years of Java and Spring Boot against PostgreSQL.
Kubernetes on AWS, Kafka event pipelines, Terraform. Led a team of four.`;

/* -- advert HTML to text --------------------------------------------------- */

const html =
  '<p>What you&#39;ll do</p><ul><li>Design &amp; build services</li><li>On&nbsp;call, one week in six</li></ul>' +
  '<script>alert(1)</script><div>5+ years required</div>';

const text = toPlainText(html);

assert.ok(!text.includes('<'), 'no markup survives');
assert.ok(!text.includes('alert(1)'), 'a script body is removed, not just its tags');
assert.ok(text.includes("What you'll do"), 'numeric entities are decoded');
assert.ok(text.includes('Design & build services'), 'named entities are decoded');
assert.ok(text.includes('- Design'), 'list items keep their bullet');
assert.ok(text.split('\n').length >= 4, 'the line breaks that separate requirements survive');
assert.ok(!/\n{3,}/.test(text), 'runs of blank lines are collapsed');
assert.equal(toPlainText(''), '', 'an empty advert is an empty string, not a crash');

/* -- banding --------------------------------------------------------------- */

assert.equal(fitLevel(100), 'green');
assert.equal(fitLevel(75), 'green');
assert.equal(fitLevel(74), 'amber');
assert.equal(fitLevel(50), 'amber');
assert.equal(fitLevel(49), 'red');
assert.equal(fitLevel(0), 'red');

/* -- the keyword fallback -------------------------------------------------- */

const invented = ['zorbling', 'thiotimoline', 'iso-90210', 'bandersnatch', 'vorpal'];

const unmatched = keywordFit(
  `Zorbling technician sought. Thiotimoline handling to ISO-90210, subetheric
   bandersnatch tuning, and vorpal snicker-snack certification.`,
  record,
);

assert.ok(unmatched.score < 50, 'an advert the record cannot back up scores red');
assert.equal(unmatched.level, 'red');
assert.equal(unmatched.reasoned, false, 'the fallback says it is the fallback');

// The property that matters, stated as itself: a term the record has never
// heard of is never drawn in the colour that says the applicant has it.
for (const term of invented) {
  const row = unmatched.requirements.find((r) => r.requirement.includes(term));
  assert.ok(row, `"${term}" is load-bearing in the advert and should be reported`);
  assert.equal(row.level, 'red', `"${term}" is nowhere in the record and must be red`);
}

assert.ok(unmatched.weaknesses.length > 0, 'the gaps are reported as weaknesses');
assert.deepEqual(unmatched.reasonsToJoin, [], 'the fallback never invents a reason to join');

// The opposite case: an advert asking for exactly what the record evidences.
const matched = keywordFit(
  `Java engineer. Spring Boot, PostgreSQL and Kafka. Kubernetes on AWS. Terraform.`,
  record,
);

assert.ok(matched.score > unmatched.score, 'an advert the record does answer scores higher');
assert.equal(matched.level, 'green', 'a record answering every term is green');
assert.ok(
  matched.requirements.some((r) => r.level === 'green'),
  'the evidenced requirements are reported green',
);
assert.ok(matched.strengths.length > 0, 'and reported as strengths');

assert.equal(keywordFit('', record).score, 0, 'an empty advert scores nothing rather than everything');
assert.equal(keywordFit('', record).level, 'red');

/* -- what the count must not be made of ------------------------------------ */

/* Measured on a live advert: the employer's own name and the pairs around it
   took four of twenty-four terms, and prose pairs out of the company blurb took
   twelve more, while the stack list the advert actually names — Kubernetes,
   PostgreSQL, Redis — did not make the list at all. Scoring an applicant on not
   already being the company is the clearest half of that. */
const blurb = `Zorbling Ltd. At Zorbling we believe Zorbling customers deserve more.
  Zorbling has been on a mission since 2015. We need a Java engineer:
  Kubernetes, PostgreSQL, Kafka.`;

const withName = keywordFit(blurb, record);
const withoutName = keywordFit(blurb, record, 'Zorbling Ltd');

assert.ok(
  withName.requirements.some((r) => r.requirement.includes('zorbling')),
  'the employer is counted when it is not named',
);
assert.ok(
  !withoutName.requirements.some((r) => r.requirement.includes('zorbling')),
  'and dropped entirely when it is',
);
assert.ok(withoutName.score > withName.score, 'dropping it stops the blurb dragging the score down');

/* A pair is two tokens and a space, so the length of the join says nothing
   about either of them. Named once each, the prose pair "money every" — eleven
   characters, and so once scored as specific as a part number — must not
   outrank "kubernetes". */
const pairs = advertTerms('Kubernetes. Their money every day.', 24);
const weightOf = (term) => pairs.find((t) => t.term === term)?.weight ?? 0;
assert.ok(
  weightOf('kubernete') >= weightOf('money every'),
  'a prose pair does not outweigh a named technology it appears beside',
);

/* -- coercing the model's answer ------------------------------------------- */

const coerced = coerceFit({
  score: 187,
  verdict: 'Worth applying for.',
  requirements: [
    { requirement: 'Java', level: 'green', evidence: 'Eight years.' },
    { requirement: 'Kubernetes', level: 'excellent', evidence: 'Some.' },
    { requirement: '', level: 'green', evidence: 'Nothing to name.' },
  ],
  strengths: ['Strong backend record', 42, ''],
  weaknesses: null,
  reasonsToJoin: ['Remote first'],
  reasonsToPause: ['On call one week in six'],
});

assert.equal(coerced.score, 100, 'a score over 100 is clamped, not trusted');
assert.equal(coerced.level, 'green');
assert.equal(coerced.requirements.length, 2, 'a requirement with no text is dropped');
assert.equal(coerced.requirements[1].level, 'amber', 'an unrecognised level falls to amber, never to green');
assert.deepEqual(coerced.strengths, ['Strong backend record'], 'non-strings are dropped from the lists');
assert.deepEqual(coerced.weaknesses, [], 'a null list is an empty list');
assert.equal(coerced.reasoned, true);

const empty = coerceFit(null);
assert.equal(empty.score, 0, 'a null answer is a zero, not a crash');
assert.equal(empty.level, 'red');
assert.equal(empty.requirements.length, 0);

const negative = coerceFit({ score: -20, level: 'green' });
assert.equal(negative.score, 0, 'a negative score is clamped');

/* -- what the applicant can actually take ---------------------------------- */

/* The half that is not a score. A role the applicant is not permitted to accept
   must not rank above one they could start tomorrow, and the way that went
   wrong is a single integer answering two questions: a role can score high on
   capability while the record says it cannot be accepted, and a closed role
   can score high too. */
{
  assert.deepEqual(
    CONSTRAINT_KEYS,
    ['authorisation', 'location', 'open', 'salary'],
    'the four questions that are about taking the job rather than doing it',
  );

  const blank = coerceConstraints(null);
  for (const key of CONSTRAINT_KEYS) {
    assert.equal(blank[key].verdict, 'unknown', `${key} defaults to unknown, never to yes and never to no`);
    assert.equal(blank[key].note, '', 'and carries no invented reason');
  }

  /* The opposite default to `coerceFit`'s levels, on purpose. There, guessing
     high claims a qualification the applicant has not got. Here, guessing "no"
     throws away a job they could have taken. */
  const odd = coerceConstraints({
    authorisation: { verdict: 'probably', note: 'Hard to say.' },
    location: { verdict: 'no', note: 'Advert is in Toronto.' },
    salary: 'nonsense',
  });
  assert.equal(odd.authorisation.verdict, 'unknown', 'an unrecognised verdict falls to unknown, not to no');
  assert.equal(odd.authorisation.note, 'Hard to say.', 'the note survives the verdict being rejected');
  assert.equal(odd.location.verdict, 'no', 'a real answer is kept');
  assert.equal(odd.salary.verdict, 'unknown', 'and a constraint that is not an object at all is unknown');

  assert.deepEqual(blockers({ constraints: odd }), ['location'], 'only a "no" blocks');
  assert.deepEqual(blockers({ constraints: blank }), [], 'unknown is not a blocker');
  assert.deepEqual(blockers(null), [], 'and a verdict with no constraint read at all blocks nothing');
  assert.deepEqual(blockers({}), [], 'nor does an older verdict stored before this existed');

  /* Salary is asked and reported, and stops nothing. It is a preference read
     against a bare figure with no location on it, and leaving it as a stop would sink
     a role for paying well above what the record asks for. @see `blockers`. */
  const rich = coerceConstraints({
    salary: { verdict: 'no', note: 'The advertised range is far above your stated expectation.' },
  });
  assert.equal(rich.salary.verdict, 'no', 'the answer is kept and shown');
  assert.deepEqual(blockers({ constraints: rich }), [], 'and parks nothing');

  const poor = coerceConstraints({
    salary: { verdict: 'no', note: 'Pays well below the figure in your record.' },
    open: { verdict: 'no', note: 'Closed in March.' },
  });
  assert.deepEqual(blockers({ constraints: poor }), ['open'], 'a real stop beside it still stops');

  /* A constraint is a stop, not a deduction. A blocked row keeps whatever score
     it earned, because the score is still the honest answer to "could they do
     this job" and lowering it would put the two questions back in one number. */
  const capable = coerceFit({ score: 92, constraints: { authorisation: { verdict: 'no', note: 'This contract type is not allowed.' } } });
  assert.equal(capable.score, 92, 'a blocked job still scores what it scored');
  assert.deepEqual(blockers(capable), ['authorisation'], 'and is still blocked');

  const fresh = coerceFit({ score: 60 });
  assert.equal(fresh.constraints.location.verdict, 'unknown', 'a model that answered none of them says so');

  /* -- the two the record settles without a model -------------------------- */

  const places = placesFor({ country: 'United Kingdom', city: 'Leeds' });

  assert.equal(
    recordConstraints({ location: 'Remote, United Kingdom' }, places).location.verdict,
    'yes',
    'a reachable advert passes',
  );
  assert.equal(
    recordConstraints({ location: 'Toronto, Canada' }, places).location.verdict,
    'no',
    'and one the record does not reach is a stop, not a low score',
  );
  /* Word-bounded, exactly as the import filter is. A model asked this in prose
     puts "UK" inside "Ukraine"; this cannot, because it is the same function the
     Greenhouse import already filters on. An advert that survived the import
     must never then be parked by the assessment for being somewhere else. */
  assert.equal(recordConstraints({ location: 'Kyiv, Ukraine' }, places).location.verdict, 'no');
  assert.equal(recordConstraints({ location: 'London, UK' }, places).location.verdict, 'yes');
  assert.equal(recordConstraints({ location: 'Remote' }, places).location.verdict, 'yes', 'an advert naming nowhere is not a stop');

  assert.equal(recordConstraints({ location: '' }, places).location, undefined, 'silence is not an answer');
  assert.equal(recordConstraints({ location: 'Anywhere' }, []).location, undefined, 'and neither is a record that does not say');

  /* `open` is recomputed rather than stored because it is the one constraint
     that goes stale on its own: nobody edits the advert or the record when a
     deadline passes, so a cached "yes" would outlive the closing date. */
  const today = '2026-08-27';
  assert.equal(recordConstraints({ expires: '2026-08-26' }, [], false, today).open.verdict, 'no', 'a passed deadline closes it');
  assert.equal(recordConstraints({ expires: '2026-08-27' }, [], false, today).open.verdict, 'yes', 'closing today is still open');
  assert.equal(recordConstraints({ expires: '' }, [], false, today).open, undefined, 'an advert with no deadline is left to the model');

  /* -- sponsorship, which the model kept answering as something else -------- */

  /* An advert silent on sponsorship must not be read as offering it, so the
     record settles this rather than the model. */
  const silent = { title: 'Software Engineer', description: 'Build payment systems at scale in London.' };
  assert.equal(
    recordConstraints(silent, [], true).authorisation.verdict,
    'unknown',
    'an advert silent on sponsorship is unknown, not yes',
  );
  assert.match(recordConstraints(silent, [], true).authorisation.note, /does not mention sponsorship/);

  /* Not a stop. Parking every silent advert would empty the board on a guess,
     and most adverts never mention it either way. */
  assert.notEqual(recordConstraints(silent, [], true).authorisation.verdict, 'no');

  assert.equal(
    recordConstraints({ description: 'We are unable to offer visa sponsorship for this role.' }, [], true).authorisation
      .verdict,
    'no',
    'an advert refusing sponsorship plainly is a stop',
  );
  assert.equal(
    recordConstraints({ description: 'We offer visa sponsorship for the right candidate.' }, [], true).authorisation,
    undefined,
    'an advert that does mention it is left to the model, which reads the employment type',
  );

  /* The applicant who needs no sponsor has no question to answer here, and
     writing over the model would lose the employment-type reasoning it does do
     well. */
  assert.equal(
    recordConstraints(silent, [], false).authorisation,
    undefined,
    'a record that needs no sponsor is left alone entirely',
  );

  /* -- the register and the closed-advert probe ---------------------------- */

  const sponsor = { verdict: 'yes', note: 'Licensed as Globex Bank Ltd.', checkedAt: '2026-08-01' };
  assert.deepEqual(
    recordConstraints({ ...silent, sponsor }, [], true).authorisation,
    { verdict: 'yes', note: sponsor.note },
    'the register answers when the advert is silent',
  );
  assert.equal(
    recordConstraints({ description: 'We cannot sponsor visas.', sponsor }, [], true).authorisation.verdict,
    'no',
    'an advert refusing sponsorship beats the register',
  );
  assert.equal(recordConstraints({ sponsor }, [], false).authorisation, undefined, 'no sponsor needed, no question');
  assert.equal(
    recordConstraints({ description: 'We offer visa sponsorship.', sponsor: { verdict: 'unknown', checkedAt: '2026-08-01' } }, [], true)
      .authorisation.verdict,
    'yes',
    'an advert offering sponsorship beats an unknown register read',
  );

  const probed = recordConstraints({ closedAt: '2026-08-20T10:00:00Z' }, [], false, today);
  assert.equal(probed.open.verdict, 'no', 'a row found closed is closed');
  assert.equal(
    recordConstraints({ openCheckedAt: '2026-08-25T10:00:00Z', url: 'https://boards.greenhouse.io/globex/jobs/123456' }, [], false, today).open.verdict,
    'yes',
    'a fresh open check on an ATS advert is open',
  );
  assert.equal(
    recordConstraints({ openCheckedAt: '2026-08-25T10:00:00Z', url: 'https://example.com/careers/1' }, [], false, today).open,
    undefined,
    'a 200 from a non-ATS page is only a skip marker, not proof',
  );
  assert.equal(
    recordConstraints({ openCheckedAt: '2026-08-01T10:00:00Z', url: 'https://boards.greenhouse.io/globex/jobs/123456' }, [], false, today).open,
    undefined,
    'a stale one says nothing',
  );

  assert.deepEqual(atsRef('https://job-boards.greenhouse.io/globex/jobs/123456?gh_src=x'), { host: 'greenhouse', token: 'globex', id: '123456' });
  assert.deepEqual(atsRef('https://boards.greenhouse.io/globex/jobs/123456'), { host: 'greenhouse', token: 'globex', id: '123456' });
  assert.deepEqual(
    atsRef('https://jobs.lever.co/hooli/0a1b2c3d-1111-2222-3333-444455556666/apply?x=1'),
    { host: 'lever', token: 'hooli', id: '0a1b2c3d-1111-2222-3333-444455556666' },
  );
  assert.deepEqual(atsRef('https://www.linkedin.com/jobs/view/3912345678/?trk=x'), { host: 'linkedin', id: '3912345678' });
  assert.deepEqual(atsRef('https://www.linkedin.com/jobs/view/backend-engineer-at-acme-3912345678'), { host: 'linkedin', id: '3912345678' });
  assert.equal(atsRef('https://careers.acme.com/jobs?gh_jid=123456'), null, 'no token, no ref');
  assert.deepEqual(atsRef('https://job-boards.eu.greenhouse.io/acme/jobs/1000000006'), { host: 'greenhouse', token: 'acme', id: '1000000006' }, 'EU boards too');
  {
    const board = { jobs: [{ id: 1234567, title: 'Backend Engineer', content: 'x', location: { name: 'London' }, absolute_url: 'https://careers.example.com/jobs/search?gh_jid=1234567' }] };
    assert.equal(jobsFromGreenhouse(board, {}, 'example').rows[0]?.url, 'https://job-boards.greenhouse.io/example/jobs/1234567', 'an employer page becomes the board address');
    assert.equal(jobsFromGreenhouse(board).rows[0]?.url, board.jobs[0].absolute_url, 'no token, left as it came');
  }
  assert.equal(atsRef('not a url'), null);

  /* -- and how the two halves meet ----------------------------------------- */

  const model = coerceFit({
    score: 88,
    constraints: {
      authorisation: { verdict: 'no', note: 'This contract type does not fit the record.' },
      location: { verdict: 'yes', note: 'The model read this as reachable.' },
      salary: { verdict: 'yes', note: 'Above the floor.' },
    },
  });

  const merged = withConstraints(model, recordConstraints({ location: 'Kyiv, Ukraine', expires: '2026-08-26' }, places, false, today));

  assert.equal(merged.location?.verdict, undefined, 'the merge writes into constraints, not onto the verdict');
  assert.equal(merged.constraints.location.verdict, 'no', 'what the record can settle exactly overrides what the model read');
  assert.equal(merged.constraints.open.verdict, 'no', 'and an expiry the model never saw is filled in');
  assert.equal(
    merged.constraints.authorisation.verdict,
    'no',
    'while the two only the model can answer are left exactly as it answered them',
  );
  assert.equal(merged.constraints.salary.verdict, 'yes');
  assert.equal(merged.score, 88, 'merging constraints does not touch the score');
  assert.deepEqual(blockers(merged).sort(), ['authorisation', 'location', 'open'], 'three separate stops, each named');

  /* An older verdict, stored before any of this existed, must survive the merge
     rather than throw on a field it never had. */
  const legacy = withConstraints({ score: 71, level: 'amber', verdict: 'x', requirements: [], reasoned: true }, {});
  assert.equal(legacy.constraints.open.verdict, 'unknown', 'a verdict with no constraints becomes one with four unknowns');

  /* -- and what the inbox does with them ----------------------------------- */

  /* The failure this whole split exists to fix, stated as an ordering. Sorting
     by score puts roles the applicant may not accept above the best role they
     could start, because their numbers are large. */
  const stop = { constraints: { authorisation: { verdict: 'no', note: 'This contract type is not allowed.' } } };
  const inbox = [
    { id: 'contract-92', fit: coerceFit({ score: 92, ...stop }) },
    { id: 'contract-88', fit: coerceFit({ score: 88, ...stop }) },
    { id: 'takeable-64', fit: coerceFit({ score: 64 }) },
    { id: 'unassessed' },
    { id: 'takeable-71', fit: coerceFit({ score: 71 }) },
  ];

  assert.deepEqual(
    byReachability(inbox).map((job) => job.id),
    ['takeable-64', 'unassessed', 'takeable-71', 'contract-92', 'contract-88'],
    'a job that cannot be taken sinks below every job that can, whatever it scored',
  );
  assert.deepEqual(
    byReachability(inbox).map((job) => job.fit?.score),
    [64, undefined, 71, 92, 88],
    'and nothing within a group is reordered: the score never sorts, in either half',
  );
  assert.equal(byReachability(inbox).length, inbox.length, 'a blocked job is sunk, never dropped');
  assert.deepEqual(byReachability([]), [], 'an empty inbox is an empty inbox');
}

/* -- the keyword fallback answers none of them ----------------------------- */

/* It counts words. It has not looked at a visa, a deadline or a salary line, and
   the advert using the word "sponsorship" is not the advert offering it. */
for (const key of CONSTRAINT_KEYS) {
  assert.equal(
    keywordFit('Java engineer, sponsorship available, remote UK.', record).constraints[key].verdict,
    'unknown',
    `the word count does not answer ${key}`,
  );
}

/* -- a verdict from before constraints existed is not a verdict ----------- */

/* `coerceConstraints` fills all four keys in on the way out of the store, so a
   verdict written before this existed reads back as answered and the route
   serves it from cache forever, leaving rows carrying an
   `authorisation` nobody asked. Only the model writes `authorisation` and `salary`;
   `location` and `open` are written from the record on every read and so say
   nothing about whether the assessment ever ran. */
assert.equal(
  constraintsAnswered({ constraints: coerceConstraints(null) }),
  false,
  'a verdict stored before constraints existed reads as unanswered',
);
assert.equal(constraintsAnswered(null), false, 'no verdict at all is unanswered');
assert.equal(
  constraintsAnswered(
    withConstraints(
      { constraints: coerceConstraints(null) },
      recordConstraints({ location: 'Leeds', expires: '2099-01-01' }, ['Leeds']),
    ),
  ),
  false,
  'the record answering location and open does not make the model look as if it ran',
);
assert.equal(
  constraintsAnswered({
    constraints: coerceConstraints({
      authorisation: { verdict: 'no', note: 'The record does not allow this kind of contract.' },
    }),
  }),
  true,
  'an answered authorisation is an assessment',
);
assert.equal(
  constraintsAnswered({
    constraints: coerceConstraints({ salary: { verdict: 'yes', note: 'The advert pays above the floor here.' } }),
  }),
  true,
  'so is an answered salary',
);

/* -- imported adverts ------------------------------------------------------ */

// What arrives here was written by something else. None of it is trusted.
const imported = coerceJob({
  title: '  Senior Java Engineer  ',
  company: 'Acme Ltd',
  description: '<p>Build services</p><ul><li>Java 21</li></ul>',
  url: 'javascript:alert(1)',
  salaryMin: 'seventy thousand',
  posted: '13/08/2026',
  extra: 'ignored',
});

assert.equal(imported.title, 'Senior Java Engineer', 'titles are trimmed');
assert.ok(!imported.description.includes('<'), 'imported HTML is reduced to text');
assert.equal(imported.url, '', 'a non-http url is dropped rather than rendered as a link');
assert.equal(imported.salaryMin, null, 'a salary that is not a number becomes null, not NaN');
assert.equal(imported.posted, '2026-08-13', 'British-order dates are normalised');
assert.equal(imported.currency, 'GBP', 'an absent currency has a default');
assert.ok(imported.snippet.length > 0, 'the snippet is derived, never trusted from the caller');

/* The advert is markdown once the dashboard can edit it, so an import must not
   flatten what the renderer reads. The squeeze that undoes HTML's whitespace is
   the danger: run over text, it eats the indentation inside a fenced block. */
{
  const md = [
    '## What you will do',
    '',
    '- Java 21 and **Spring Boot**',
    '- [The team](https://example.com/team)',
    '',
    '```java',
    '  var service = new Service();',
    '```',
  ].join('\n');

  const kept = coerceJob({ title: 'Java Engineer', description: md }).description;
  assert.ok(kept.includes('## What you will do'), 'a heading survives an import');
  assert.ok(kept.includes('- Java 21 and **Spring Boot**'), 'so do bullets and emphasis');
  assert.ok(kept.includes('  var service'), 'and the indentation inside a fenced block');
  assert.ok(!/^\n/.test(kept), 'text is still trimmed');
}

assert.equal(coerceJob({}), null, 'an advert with neither title nor description is dropped');
assert.equal(coerceJob(null), null, 'so is nothing at all');

// The id has to be stable, or re-importing the same search duplicates every row.
const first = coerceJob({ title: 'Java Engineer', company: 'Acme Ltd', description: 'x' });
const again = coerceJob({ title: 'Java Engineer', company: 'Acme Ltd', description: 'y' });
assert.equal(first.id, again.id, 'the same advert derives the same id twice');
assert.notEqual(
  first.id,
  coerceJob({ title: 'Java Engineer', company: 'Other Ltd', description: 'x' }).id,
  'a different employer is a different advert',
);
assert.equal(coerceJob({ id: 'indeed-123', title: 'X', description: 'y' }).id, 'indeed-123', 'a supplied id wins');

/* -- a capture becoming an advert ------------------------------------------ */

/* What `scrapers/linkedin-job.js` returns, and what the inbox has to make of
   it. The failure this guards is quiet: a capture that becomes no row, or a row
   whose description is the similar-jobs rail, both look like nothing happening
   until somebody tailors a CV against the wrong advert. */
{
  const captured = {
    title: 'Mid/Senior Java Backend Engineer',
    company: 'Hooli',
    meta: 'United Kingdom · 2 weeks ago · 100 applicants',
    pills: ['Remote', 'Full-time', 'Remote'],
    description: 'Greenfield microservices. Java 17/21, GCP, Kubernetes, PostgreSQL.',
    rawText: 'the whole details pane',
  };
  const url = 'https://www.linkedin.com/jobs/view/1000000002/';

  const advert = jobFromCapture('linkedin-job', url, captured);
  assert.equal(advert.title, 'Mid/Senior Java Backend Engineer', 'the title survives the trip');
  assert.equal(advert.company, 'Hooli', 'so does the employer');
  assert.equal(advert.url, url, 'and the advert keeps a link back to itself');
  assert.ok(advert.description.includes('Kubernetes'), 'the description is the advert, not the page');
  assert.ok(advert.location.startsWith('United Kingdom'), 'the meta line is kept whole rather than parsed');
  assert.ok(advert.contract.includes('Full-time'), 'the pills carry the contract type');
  assert.equal(advert.fit, undefined, 'a freshly captured advert carries no verdict');

  // The same advert renders at two URLs on LinkedIn. It must not become two rows.
  assert.equal(
    advert.id,
    jobFromCapture('linkedin-job', 'https://www.linkedin.com/jobs/search-results/?currentJobId=1000000002', captured)
      .id,
    'the search-results page and the view page are one advert',
  );

  // Selectors rot. The pane's own text is why a rotted one still yields a row.
  const rotted = jobFromCapture('linkedin-job', url, { ...captured, description: '' });
  assert.equal(rotted.description, 'the whole details pane', 'rawText is the fallback when the selector misses');

  assert.equal(jobFromCapture('linkedin', url, { name: 'Someone' }), null, 'a profile capture is not an advert');
  assert.equal(jobFromCapture('page', url, { text: 'anything' }), null, 'nor is a generic page read');
  assert.equal(jobFromCapture('linkedin-job', url, {}), null, 'an advert with no title and no text is dropped');
}

/* -- an Indeed capture, and the pay line it carries ------------------------ */

/* Indeed states a salary where LinkedIn never does, and the screener's floor is
   a number. An Indeed advert is dropped unless
   `indeed-job` is in the set of advert sources, so both halves are worth a
   check: that the source is accepted at all, and that
   the pay line becomes a figure rather than staying in prose. */
{
  const url = 'https://uk.indeed.com/viewjob?jk=0123456789abcdef';
  const captured = {
    title: 'Senior Backend Engineer',
    company: 'Some Employer',
    meta: 'London',
    pills: ['Full-time', 'Remote'],
    description: 'You will work on payments in Java and Kafka.',
    salaryText: '£65,000 - £75,000 a year - Permanent, Full-time',
    rawText: 'the whole advert pane',
  };

  const advert = jobFromCapture('indeed-job', url, captured);
  assert.ok(advert, 'an Indeed capture reaches the inbox');
  assert.equal(advert.title, 'Senior Backend Engineer', 'the title survives the trip');
  assert.equal(advert.salaryMin, 65000, 'the bottom of the range becomes the floor');
  assert.equal(advert.salaryMax, 75000, 'and the top becomes the ceiling');
  assert.ok(advert.contract.includes('Remote'), 'the pills carry the working pattern');

  /* Each of these is a shape Indeed writes. The last two are the
     ones that matter: a single figure is a floor OR a ceiling depending on the
     words beside it, and reading it as both would claim a ceiling the employer
     never stated. */
  const pay = [
    ['£45,000 a year', { salaryMin: 45000 }],
    ['From £30,000 a year', { salaryMin: 30000 }],
    ['Up to £70,000 a year', { salaryMin: 70000 }],
    ['£65,000 - £75,000 per annum', { salaryMin: 65000, salaryMax: 75000 }],
    ['£65k - £75k a year', { salaryMin: 65000, salaryMax: 75000 }],
  ];
  for (const [line, expected] of pay) {
    assert.deepEqual(parseSalary(line), expected, `"${line}" reads as a salary`);
  }

  /* An hourly or daily rate needs an assumption about the working year to
     become a salary, and a wrong one puts a contract rate above the floor as
     though it were one. Better no number than a number that lies. */
  const notSalaries = [
    '£30 - £40 an hour',
    '£500 a day',
    'Competitive salary',
    '',
    'Permanent, Full-time',
    // A stray small number in the contract half must not become the pay.
    '£8 a year',
    /* Indeed's own estimate, not the employer's offer: a converted hourly band, stated to the penny, spanning
       three times its own floor. Screening against it would be worse than
       screening against nothing. */
    '£30,000.50 - £90,000.50 a year',
    '£21,000.25 - £61,000.75 a year',
  ];
  for (const line of notSalaries) {
    assert.deepEqual(parseSalary(line), {}, `"${line}" is not a yearly salary`);
  }

  /* A reader whose site states no pay must cost nothing. Null is what `coerceJob`
     writes for an absent figure everywhere else, so an unparsed pay line lands
     in the same shape as a board that never carried one, rather than as a NaN
     the screener would compare against its floor. */
  const noPay = jobFromCapture('indeed-job', url, { ...captured, salaryText: '' });
  assert.equal(noPay.salaryMin, null, 'an advert with no stated pay carries no figure');
  assert.equal(noPay.salaryMax, null, 'and no ceiling either');
}

/* -- a Greenhouse board ---------------------------------------------------- */

/* Shaped after a real board — GitLab's, 219 adverts — and cut down to the
   fields the adapter reads. The escaping is the point: every one of those 219
   arrived with its HTML escaped and not a raw tag between them. */
{
  const board = {
    meta: { total: 3 },
    jobs: [
      {
        id: 2000000001,
        title: 'Senior Backend Engineer',
        company_name: 'GitLab',
        location: { name: 'Remote, United Kingdom' },
        absolute_url: 'https://job-boards.greenhouse.io/gitlab/jobs/2000000001',
        first_published: '2026-04-17T05:58:03-04:00',
        updated_at: '2026-08-10T16:52:46-04:00',
        application_deadline: null,
        content:
          '&lt;div class=&quot;content-intro&quot;&gt;&lt;p&gt;GitLab is an orchestration platform.&lt;/p&gt;&lt;/div&gt;' +
          '&lt;div&gt;&lt;p&gt;You will work on Kubernetes and Kafka.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Java&lt;/li&gt;&lt;/ul&gt;&lt;/div&gt;' +
          '&lt;div class=&quot;content-conclusion&quot;&gt;&lt;p&gt;How GitLab supports staff.&lt;/p&gt;&lt;/div&gt;',
      },
      {
        id: 111,
        title: 'Account Executive',
        company_name: 'GitLab',
        location: { name: 'Remote, France' },
        absolute_url: 'https://job-boards.greenhouse.io/gitlab/jobs/111',
        first_published: '2026-05-22T09:16:29-04:00',
        content: '&lt;p&gt;Quota carrying sales role.&lt;/p&gt;',
      },
      {
        id: 222,
        title: 'Backend Engineer, Payments',
        company_name: 'GitLab',
        location: { name: 'Remote, Canada; Remote, United Kingdom; Remote, US' },
        absolute_url: 'https://job-boards.greenhouse.io/gitlab/jobs/222',
        first_published: '2026-06-01T00:00:00-04:00',
        content: '&lt;p&gt;PostgreSQL and Go.&lt;/p&gt;',
      },
    ],
  };

  const { rows: all, elsewhere } = jobsFromGreenhouse(board);
  assert.equal(all.length, 3, 'with no places given, every advert on the board becomes a row');
  assert.equal(elsewhere, 0, 'and nothing is reported as out of reach');

  const [senior] = all;

  /* The reason the adapter decodes at all. Without it `toPlainText` sees no
     markup, returns the string untouched, and the advert reaches the inbox
     reading `&lt;p&gt;`. If someone deletes the decode as redundant, this is
     the assertion that says why it was not. */
  assert.equal(
    toPlainText(board.jobs[0].content),
    board.jobs[0].content,
    'escaped content defeats toPlainText on its own - which is what the decode is for',
  );
  assert.ok(!senior.description.includes('&lt;'), 'so the adapter decodes before handing it over');
  assert.ok(!senior.description.includes('<p>'), 'and the tags are gone by the time it is stored');
  assert.ok(senior.description.includes('Kubernetes and Kafka'), 'leaving the advert itself');
  assert.ok(senior.description.includes('- Java'), 'with the list still a list');

  /* The board's own blurb, wrapped around every advert it serves. On the board
     measured it was 54% of each one and identical on all 219, so the snippet
     the inbox shows was the same paragraph on every row. */
  assert.ok(!senior.description.includes('orchestration platform'), 'the board intro is dropped');
  assert.ok(!senior.description.includes('supports staff'), 'and so is the board conclusion');
  assert.ok(senior.snippet.startsWith('You will work on'), 'so the row opens on the role, not the employer');

  assert.equal(senior.company, 'GitLab', 'the advert names its own employer, not the board token');
  assert.equal(senior.location, 'Remote, United Kingdom');
  assert.equal(senior.url, 'https://job-boards.greenhouse.io/gitlab/jobs/2000000001');
  assert.equal(senior.posted, '2026-04-17', 'when it went up, not when it was last edited');
  assert.equal(senior.expires, '', 'a null deadline is an empty string, never "Invalid Date"');
  assert.equal(senior.fit, undefined, 'a freshly imported advert carries no verdict');

  // Stable, so running the same search tomorrow updates these rows rather than
  // stacking a second copy of the board.
  assert.equal(senior.id, 'greenhouse-2000000001');
  assert.equal(jobsFromGreenhouse(board).rows[0].id, senior.id, 'and it is the same id every time');

  /* The keyword search, such as it is. It reads the title and the location,
     because "backend" and "France" are the two things worth filtering on. */
  assert.deepEqual(
    jobsFromGreenhouse(board, { match: 'backend' }).rows.map((job) => job.title),
    ['Senior Backend Engineer', 'Backend Engineer, Payments'],
    'match filters on the title, case-insensitively',
  );
  assert.equal(jobsFromGreenhouse(board, { match: 'FRANCE' }).rows.length, 1, 'and on the location');
  assert.equal(jobsFromGreenhouse(board, { match: 'quantum surveying' }).rows.length, 0, 'a match nothing meets is empty');

  /* Several terms, any of which is enough. One substring cannot match both of
     the titles an employer gives the same job, and a sweep on the wrong one of
     them reads as a board with nothing on it. */
  assert.equal(
    jobsFromGreenhouse(board, { match: 'quantum surveying, france' }).rows.length,
    1,
    'a term nothing meets does not veto a term something does',
  );
  assert.equal(
    jobsFromGreenhouse(board, { match: ' BACKEND , france ' }).rows.length,
    3,
    'terms are trimmed and case-insensitive, and an advert matching two is still one row',
  );
  assert.equal(jobsFromGreenhouse(board, { match: ' , , ' }).rows.length, 3, 'a match of nothing but commas filters nothing');

  /* A board can hold more adverts than the inbox does - the one measured had
     219 against a cap of 200 - so an uncapped import would evict every row
     already there, including verdicts already paid for. */
  assert.equal(jobsFromGreenhouse(board, { limit: 2 }).rows.length, 2, 'limit caps the import');
  assert.equal(jobsFromGreenhouse(board, { limit: 999 }).rows.length, 3, 'and is itself capped, well under the inbox');
  assert.equal(jobsFromGreenhouse(board, { limit: 0 }).rows.length, 3, 'a nonsense limit falls back to the default');

  assert.deepEqual(jobsFromGreenhouse(null).rows, [], 'nothing at all is not a board');
  assert.deepEqual(jobsFromGreenhouse({ jobs: 'lots' }).rows, [], 'nor is a jobs field that is not a list');
  assert.deepEqual(jobsFromGreenhouse({ jobs: [{}, null] }).rows, [], 'an advert with no title and no content is dropped');

  /* -- and where the applicant can actually take it ------------------------ */

  /* The filter that earns its keep on a global employer. Most adverts on
     such a board are somewhere a person in one city cannot work. The
     inbox holds 200. */
  const places = placesFor({
    country: 'United Kingdom',
    city: 'Leeds',
    commutableTo: 'Leeds, Bradford and nearby towns',
  });

  assert.ok(places.includes('United Kingdom'), 'the country is a place');
  assert.ok(places.includes('UK'), 'and so is the acronym nobody had to write down');
  assert.ok(places.includes('Bradford'), 'commutableTo is already the answer to how far');
  assert.equal(places.filter((p) => p === 'Leeds').length, 1, 'city and commutableTo agreeing is not two places');
  assert.deepEqual(placesFor({ country: 'Germany' }), ['Germany'], 'a one-word country has no acronym: not "G"');
  assert.ok(
    placesFor({ country: { en: 'United Kingdom', fr: 'Royaume-Uni' } }).includes('Royaume-Uni'),
    'every translation is kept, because matching an extra spelling costs nothing',
  );

  const near = jobsFromGreenhouse(board, { places });
  assert.deepEqual(
    near.rows.map((job) => job.title),
    ['Senior Backend Engineer', 'Backend Engineer, Payments'],
    'an advert open to the UK is kept, including one that lists three countries',
  );
  assert.equal(near.elsewhere, 1, 'and the French one is reported rather than silently dropped');

  // Word-bounded, not substring: "UK" lives inside both of these.
  assert.equal(reachable('Kyiv, Ukraine', places), false, 'Ukraine is not the UK');
  assert.equal(reachable('Fukuoka, Japan', places), false, 'nor is Fukuoka');
  assert.equal(reachable('Remote, United Kingdom', places), true);
  assert.equal(reachable('London, UK', places), true, 'the acronym matches on its own');

  /* Showing a role that turns out to be elsewhere costs a moment; hiding one
     that was reachable costs the job. So an advert that names no place is kept
     and only a positively-named elsewhere is dropped. */
  assert.equal(reachable('Remote', places), true, 'an advert that names nowhere is kept');
  assert.equal(reachable('', places), true, 'and so is one with no location at all');
  assert.equal(reachable('Remote, North America', places), false, 'a named region that is not ours is not');
  assert.equal(reachable('Remote, United States', []), true, 'with no places known, nothing is filtered');
}

/* -- whose advert is it ---------------------------------------------------- */

/* A board names itself in `company_name` and what it calls itself is not always
   the employer. This string is copied onto the application, printed in the CV
   header and used to address the cover letter, so getting it wrong sends a
   recruiter at Initech a letter addressed to Careers at Initech. */
{
  assert.equal(employerName('Careers at Initech'), 'Initech', 'a careers page prefix is not part of the name');
  assert.equal(employerName('Acme - External'), 'Acme', 'nor is the board suffix');
  assert.equal(employerName('Careers at Acme - External'), 'Acme', 'and the two nest');
  assert.equal(employerName('Jobs at Initrode'), 'Initrode');
  assert.equal(employerName('Umbrella (External)'), 'Umbrella');
  assert.equal(employerName('Fabrikam Careers'), 'Fabrikam');

  assert.equal(employerName('Globex'), 'Globex', 'a plain name is left alone');
  assert.equal(employerName('Northwind Labs'), 'Northwind Labs', 'including one whose second word is a real word');
  assert.equal(employerName('  Hooli  '), 'Hooli', 'and it is trimmed');

  /* The guard that matters. Stripping is only ever worth doing while something
     is left, and a company genuinely called this keeps its name. */
  assert.equal(employerName('External'), 'External', 'a trim that would empty the name is not made');
  assert.equal(employerName(''), '', 'and nothing stays nothing');
}

/* -- the inbox route ------------------------------------------------------- */

/* The imported half of the route, exercised as HTTP. It is the only part of
   this feature that writes, and what it writes came from outside. */
{
  const url = (p) => new URL(p, import.meta.url).href;
  const { createSession, SESSION_COOKIE } = await import(url('../src/lib/auth.ts'));
  const { GET, PUT, POST, DELETE, fitKey } = await import(url('../src/pages/api/admin/jobs.ts'));

  const { cookie, csrf } = await createSession();
  // `cookie` is a whole Set-Cookie line; the request header wants name=value.
  const pair = cookie.split(';')[0];
  assert.ok(pair.startsWith(`${SESSION_COOKIE}=`), 'the session cookie is the one the guard reads');

  const signedIn = (init) =>
    new Request('https://x/api/admin/jobs', {
      ...init,
      headers: { Cookie: pair, 'X-CSRF-Token': csrf, ...(init?.headers ?? {}) },
    });

  const anonymous = await GET({
    request: new Request('https://x/api/admin/jobs'),
    url: new URL('https://x/api/admin/jobs'),
  });
  assert.equal(anonymous.status, 401, 'the inbox is not readable without a session');

  const noCsrf = await PUT({
    request: new Request('https://x/api/admin/jobs', {
      method: 'PUT',
      headers: { Cookie: pair },
      body: JSON.stringify({ jobs: [{ title: 'X', description: 'y' }] }),
    }),
  });
  assert.equal(noCsrf.status, 403, 'a write without the CSRF token is refused');

  const put = await PUT({
    request: signedIn({
      method: 'PUT',
      body: JSON.stringify({
        jobs: [
          { id: 'indeed-1', title: 'Senior Java Engineer', company: 'Hooli', description: 'Java and Spring Boot.' },
          { title: '', description: '' },
        ],
      }),
    }),
  });
  const putBody = await put.json();
  assert.equal(put.status, 200);
  assert.equal(putBody.imported, 1, 'the empty advert is dropped, the real one is kept');

  const list = await (
    await GET({
      request: signedIn({}),
      url: new URL('https://x/api/admin/jobs'),
    })
  ).json();
  assert.equal(list.jobs.length, 1, 'and it reads back');
  assert.equal(list.jobs[0].title, 'Senior Java Engineer');

  // Re-importing the same advert updates it rather than stacking a duplicate.
  await PUT({
    request: signedIn({
      method: 'PUT',
      body: JSON.stringify({ jobs: [{ id: 'indeed-1', title: 'Staff Java Engineer', description: 'Updated.' }] }),
    }),
  });
  const after = await (
    await GET({ request: signedIn({}), url: new URL('https://x/api/admin/jobs') })
  ).json();
  assert.equal(after.total, 1, 'the same id upserts');
  assert.equal(after.jobs[0].title, 'Staff Java Engineer', 'and takes the newer wording');

  /* Which is also how an edit from the dashboard lands: the same row, written
     back under its own id with the fields the owner corrected. */
  await PUT({
    request: signedIn({
      method: 'PUT',
      body: JSON.stringify({
        jobs: [{ ...after.jobs[0], company: 'Hooli Bank', salaryMin: 85000, description: '## Updated.' }],
      }),
    }),
  });
  const edited = await (await GET({ request: signedIn({}), url: new URL('https://x/api/admin/jobs') })).json();
  assert.equal(edited.total, 1, 'editing an advert does not import a second one');
  assert.equal(edited.jobs[0].company, 'Hooli Bank', 'the corrected employer is stored');
  assert.equal(edited.jobs[0].salaryMin, 85000, 'and the salary the advert did not state');
  assert.equal(edited.jobs[0].description, '## Updated.', 'the advert is kept as the markdown it was written in');

  /* A verdict costs a model call, so it is kept on the row it was worked out
     for. What is under test is that it is only handed back for the advert and
     the record it actually describes: this runs with no API key at all, so a
     miss is visibly the free keyword read rather than a second call. */
  {
    const { getSiteContent } = await import(url('../src/lib/content.ts'));
    const { getPrivateData } = await import(url('../src/lib/private-data.ts'));
    const { modelSource } = await import(url('../src/lib/documents.ts'));
    const { getStore, KEYS } = await import(url('../src/lib/store.ts'));

    /* `{ pay: true }`, because that is what the route hashes. The fit verdict is
       the one reader of this source that has to see the salary expectation: it
       answers a constraint asking whether the advert pays what the applicant
       asks, and a CV is still built from the source without it. Keying this
       test the other way makes every assessment a miss, which is the shape of
       the failure if the two ever drift apart again. */
    const record = await getPrivateData().catch(() => null);
    const source = modelSource(await getSiteContent(), record, { pay: true });

    /* A filled-in figure: a seed still in brackets is deliberately not sent. */
    if (record?.contact) {
      const asking = { ...record, contact: { ...record.contact, salaryExpectation: '48,000' } };
      assert.equal(
        modelSource(await getSiteContent(), asking, { pay: true }).contact?.salaryExpectation,
        '48,000',
        'the fit source states what the applicant asks for',
      );
      assert.equal(
        modelSource(await getSiteContent(), asking).contact?.salaryExpectation,
        undefined,
        'and the source a CV is written from still does not',
      );
    }
    const key = await fitKey('Updated.', source);
    const stored = { score: 71, level: 'amber', verdict: 'Worth a look.', requirements: [], reasoned: true };

    const store = async (fit) => {
      const inbox = await getStore().get(KEYS.jobInbox);
      inbox[0] = { ...inbox[0], fit, fitKey: key };
      await getStore().set(KEYS.jobInbox, inbox);
    };

    const assess = async (body) =>
      (await POST({ request: signedIn({ method: 'POST', body: JSON.stringify(body) }) })).json();

    /* A verdict from before this route read constraints is a score with no
       answer to whether the job can be taken, which is the half that decides.
       Serving it would leave every row already in the inbox ranking the way the
       constraints exist to stop. It is re-assessed once, then cached like any
       other. */
    await store(stored);
    const legacy = await assess({ id: 'indeed-1', jobAd: 'Updated.' });
    assert.notEqual(legacy.cached, true, 'a verdict stored without constraints is not handed back');

    await store({ ...stored, constraints: { salary: { verdict: 'yes', note: 'Above the floor.' } } });
    const hit = await assess({ id: 'indeed-1', jobAd: 'Updated.' });
    assert.equal(hit.cached, true, 'once it has them, the stored verdict is handed back rather than paid for again');
    assert.equal(hit.fit.score, 71, 'and it is the one that was stored');
    assert.equal(hit.fit.constraints.salary.verdict, 'yes', 'with what the model answered intact');
    assert.equal(hit.fit.constraints.authorisation.verdict, 'unknown', 'and the rest filled in rather than absent');

    const changed = await (
      await POST({
        request: signedIn({ method: 'POST', body: JSON.stringify({ id: 'indeed-1', jobAd: 'A different advert.' }) }),
      })
    ).json();
    assert.notEqual(changed.cached, true, 'a different advert is not answered from the stored verdict');
    assert.equal(changed.fit.reasoned, false, 'it falls through to the keyword read, there being no API key here');

    const forced = await assess({ id: 'indeed-1', jobAd: 'Updated.', refresh: true });
    assert.notEqual(forced.cached, true, 'refresh asks again even when the stored verdict still matches');

    /* The one constraint that goes stale on its own. Nobody edits the advert and
       nobody edits the record when a closing date passes, so the key still
       matches and the verdict is still handed back. It would keep saying the job
       was open the day after it closed if the date were stored in it rather than
       read on the way out. */
    {
      const inbox = await getStore().get(KEYS.jobInbox);
      inbox[0] = { ...inbox[0], expires: '2020-01-01' };
      await getStore().set(KEYS.jobInbox, inbox);

      const closed = await assess({ id: 'indeed-1', jobAd: 'Updated.' });
      assert.equal(closed.cached, true, 'the verdict is still the cached one');
      assert.equal(closed.fit.score, 71, 'with the score it was worked out at');
      assert.equal(closed.fit.constraints.open.verdict, 'no', 'but the closing date is read fresh rather than served from it');
      assert.deepEqual(blockers(closed.fit), ['open'], 'so an advert that has closed is blocked without a second model call');

      /* And the inbox reads it the same way. Sinking a closed advert down the
         list is the whole visible effect of this, and it happens on the list
         route rather than on the assessment nobody has re-run. */
      await PUT({
        request: signedIn({
          method: 'PUT',
          body: JSON.stringify({ jobs: [{ id: 'indeed-2', title: 'Unassessed', description: 'Nobody has read this.' }] }),
        }),
      });

      const listed = await (await GET({ request: signedIn({}), url: new URL('https://x/api/admin/jobs') })).json();
      const byId = Object.fromEntries(listed.jobs.map((job) => [job.id, job]));

      assert.equal(byId['indeed-1'].fit.constraints.open.verdict, 'no', 'the inbox reads the closing date, not only the advert page');
      assert.equal(byId['indeed-1'].fit.score, 71, 'without disturbing the verdict it was stored with');
      assert.equal(byId['indeed-2'].fit, undefined, 'and an advert nobody has assessed gets no constraints, which would read as one');

      /* The same list as short rows. A hundred whole adverts is about a megabyte
         and choosing which to open needs none of it, so `?view=rows` keeps the
         seven fields a row is triaged on. The plain list above is what every
         existing caller reads, agent tokens included, and is not touched. */
      assert.ok(byId['indeed-1'].description, 'the plain list still carries every field, advert included');

      const lean = await (await GET({ request: signedIn({}), url: new URL('https://x/api/admin/jobs?view=rows') })).json();
      const leanById = Object.fromEntries(lean.jobs.map((job) => [job.id, job]));
      assert.equal(lean.total, listed.total, 'the rows view lists the same adverts');
      assert.deepEqual(
        Object.keys(leanById['indeed-1']).sort(),
        ['blocked', 'company', 'id', 'level', 'location', 'score', 'title'],
        'a row is the seven fields a list is triaged on and nothing else',
      );
      assert.equal(leanById['indeed-1'].score, 71, 'the score is the stored verdict');
      assert.equal(leanById['indeed-1'].level, 'amber');
      assert.deepEqual(leanById['indeed-1'].blocked, ['open'], 'and the constraint that rules the row out is named');
      assert.equal(leanById['indeed-2'].score, null, 'an advert nobody has assessed has no score');
      assert.equal(leanById['indeed-2'].level, 'unassessed');
      assert.deepEqual(leanById['indeed-2'].blocked, [], 'and nothing blocking it');

      const whole = await (
        await GET({ request: signedIn({}), url: new URL('https://x/api/admin/jobs?id=indeed-1&view=rows') })
      ).json();
      assert.ok(whole.job.description, '`?id=` still returns the whole row, whatever view is asked for');

      await DELETE({ request: signedIn({ method: 'DELETE', body: JSON.stringify({ id: 'indeed-2' }) }) });
    }
  }

  /* What a verdict is keyed on must not move when the record only changed how it
     is shown. A caption, a screenshot's path or alt text and an icon are never
     evidence and are edited far more often than anything that
     is, so counting them voided every verdict already paid for. Written against
     a synthetic source, because this check runs in every profile. */
  {
    const { createHash } = await import('node:crypto');
    const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 24);

    const plain = { profile: { name: 'A. Person' }, projects: [{ name: 'Rota', outcome: ['Cut waiting time.'] }] };
    assert.equal(
      await fitKey('An advert.', plain),
      sha(`An advert.\u0000${JSON.stringify(plain)}`),
      'a record with nothing display-only hashes exactly as it always did, so its stored verdicts survive',
    );

    const base = {
      profile: { name: 'A. Person' },
      projects: [
        {
          name: 'Rota',
          outcome: ['Cut waiting time.'],
          icon: '/rota.svg',
          screenshots: [{ src: '/rota/1.webp', alt: 'The rota', caption: 'Rota' }],
        },
      ],
      systems: [{ name: 'Booking', diagram: { nodes: [{ id: 'a', label: 'API', x: 1, y: 2 }] } }],
    };
    const key = await fitKey('An advert.', base);
    assert.match(key, /^[0-9a-f]{24}$/, 'twelve bytes of hex, as stored keys always were');

    const restyled = structuredClone(base);
    Object.assign(restyled.projects[0], { icon: '/other.svg' });
    Object.assign(restyled.projects[0].screenshots[0], { src: '/rota/2.webp', alt: 'Another description', caption: 'A new caption' });
    assert.equal(await fitKey('An advert.', restyled), key, 'a caption, alt text or icon is not a reason to assess again');

    const reworded = structuredClone(base);
    reworded.projects[0].outcome = ['Halved waiting time.'];
    assert.notEqual(await fitKey('An advert.', reworded), key, 'but a change to what the record says still is');
    const rewired = structuredClone(base);
    rewired.systems[0].diagram.nodes.push({ id: 'b', label: 'Kafka', kind: 'queue' });
    assert.notEqual(await fitKey('An advert.', rewired), key, 'and so is a diagram node, which is architecture evidence');
    assert.notEqual(await fitKey('Another advert.', base), key, 'and so is a change to the advert');
  }

  // One row, by id: what the panel's delete button asks for.
  const dropped = await DELETE({
    request: signedIn({ method: 'DELETE', body: JSON.stringify({ id: 'indeed-1' }) }),
  });
  assert.equal((await dropped.json()).total, 0, 'an advert deleted by id leaves the inbox');

  const cleared = await DELETE({
    request: signedIn({ method: 'DELETE', body: JSON.stringify({ all: true }) }),
  });
  assert.equal((await cleared.json()).total, 0, 'clearing empties it');

  /* One advert, one row, even when it arrives under two ids.
     The inbox is empty here, so what follows starts from nothing. */
  {
    const importing = (jobs) => PUT({ request: signedIn({ method: 'PUT', body: JSON.stringify({ jobs }) }) });
    const inbox = async () =>
      (await (await GET({ request: signedIn({}), url: new URL('https://x/api/admin/jobs') })).json()).jobs;

    await importing([
      { id: 'greenhouse-1', title: 'Backend Engineer', description: 'Ours.', url: 'https://job-boards.greenhouse.io/acme/jobs/1' },
    ]);

    /* The same opening reached a second way: an extension capture mints its own
       id from the company and the title, and the address arrives decorated with
       whatever board sent the visitor. Before the url was part of the identity
       this was a second row for one job. */
    await importing([
      { id: 'acme-backend-engineer', title: 'Backend Engineer', description: 'Fuller text.', url: 'https://job-boards.greenhouse.io/acme/jobs/1?gh_src=abc&utm_campaign=x' },
    ]);

    let rows = await inbox();
    assert.equal(rows.length, 1, 'one advert under two ids is one row');
    assert.equal(rows[0].id, 'greenhouse-1', 'and keeps the id already stored, which may be in an address somewhere');
    assert.equal(rows[0].description, 'Fuller text.', 'while taking the newer wording');

    /* A different opening on the same board must not collapse into it. The
       failure this guards is worse than a duplicate: a row that silently
       replaces an advert nobody chose to drop. */
    await importing([
      { id: 'greenhouse-2', title: 'Platform Engineer', description: 'Other.', url: 'https://job-boards.greenhouse.io/acme/jobs/2' },
    ]);
    rows = await inbox();
    assert.equal(rows.length, 2, 'a different advert is still a different row');
    assert.equal(rows[0].id, 'greenhouse-2', 'and newly imported adverts come first');

    /* Two boards carrying one opening, in a single call. The index has to learn
       about a row added by the same batch, which the obvious loop does not. */
    await importing([
      { id: 'board-a-3', title: 'Data Engineer', description: 'A.', url: 'https://acme.com/careers/3' },
      { id: 'board-b-3', title: 'Data Engineer', description: 'B.', url: 'https://www.acme.com/careers/3/' },
    ]);
    rows = await inbox();
    assert.equal(rows.length, 3, 'one opening arriving twice in one import is still one row');
    assert.equal(rows[0].id, 'board-a-3', 'the first of them names it');

    /* An advert with no address at all is not the same advert as another one
       with no address. An empty key that matched would collapse the inbox. */
    await importing([
      { id: 'pasted-1', title: 'One', description: 'Pasted by hand.' },
      { id: 'pasted-2', title: 'Two', description: 'Also pasted.' },
    ]);
    assert.equal((await inbox()).length, 5, 'adverts carrying no url are each their own row');

    await DELETE({ request: signedIn({ method: 'DELETE', body: JSON.stringify({ all: true }) }) });
  }

  /* The saved applications, read three ways. `?view=rows` and `?id=` are
     additions: the plain list is what every caller already reads and has to come
     back exactly as it did, documents and all. */
  {
    const { GET: list, PUT: save, DELETE: drop } = await import(url('../src/pages/api/admin/applications.ts'));
    const read = async (query = '') =>
      (await list({ request: signedIn({}), url: new URL(`https://x/api/admin/applications${query}`) })).json();

    assert.deepEqual((await read()).applications, [], 'nothing is stored until the first save, which reads as empty');

    const application = {
      id: 'app-1',
      company: 'Acme',
      role: 'Backend Engineer',
      reference: '',
      status: 'draft',
      jobAd: 'The whole advert. '.repeat(20),
      cv: { kind: 'cv', summary: 'Backend.' },
      letter: { kind: 'letter' },
    };
    const saved = await save({ request: signedIn({ method: 'PUT', body: JSON.stringify({ application }) }) });
    assert.equal(saved.status, 200);

    const whole = (await read()).applications[0];
    assert.ok(whole.cv && whole.letter && whole.jobAd, 'the plain list carries every body, as it always did');

    const row = (await read('?view=rows')).applications[0];
    assert.equal(row.id, 'app-1');
    assert.equal(row.company, 'Acme');
    assert.equal(row.status, 'draft');
    assert.ok(!('cv' in row) && !('letter' in row) && !('jobAd' in row), 'a row leaves the three bodies out');
    assert.deepEqual([row.hasCv, row.hasLetter], [true, true], 'and says whether each document exists');

    const one = (await read('?id=app-1&view=rows')).application;
    assert.equal(one.jobAd, whole.jobAd, '`?id=` returns that one application whole, whatever view is asked for');
    assert.ok(one.cv && one.letter);
    const unknown = await list({ request: signedIn({}), url: new URL('https://x/api/admin/applications?id=nope') });
    assert.equal(unknown.status, 404, 'an unknown id is a 404, not an empty list');

    await drop({ request: signedIn({ method: 'DELETE', body: JSON.stringify({ id: 'app-1' }) }) });
  }

  /* One field of the record without the rest of it. The field is taken from the
     record the profile ships rather than named, since this runs in every profile. */
  {
    const { GET: readContent } = await import(url('../src/pages/api/admin/content.ts'));
    const { defaultContent } = await import(url('../src/lib/content.ts'));
    const read = (query = '') =>
      readContent({ request: signedIn({}), url: new URL(`https://x/api/admin/content${query}`) });

    const field = Object.keys(defaultContent.profile)[0];
    assert.deepEqual(
      await (await read(`?path=profile.${field}`)).json(),
      { ok: true, path: `profile.${field}`, value: defaultContent.profile[field] },
      'a path answers with that sub-tree alone',
    );
    assert.equal((await read('?path=profile.noSuchField.deeper')).status, 404, 'a path to nothing is a 404');
    assert.equal((await read('?path=__proto__.polluted')).status, 400, 'a segment that reaches the prototype is refused');

    const plain = await (await read()).json();
    assert.ok(plain.content && 'isOverride' in plain, 'without a path the answer is the whole record, as before');
  }
}

/* -- laying an advert out again -------------------------------------------- */

/* The formatter is the one model call in this app that is allowed to touch the
   advert itself, so what it may not do is checked rather than asked for. A word
   dropped, invented or reworded is what turns a tidy-up into a different
   advert, and `reworded` is the thing standing between the two. */
{
  const advert = [
    'What you will do',
    'Build services in Java 21 & Spring Boot.',
    'On call, one week in six.',
    '5+ years required.',
  ].join('\n');

  const formatted = [
    '## What you will do',
    '',
    '- Build services in **Java 21** & Spring Boot.',
    '- On call, one week in six.',
    '',
    '5+ years required.',
  ].join('\n');

  const clean = reworded(advert, formatted);
  assert.deepEqual(clean.missing, [], 'markdown markers are not words, so adding them changes nothing');
  assert.deepEqual(clean.added, [], 'and neither is a blank line or a capital letter');

  const dropped = reworded(advert, formatted.replace('- On call, one week in six.\n', ''));
  assert.ok(dropped.missing.includes('call'), 'a requirement quietly dropped is reported');
  assert.deepEqual(dropped.added, [], 'and reported as missing rather than as added');

  const invented = reworded(advert, `${formatted}\n- Excellent benefits.`);
  assert.ok(invented.added.includes('benefits'), 'a benefit the advert never offered is reported');

  const reworded_ = reworded(advert, formatted.replace('&', 'and'));
  assert.ok(reworded_.added.includes('and'), 'expanding a symbol into a word is a change, not formatting');
  assert.deepEqual(reworded_.missing, [], 'the symbol itself was never a word');

  // Repetition is the advert's, not a mistake to be tidied away.
  const twice = reworded(`${advert}\nOn call, one week in six.`, formatted);
  assert.ok(twice.missing.some((word) => word.includes('call')), 'a repeated sentence must stay repeated');

  // An answer cut off by the output cap arrives looking tidy. It is not.
  const truncated = reworded(advert, formatted.slice(0, 40));
  assert.ok(truncated.missing.length > 0, 'a truncated answer is caught by the same count');

  // The same arithmetic as the route reads it: a reason, or nothing to report.
  assert.equal(verifyFormat(advert, formatted, 'markdown'), null, 'a pure reformat passes the check');
  assert.match(
    verifyFormat(advert, `${formatted}\n- Excellent benefits.`, 'markdown'),
    /added/,
    'and an invented benefit is refused with what it added',
  );

  /* Plain mode is for a field printed to a reader as it stands — a summary on
     the public site, where a "##" is two characters a visitor sees. Nothing but
     whitespace may move, and that is checked character by character rather than
     asked for in the prompt. */
  assert.equal(
    verifyFormat('One. Two. Three.', 'One.\nTwo.\n\nThree.', 'plain'),
    null,
    'plain mode allows line breaks to move',
  );
  assert.match(
    verifyFormat('One. Two.', '- One.\n- Two.', 'plain'),
    /text itself changed/,
    'plain mode refuses markdown markers, which would be printed to the reader',
  );
  assert.match(verifyFormat('Java & Spring', 'Java and Spring', 'plain'), /text itself changed/, 'and any reword');

  const prompt = formatPrompt(advert, 'markdown', 'job advert');
  assert.ok(prompt.includes(advert), 'the text is in the prompt whole');
  assert.ok(/ABSOLUTE RULES/.test(prompt), 'and the rules come with it');
  assert.ok(prompt.includes('job advert'), 'the prompt says what it is holding');
  assert.ok(
    /Whitespace only/.test(formatPrompt(advert, 'plain')),
    'and a plain-mode prompt asks for whitespace, not markdown',
  );
}

/* -- the formatting route -------------------------------------------------- */

/* This check runs with no model service at all, so what is under test here is
   the wiring and the guard around it, not an answer. */
{
  const url = (p) => new URL(p, import.meta.url).href;
  const { createSession, SESSION_COOKIE } = await import(url('../src/lib/auth.ts'));
  const { POST } = await import(url('../src/pages/api/admin/format.ts'));

  const { cookie, csrf } = await createSession();
  const pair = cookie.split(';')[0];
  assert.ok(pair.startsWith(`${SESSION_COOKIE}=`));

  const signedIn = (body) =>
    new Request('https://x/api/admin/format', {
      method: 'POST',
      headers: { Cookie: pair, 'X-CSRF-Token': csrf },
      body: JSON.stringify(body),
    });

  const anonymous = await POST({
    request: new Request('https://x/api/admin/format', { method: 'POST', body: JSON.stringify({ text: 'x' }) }),
  });
  assert.equal(anonymous.status, 401, 'formatting is not something a stranger can spend a model call on');

  const noCsrf = await POST({
    request: new Request('https://x/api/admin/format', {
      method: 'POST',
      headers: { Cookie: pair },
      body: JSON.stringify({ text: 'x' }),
    }),
  });
  assert.equal(noCsrf.status, 403, 'and a session alone is not enough without the CSRF token');

  assert.equal((await POST({ request: signedIn({}) })).status, 400, 'nothing to lay out is a bad request');

  const long = await POST({ request: signedIn({ text: 'x'.repeat(24_001) }) });
  assert.equal(long.status, 413, 'a text too long is refused before the model call, not after it');

  const noModel = await POST({ request: signedIn({ text: 'Anything at all.' }) });
  assert.equal(noModel.status, 503, 'formatting without a model service is refused, not faked');
  assert.match((await noModel.json()).error, /reformatted/, 'and says why');
}

/* -- the prompt's shape ---------------------------------------------------- */

/* The record above the advert is what makes the prompt's opening the same on
   every assessment, and a repeated opening is the discounted one. Reordering
   these blocks breaks nothing a person would notice and quietly doubles the
   bill, so it is asserted rather than trusted to the comment beside it. */
{
  const prompt = fitPrompt('Java, Kubernetes.', { skills: ['Java'] }, { company: 'Acme', role: 'Engineer' });
  assert.ok(
    prompt.indexOf('SOURCE_DATA') < prompt.indexOf('JOB_ADVERT'),
    'the record comes before the advert, so the cacheable part of the prompt is its opening',
  );
  assert.ok(
    prompt.indexOf('ABSOLUTE RULES') < prompt.indexOf('SOURCE_DATA'),
    'and the rules come before both',
  );
  assert.ok(prompt.trimEnd().endsWith('described in rule 3.'), 'the output instruction is repeated at the end');

  /* The instruction the whole constraint split rests on. Without it a model
     can notice that a role cannot be accepted, write it into reasonsToPause,
     and leave the score high.
     A prompt is not a guard, which is why `blockers` reads the field rather than
     the prose, but the field is only filled if this asks for it. */
  for (const key of CONSTRAINT_KEYS) {
    assert.ok(prompt.includes(`"${key}"`), `the prompt asks for ${key} by name`);
  }
  assert.ok(/MUST NOT change "score"/.test(prompt), 'and says plainly that a constraint is not a deduction');
}

/* -- the local screener, which runs beside the verdict above --------------- */

/* Shadow mode has no visible output, so nothing about the dashboard would go
   wrong if any of this silently stopped working. These are the four things that
   would make the disagreement rate a lie rather than a measurement. */
{
  /* Off unless both halves are set. The second is what keeps the shadow out of
     production, where LLM_BASE_URL is unset; the first is what keeps a machine
     with a local model from screening by accident. */
  assert.equal(screenConfig({}), null, 'no base, no shadow');
  assert.equal(screenConfig({ LLM_BASE_URL: 'http://x/v1' }), null, 'a base alone is not opting in');
  assert.equal(screenConfig({ SCREEN_MODEL: 'my-screener' }), null, 'and neither is a tag alone');
  assert.equal(
    screenConfig({ LLM_BASE_URL: 'http://x/v1/', SCREEN_MODEL: 'my-screener' }).base,
    'http://x/v1',
    'the trailing slash goes, so the path is not built with two',
  );
  /* The case the whole variable exists for: the app on Gemini, which means
     LLM_BASE_URL unset, and the screener still running locally beside it. That
     is the only pairing the promotion bar is written about. */
  assert.equal(
    screenConfig({ SCREEN_BASE_URL: 'http://local/v1', SCREEN_MODEL: 'my-screener' }).base,
    'http://local/v1',
    'a screener base alone runs the shadow while the assessment is the frontier',
  );
  assert.equal(
    screenConfig({ SCREEN_BASE_URL: 'http://local/v1', LLM_BASE_URL: 'http://other/v1', SCREEN_MODEL: 'x' }).base,
    'http://local/v1',
    'and it wins over LLM_BASE_URL when both are set',
  );

  /* The filter must not decide anything. It
     keeps the opening whatever is in it, keeps any paragraph carrying a cue, and
     drops the rest. */
  const advert = [
    'Senior Backend Engineer at Acme.',
    'Our values are curiosity, candour and craft, and we mean them.',
    'We cannot offer visa sponsorship for this role.',
    'The office dog is called Biscuit and he has his own chair.',
    'Applications close on 30 September 2026.',
  ].join('\n\n');
  const kept = focusAdvert(advert).split('\n\n');
  assert.equal(kept.length, 4, 'the opening, the two that answer a question, and one false positive');
  assert.ok(kept[0].startsWith('Senior Backend'), 'the opening is kept whether or not it carries a cue');
  assert.ok(!focusAdvert(advert).includes('candour'), 'a paragraph with no cue in it is dropped');
  /* The dog stays. "office" is a cue and the filter is recall biased on purpose:
     it keeps anything that COULD bear on a question and lets the model read it,
     because a filter that starts deciding which office sentence matters is the
     regex this model exists to replace. Asserted so that tightening the cues to
     drop this also has to be a deliberate act. */
  assert.ok(focusAdvert(advert).includes('Biscuit'), 'and one that merely mentions an office is kept');
  assert.equal(focusAdvert('One block, no blank lines, no cues.'), 'One block, no blank lines, no cues.',
    'an advert with nothing to split on comes back whole rather than empty');

  /* It can cut an advert to almost nothing, and that is known rather than
     overlooked: a posting opening with the heading "Role Overview" and carrying
     no cue anywhere else comes out as the heading alone. This asserts the filter still does the cutting rather than second-guessing it. */
  assert.equal(focusAdvert(['Role Overview', 'x'.repeat(500)].join('\n\n')), 'Role Overview',
    'a heading and no cues cuts to the heading, which is the model prompt problem and not this one');

  /* The payload is the corpus's own shape. A model trained or prompted on
     `predicates.salaryFloorK` reads a `salary` verdict as a missing key, and the
     benchmark that says 65% would be measuring a different request. */
  const payload = JSON.parse(screenPayload(advert, { company: 'Acme' }, {
    rightToWork: 'needs_sponsorship', notice: 'unstated', salaryFloorK: 55, location: 'reachable',
  }));
  assert.deepEqual(Object.keys(payload).sort(), ['advert', 'company', 'location', 'predicates', 'role']);
  assert.equal(payload.predicates.salaryFloorK, 55, 'the floor goes as a number, not as a verdict');
  assert.ok(!('salary' in payload.predicates), 'and the precomputed verdict does not, or the model copies it');
  assert.ok(!payload.advert.includes('candour'), 'the payload carries the filtered advert, not the whole one');

  /* Strict about values, forgiving about wrapping. Both halves have cost a
     measurement: the boolean below is one of the three replies the served tag
     actually failed on, and `s` has no `unknown` to fall back to. */
  assert.deepEqual(parseVerdict('Here you go: {"a":"yes","l":"no","o":"unknown","s":"meets"} hope that helps'),
    { a: 'yes', l: 'no', o: 'unknown', s: 'meets' }, 'a fenced or chatty reply still parses');
  assert.equal(parseVerdict('{"a":true,"l":false,"o":false,"s":"unstated"}'), null, 'a boolean is not a verdict');
  assert.equal(parseVerdict('{"a":"yes","l":"yes","o":"yes","s":"unknown"}'), null, 's has no unknown');
  assert.equal(parseVerdict('no idea'), null, 'and prose is not one either');

  /* The comparison. An unreadable reply disagrees on all four rather than being
     dropped, or the rate reported is the rate among replies that happened to
     parse, which is the flattering half of the truth. */
  const frontier = verdictFromConstraints(coerceConstraints({
    authorisation: { verdict: 'no' }, location: { verdict: 'yes' },
    open: { verdict: 'unknown' }, salary: { verdict: 'yes' },
  }));
  assert.deepEqual(frontier, { a: 'no', l: 'yes', o: 'unknown', s: 'meets' },
    'a salary of yes is meets, because the two vocabularies are not the same');
  assert.equal(agreement(frontier, frontier).matched, 4, 'the same answer agrees on all four');
  assert.equal(agreement(null, frontier).matched, 0, 'an unparsed reply agrees about nothing');
  assert.equal(agreement({ ...frontier, a: 'yes' }, frontier).exact, false, 'and one key wrong is not exact');

  /* The summary is the only thing shadow mode produces, and it is read to decide
     whether a local model replaces a frontier call. Two properties matter more
     than the arithmetic: an unparsed row counts against every key rather than
     being skipped, and nothing but numbers comes out, because these rows have
     not been through the export's leak scan. */
  const row = (local, ms = 200, tokens = 18, id = 'my-screener:latest') => ({
    actor: { id },
    output: {
      local,
      agreement: agreement(local, frontier),
      ms,
      outTokens: tokens,
      frontierModel: 'gemini:gemini-3.6-flash',
    },
  });
  const summary = shadowSummary([
    row(frontier),
    row({ ...frontier, a: 'yes' }),
    row(null, 300, 0),
    row(frontier, 100, 18, 'some-other-tag'),
  ]);
  assert.equal(summary.n, 4);
  assert.equal(summary.exact, 50, 'two of four agreed on all four keys');
  assert.equal(summary.keys.a, 50, 'a: one wrong, one unparsed');
  assert.equal(summary.keys.l, 75, 'l: only the unparsed row missed it');
  assert.equal(summary.unparsed, 25, 'and the unparsed row is counted, not dropped');
  assert.equal(summary.msPerAdvert, 200);
  assert.deepEqual(summary.models, ['my-screener:latest', 'some-other-tag'],
    'two tags are named rather than averaged into one number that means neither');
  /* What the local model was measured against, which decides whether the number
     counts, or is two prompts through one model. With the app
     also on a local model, both sides can be the same one. */
  assert.deepEqual(summary.frontiers, ['gemini:gemini-3.6-flash'], 'and what it was compared against is named');
  assert.deepEqual(shadowSummary([{ actor: { id: 'x' }, output: {} }]).frontiers, ['unrecorded'],
    'a row from before the field existed says so rather than looking like a frontier comparison');
  assert.deepEqual(shadowSummary([]).keys, { a: 0, l: 0, o: 0, s: 0 }, 'no rows divides by nothing');
  assert.ok(
    !JSON.stringify(summary).includes('advert') && !JSON.stringify(summary).includes('text'),
    'and the summary carries counts only, never anything the leak scan has not cleared',
  );
}

/* -- the other two board hosts -------------------------------------------- */
{
  const lever = jobsFromLever(
    [
      {
        id: 'abc',
        text: 'Backend Engineer',
        categories: { location: 'London', commitment: 'Full-time' },
        workplaceType: 'hybrid',
        opening: '<p>About us.</p>',
        description: '<p>Java and Spring Boot, on a team that ships.</p>',
        lists: [{ text: 'What we are looking for', content: '<li>Five years of Kafka</li>' }],
        additional: '<p>We are an equal opportunity employer.</p>',
        descriptionPlain: 'Java and Spring Boot, on a team that ships.',
        hostedUrl: 'https://jobs.lever.co/acme/abc',
        createdAt: 1_760_000_000_000,
      },
      { id: 'def', text: 'Chef', categories: { location: 'Berlin' }, descriptionPlain: 'Cooking.' },
    ],
    'acme-co',
    { match: 'backend', places: ['united kingdom', 'london'] },
  );

  assert.equal(lever.rows.length, 1, 'the match filter reads the title, which Lever calls `text`');
  assert.equal(lever.rows[0].id, 'lever-abc', 'and the id is prefixed, so a second run updates rather than stacks');
  assert.equal(lever.rows[0].company, 'Acme Co', 'the token is the only employer name Lever gives, so it is made into one');
  assert.equal(lever.rows[0].location, 'London, hybrid', 'workplace type is part of where the job is');
  assert.equal(lever.rows[0].contract, 'Full-time');
  assert.equal(lever.rows[0].posted, '2025-10-09', 'epoch milliseconds become a date');
  /* The half of a Lever advert that is not in `description`. Measured on a live
     board: 1,198 characters of requirements in two lists beside a 1,489
     character description, which is every line the fit assessment reads. */
  assert.ok(
    lever.rows[0].description.includes('What we are looking for'),
    'the list headings come across: a requirement with no label above it reads as a duty',
  );
  assert.ok(lever.rows[0].description.includes('Five years of Kafka'), 'and so do the requirements themselves');
  assert.ok(lever.rows[0].description.includes('equal opportunity'), 'and the closing');
  assert.ok(!/<\/?(p|li|ul|h3)>/.test(lever.rows[0].description), 'and it arrives as text, not as markup');

  const away = jobsFromLever(
    [{ id: 'z', text: 'Backend Engineer', categories: { location: 'Bangalore' }, descriptionPlain: 'x' }],
    'acme',
    { places: ['united kingdom'] },
  );
  assert.equal(away.rows.length, 0);
  assert.equal(away.elsewhere, 1, 'out of reach is counted rather than silently dropped');

  const ashby = jobsFromAshby(
    {
      jobs: [
        {
          id: '1',
          title: 'Platform Engineer',
          location: 'Leeds',
          isRemote: true,
          isListed: true,
          employmentType: 'FullTime',
          organizationName: 'Acme Ltd',
          descriptionPlain: 'Kubernetes and Go.',
          jobUrl: 'https://jobs.ashbyhq.com/acme/1',
          publishedAt: '2026-01-04T00:00:00Z',
        },
        { id: '2', title: 'Platform Engineer', location: 'Leeds', isListed: false, descriptionPlain: 'Secret.' },
      ],
    },
    'acme',
    { places: ['united kingdom', 'leeds'] },
  );

  assert.equal(ashby.rows.length, 1, 'an unlisted posting is not on the board and is not imported');
  assert.equal(ashby.rows[0].id, 'ashby-1');
  assert.equal(ashby.rows[0].location, 'Leeds, Remote');
  assert.equal(ashby.rows[0].contract, 'Full-time', 'FullTime is an enum name, and it is printed on the row');
  assert.equal(
    ashby.rows[0].company,
    employerName('Acme Ltd'),
    'Ashby names the employer, so the token is only a fallback',
  );
  assert.equal(ashby.rows[0].posted, '2026-01-04');

  assert.equal(employerFromToken('contoso'), 'Contoso', 'a slug is not a name until something capitalises it');
  assert.equal(employerFromToken('acme-co'), 'Acme Co');
  assert.equal(employerFromToken('IBM'), 'IBM', 'a token that already carries capitals meant them');

  assert.deepEqual(jobsFromLever(null, 'acme'), { rows: [], elsewhere: 0 }, 'a payload of the wrong shape is not a crash');
  assert.deepEqual(jobsFromAshby({}, 'acme'), { rows: [], elsewhere: 0 });
}

/* -- a Workable board ------------------------------------------------------ */
{
  const workable = jobsFromWorkable(
    {
      name: 'Acme Ltd',
      jobs: [
        {
          title: 'Backend Engineer',
          shortcode: 'B76C11B977',
          employment_type: 'Full-time',
          telecommuting: true,
          city: 'London',
          state: 'England',
          country: 'United Kingdom',
          published_on: '2026-07-10',
          created_at: '2026-01-01',
          shortlink: 'https://apply.workable.com/j/B76C11B977',
          application_url: 'https://apply.workable.com/j/B76C11B977/apply',
          description: '<p>Build the rota.</p>',
          requirements: '<ul><li>Five years of Java</li></ul>',
          benefits: '<p>A pension.</p>',
        },
      ],
    },
    'acme',
  );

  assert.equal(workable.rows.length, 1);
  assert.equal(workable.rows[0].id, 'workable-B76C11B977');
  assert.equal(workable.rows[0].company, 'Acme Ltd', 'the employer names itself once, at the root');
  assert.equal(workable.rows[0].location, 'London, England, United Kingdom, Remote');
  assert.equal(workable.rows[0].contract, 'Full-time');
  assert.equal(workable.rows[0].posted, '2026-07-10', 'when it went up, not when the record was created');
  assert.equal(workable.rows[0].url, 'https://apply.workable.com/j/B76C11B977', 'the advert, not the form');
  // The requirements are the half a fit assessment exists to read, and Workable
  // is the second host to keep them out of `description`.
  assert.match(workable.rows[0].description, /Five years of Java/);
  assert.match(workable.rows[0].description, /A pension/);

  assert.equal(
    jobsFromWorkable({ name: 'Acme', jobs: [] }, 'acme').rows.length,
    0,
    'an account with nothing posted is empty rather than an error — the one thing Workable cannot tell you apart from',
  );
  assert.equal(jobsFromWorkable({ jobs: [{ title: 'Backend Engineer', shortcode: 'x1' }] }, 'acme-co').rows[0].company, 'Acme Co', 'no name at the root falls back to the token');
  assert.deepEqual(jobsFromWorkable(null, 'acme'), { rows: [], elsewhere: 0 });
  assert.deepEqual(jobsFromWorkable({ jobs: 'lots' }, 'acme'), { rows: [], elsewhere: 0 });
}

/* -- one board, written as one string -------------------------------------- */
{
  // `--boards globex,lever:hooli` is one argument, so the host travels with
  // the token rather than in a parallel list that can get out of step.
  assert.deepEqual(boardSpec('globex'), { host: 'greenhouse', token: 'globex' }, 'a bare token is Greenhouse, as it always was');
  assert.deepEqual(boardSpec('lever:hooli'), { host: 'lever', token: 'hooli' });
  assert.deepEqual(boardSpec(' ASHBY : Open-AI '), { host: 'ashby', token: 'Open-AI' }, 'spacing and case are the caller typing, not a different board');

  assert.deepEqual(boardSpec('workable:acme'), { host: 'workable', token: 'acme' });
  assert.equal(boardSpec('indeed:acme'), null, 'a host nothing here can read is refused, not guessed at');
  assert.equal(boardSpec('lever:'), null, 'a host with no token names no board');
  assert.equal(boardSpec(''), null);

  // The SSRF guard, at the one door a list of boards comes through. A token
  // carrying a slash, a dot or an at-sign could move the path, the host or the
  // credentials of the request this makes from inside its own network.
  for (const bad of ['a/b', 'a.b', 'a@b', 'a:b', 'a%2f', '../etc', '-lead', 'x'.repeat(62)]) {
    assert.equal(boardSpec(`lever:${bad}`), null, `${bad} is not a board token`);
  }

  for (const [name, host] of Object.entries(BOARDS)) {
    assert.ok(host.url('acme').startsWith('https://'), `${name} is fetched over https`);
    assert.ok(!host.url('acme').includes('undefined'));
    assert.deepEqual(host.parse(null, 'acme', {}), { rows: [], elsewhere: 0 }, `${name} answering nothing is not a crash`);
  }
}

/* -- an application back to the advert it was written against -------------- */
{
  const job = (over) => coerceJob({ title: 'Backend Engineer', company: 'Initech', description: 'x', ...over });

  const initech = job({ id: 'greenhouse-1', url: 'https://boards.greenhouse.io/initech/jobs/1' });
  const globex = job({ id: 'greenhouse-2', company: 'Careers at Globex', title: 'Support Engineer (Nights)' });
  const otherInitech = job({ id: 'greenhouse-3', title: 'Platform Engineer' });
  const inbox = [initech, globex, otherInitech];

  const { matched, ambiguous, unmatched } = matchApplications(
    [
      // The address identifies an advert where a title does not, and the
      // tracking parameter is exactly what `urlKey` exists to ignore.
      { id: 'a-url', url: 'https://boards.greenhouse.io/initech/jobs/1?gh_src=abc', company: 'Somebody Else', role: 'Whatever' },
      // No url, so company and role, with the careers-page furniture on one
      // side and different punctuation on the other.
      { id: 'a-name', company: 'Globex', role: 'Support Engineer - Nights' },
      { id: 'a-none', company: 'Nobody', role: 'Backend Engineer' },
    ],
    inbox,
  );

  assert.equal(matched.length, 2);
  assert.equal(matched[0].job.id, 'greenhouse-1', 'the address wins, whatever the company field says');
  assert.equal(matched[1].job.id, 'greenhouse-2', '"Careers at Globex" and "Support Engineer (Nights)" is the same advert');
  assert.deepEqual(ambiguous, []);
  assert.deepEqual(unmatched.map((a) => a.id), ['a-none'], 'an application with no advert in the inbox is reported, not forced');

  /* The one that matters. Two employers post "Backend Engineer" every week, and
     a wrong match here is a CV tailored against somebody else's advert. */
  const twice = matchApplications([{ id: 'a-two', company: 'Initech', role: 'Backend Engineer' }], [
    job({ id: 'greenhouse-4' }),
    job({ id: 'greenhouse-5' }),
  ]);
  assert.deepEqual(twice.matched, [], 'two rows fit, so nothing is written');
  assert.deepEqual(twice.ambiguous[0].jobs.map((j) => j.id), ['greenhouse-4', 'greenhouse-5']);

  assert.deepEqual(
    matchApplications([{ id: 'a-bare', company: 'Initech' }], inbox).unmatched.map((a) => a.id),
    ['a-bare'],
    'a company on its own is not enough to name an advert',
  );
}

/* -- the verdict, as an instruction to the writer -------------------------- */
{
  assert.equal(fitNotes(null, 'cv'), '', 'no verdict is no instruction, not an empty preamble');

  const fit = coerceFit({
    score: 60,
    level: 'amber',
    verdict: 'Worth a go.',
    strengths: ['Ten years of Java'],
    weaknesses: [],
    requirements: [
      { requirement: 'Java', level: 'green', evidence: 'Ten years of it' },
      { requirement: 'Kubernetes', level: 'amber', evidence: 'Docker in production' },
      { requirement: 'Kafka', level: 'red', evidence: 'Nothing in the record' },
    ],
  });

  const notes = fitNotes(fit, 'cv');
  assert.ok(notes.includes('Kubernetes'), 'amber is what to surface, so it is named');
  assert.ok(notes.includes('Docker in production'), 'with the evidence that backs it');
  assert.ok(notes.includes('Kafka'), 'red is named too');
  assert.ok(/Do NOT claim/.test(notes), 'and named as something never to claim');
  assert.ok(notes.indexOf('Kafka') > notes.indexOf('Do NOT claim'), 'the red list sits under the instruction that governs it');
  assert.ok(!/- Java/.test(notes), 'green needs no instruction: the record already carries it');
  assert.ok(notes.includes('Ten years of Java'), 'the strengths are what to lead with');

  const nothing = fitNotes(
    coerceFit({ score: 90, level: 'green', requirements: [{ requirement: 'Java', level: 'green', evidence: 'yes' }] }),
    'letter',
  );
  assert.equal(nothing, '', 'a verdict with nothing amber, nothing red and no strengths says nothing');
}

{
  /* -- seniority cap: the stack matched, the level did not ------------------ */
  const strong = (score) => coerceFit({ score, level: 'green', verdict: 'v', reasonsToPause: [] });
  const mid = { profile: { yearsExperience: 5 }, employment: [{ role: 'Developer' }, { role: 'Graduate Developer' }] };

  const staff = seniorityCap(strong(92), 'Senior Staff Software Engineer', mid);
  assert.equal(staff.level, 'amber', 'green is clamped to amber');
  assert.ok(staff.score <= 74, 'and the score to 74');
  assert.ok(staff.reasonsToPause.some((r) => /above the level/.test(r)), 'with the reason written down');
  assert.deepEqual(seniorityCap(staff, 'Senior Staff Software Engineer', mid), staff, 'running it twice changes nothing');
  assert.equal(seniorityCap(strong(88), 'Engineering Manager', mid).level, 'amber', 'Manager is capped');
  assert.equal(seniorityCap(strong(88), 'Tech Lead, Payments', mid).level, 'amber', 'Lead is capped');
  assert.equal(seniorityCap(strong(92), 'Backend Engineer III', mid).score, 92, 'an ordinary title is untouched');
  assert.equal(seniorityCap(strong(92), 'Principal Engineer', { ...mid, profile: { yearsExperience: 9 } }).score, 92, '8 years is exempt');
  assert.equal(
    seniorityCap(strong(92), 'Staff Engineer', { ...mid, employment: [{ role: 'Staff Engineer' }] }).score,
    92,
    'a record that holds the title is exempt',
  );

  /* -- sponsor register ----------------------------------------------------- */
  const index = sponsorIndex([
    'Globex Bank Ltd',
    'Globex Bank Limited',
    'Initech Platform Ltd',
    'Initechnology Services Ltd',
    'Apple Tree Nursery Ltd',
    'Apple Orchard Ltd',
    'Acme Technology Ltd',
    'Ab Ltd',
    'Ab Consulting Ltd',
    'Ab Cloud Ltd',
  ]);
  assert.equal(normaliseName('Hooli Payments (UK) Ltd.'), 'hooli payments');
  assert.equal(matchSponsor('Globex', index).verdict, 'yes', 'a whole-word prefix of one entry is a yes');
  assert.match(matchSponsor('Globex', index).note, /Globex Bank.*not mean willing/, 'it names the legal name and the caveat');
  assert.equal(matchSponsor('Initech', index).name, 'Initech Platform Ltd', 'Initech does not claim Initechnology');
  assert.equal(matchSponsor('Globex Bank', index).verdict, 'yes', 'an exact match after stripping suffixes');
  assert.equal(matchSponsor('Apple', index).verdict, 'unknown', 'several candidates is unknown');
  assert.match(matchSponsor('Apple', index).note, /Apple Tree Nursery/, 'and names them');
  assert.equal(matchSponsor('Contoso Foods', index).verdict, 'unknown', 'a miss is unknown, never no');
  assert.match(matchSponsor('Contoso', index).note, /check the legal name/);
  assert.equal(matchSponsor('Ab', index).verdict, 'yes', 'a short name matches only exactly');
  assert.equal(matchSponsor('Ab', sponsorIndex(['Ab Consulting Ltd'])).verdict, 'unknown', 'and never by prefix');
  const csv = [
    'Organisation Name,Town/City,County,Type & Rating,Route',
    '"Foo, Bar Ltd",Leeds,,A rating,Skilled Worker',
    'Baz Ltd,Hull,,A rating,Seasonal Worker',
  ].join('\r\n');
  assert.deepEqual(skilledWorkerNames(csv), ['Foo, Bar Ltd'], 'the CSV keeps Skilled Worker rows and honours quoted commas');
}

console.log('jobs: all checks passed');
