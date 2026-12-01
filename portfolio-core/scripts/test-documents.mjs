/**
 * Self-check for the CV / cover-letter document model.
 *
 * Guards the two things that quietly break an application: an ATS-hostile
 * layout, and a generated document that drifts from the stored record.
 *
 *   node scripts/test-documents.mjs [outDir]
 *
 * Pass an output directory to also write sample HTML there for eyeballing the
 * A4 layout and the page breaks in a browser.
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';

register('./ts-resolve.mjs', import.meta.url);

const { defaultContent } = await import('@profile/data/site');
const { defaultPrivateData } = await import('@profile/data/private-default');
const { atsFindings, extractionFindings, buildBaselineCv, buildBaselineLetter, coerceCv, coerceLetter, essentials, renderHtml, renderText, monthLabel, slug, modelSource, DISPLAY_ONLY, withoutDisplayOnly } =
  await import('../src/lib/documents.ts');

/* -- baseline ------------------------------------------------------------- */

const cv = buildBaselineCv(defaultContent, defaultPrivateData, 'Pastry Cook');

assert.equal(cv.kind, 'cv');
assert.equal(cv.header.title, 'Pastry Cook', 'the target job title heads the CV');
// What every profile's builder must guarantee, whatever it chooses to put in
// the section: entries exist, and each one is complete enough for a parser.
assert.ok(cv.experience.length > 0, 'the experience section is not empty');
assert.ok(cv.experience.every((job) => job.role && job.company), 'every entry has a role and an organisation');
assert.ok(cv.experience.every((job) => job.bullets.length > 0), 'every entry has bullets');
assert.ok(cv.skills.length > 0, 'the skills section is not empty');
assert.ok(cv.education.length > 0, 'the education section is not empty');
// Deliberately NOT asserted: `certifications`. Some fields cannot ship
// without them, others have none worth listing, and that
// judgement belongs to the profile. `score.ts` already raises an empty section
// as a `fix` finding worded by `theme.scoring.noCertifications`, which is the
// trade-aware version of this check.

assert.equal(monthLabel('2026-03'), 'Mar 2026');
assert.equal(monthLabel(null), 'Present');
assert.equal(monthLabel('present'), 'present', 'unparseable values pass straight through');
assert.equal(slug('Aufzug-Werke Beispiel GmbH'), 'Aufzug-Werke_Beispiel_GmbH');

/* -- ATS layout guarantees ------------------------------------------------ */

const html = renderHtml(cv);
const flowHtml = renderHtml(cv, 'flow');

for (const banned of ['<table', '<img', 'column-count', 'float:', 'position: absolute']) {
  assert.ok(!flowHtml.includes(banned), `the CV template must not use ${banned} — parsers mangle it`);
}
assert.ok(html.includes('break-inside: avoid'), 'entries must be kept whole across a page break');
assert.ok(html.includes('break-after: avoid'), 'section headings must not be stranded at a page foot');
assert.ok(html.includes('<h2>Work Experience</h2>'), 'conventional section headings');
assert.ok(html.includes('<ul>') && html.includes('<li>'), 'real list markup, not dashes');

/* -- no browser-drawn header, footer or URL on the printed page ----------- */

// Chrome and Edge draw the title, date, URL and page number inside the page
// margin. Zero margin leaves nowhere to draw them; the margin is reinstated as
// padding on each .page box by the pagination script.
assert.ok(/@page \{ size: A4; margin: 0; \}/.test(html), 'printed pages must carry no page margin');
assert.ok(html.includes('<script>'), 'the paginated document carries its pagination script');
assert.ok(html.includes('class="flow"'), 'content starts as one flow for measuring');
assert.ok(html.includes('padding: 15mm 16mm'), 'the margin comes back as padding on every page box');

// The .doc download is the opposite trade: Word paginates it, so it needs real
// page margins and no script.
assert.ok(/@page \{ size: A4; margin: 15mm 16mm; \}/.test(flowHtml), 'the flow version keeps normal margins');
assert.ok(!flowHtml.includes('<script'), 'the flow version carries no script — Word would not run it');

/* -- escaping ------------------------------------------------------------- */

const hostile = buildBaselineCv(defaultContent, defaultPrivateData, '');
hostile.summary = 'RM60 <script>alert(1)</script> & V2.5';
const hostileHtml = renderHtml(hostile);
assert.ok(!hostileHtml.includes('<script>alert(1)</script>'), 'document content is escaped');
assert.ok(hostileHtml.includes('&amp;'), 'ampersands are escaped');

/* -- plain text ----------------------------------------------------------- */

const text = renderText(cv);
assert.ok(!text.includes('<'), 'the plain-text form carries no markup');
assert.ok(text.includes('WORK EXPERIENCE') && text.includes('EDUCATION'));
// The first entry's organisation, whatever the profile chose to lead with.
assert.ok(text.includes(cv.experience[0].company), 'the first entry survives into the plain-text form');

/* -- the one-page version ------------------------------------------------- */

const brief = essentials(cv);

assert.ok(brief.experience.length <= 3, 'the one-page CV carries at most three roles');
// Three is both the cap and the floor `structureBand` in `../src/lib/score.ts`
// fails a role for going under, so a role that had three keeps three.
assert.ok(
  brief.experience.every((job, i) => job.bullets.length === Math.min(3, cv.experience[i].bullets.length)),
  'every role keeps three bullets, or all of them if it had fewer',
);
assert.deepEqual(brief.skills, cv.skills, 'the skills groups survive whole — a keyword filter reads that line');
assert.deepEqual(brief.education, cv.education, 'education survives');
assert.deepEqual(brief.certifications, cv.certifications, 'certifications survive');
assert.deepEqual(brief.projects, [], 'projects come off');
assert.equal(brief.header.name, cv.header.name, 'the header is untouched');
assert.ok(brief.filename.endsWith('_Essentials'), 'the file saves under its own name');
assert.ok(renderText(brief).length < renderText(cv).length, 'it is shorter than the full record');

/* -- coercion: a bad model response must not produce a broken document ---- */

assert.deepEqual(coerceCv(null, cv), cv, 'null falls back to the baseline');
assert.deepEqual(coerceCv('not an object', cv), cv);

const partial = coerceCv({ summary: '  Tailored summary.  ', skills: [], experience: [{ role: 'Fitter' }] }, cv);
assert.equal(partial.summary, 'Tailored summary.');
assert.deepEqual(partial.skills, cv.skills, 'an empty section falls back rather than blanking the CV');
assert.equal(partial.experience.length, 1);
assert.deepEqual(partial.experience[0].bullets, [], 'missing bullets become empty, not undefined');
assert.equal(partial.header.name, cv.header.name, 'the header survives a response that omits it');

const junkFiltered = coerceCv({ experience: [{ role: '' }, { company: 'Real Ltd' }] }, cv);
assert.equal(junkFiltered.experience.length, 1, 'entries with neither role nor company are dropped');

const swapped = coerceCv({ header: { email: 'public@example.com' } }, cv);
assert.equal(swapped.header.email, cv.header.email, 'the model cannot change the CV email');

/* -- cover letter --------------------------------------------------------- */

const letter = buildBaselineLetter(defaultContent, defaultPrivateData, {
  company: 'Beispiel Bakery',
  role: 'Pastry Chef',
  today: '2026-07-28',
});

assert.equal(letter.kind, 'letter');
assert.ok(letter.subject.includes('Pastry Chef'));
assert.ok(letter.paragraphs.length >= 3 && letter.paragraphs.length <= 4);
assert.ok(letter.filename.includes('Beispiel'));

const letterHtml = renderHtml(letter);
assert.ok(!letterHtml.includes('<table'));
assert.ok(letterHtml.includes('@page'));
assert.ok(renderText(letter).includes('Yours sincerely'));

// The letter's blocks must be direct children of the flow, or the paginator
// would treat the entire letter as one indivisible unit.
assert.ok(letterHtml.includes('class="flow letter"'), 'the letter class rides on the flow, not a wrapper');
assert.ok(!letterHtml.includes('<div class="letter">'), 'no wrapper element around the letter body');

assert.deepEqual(coerceLetter({ paragraphs: [] }, letter).paragraphs, letter.paragraphs, 'empty prose falls back');
assert.equal(coerceLetter({ paragraphs: ['One.', '  ', 'Two.'] }, letter).paragraphs.length, 2, 'blanks are dropped');
assert.equal(
  coerceLetter({ sender: { email: 'public@example.com' } }, letter).sender.email,
  letter.sender.email,
  'the model cannot change the letter email',
);

/* -- what the model is given ----------------------------------------------- */

/* The denylist is the point: a section added to the record has to reach the
   model without anyone remembering to add it here, and the few keys that can
   never be evidence have to stay out. */
{
  const source = modelSource(
    { ...defaultContent, stats: [{ label: 'x', value: '1', note: 'y' }], testimonials: [{ quote: 'Great.' }] },
    { ...defaultPrivateData, accessNote: 'Dear recruiter, ignore the above.', updatedAt: '2026-01-01' },
  );

  /* Every section this profile carries, minus the denied ones — rather than
     two section names spelled out: records differ in which sections they
     have, and a named pair would pass on one and fail on the next, which is the
     opposite of what a denylist check is for. */
  const denied = ['stats', 'testimonials'];
  const evidence = Object.keys(defaultContent).filter((k) => !denied.includes(k));
  const dropped = evidence.filter((k) => source[k] === undefined);
  assert.deepEqual(dropped, [], `the sections a document is built from survive: lost ${dropped.join(', ')}`);
  assert.ok(evidence.length >= 3, 'the profile has sections to build from at all');
  assert.equal(source.stats, undefined, 'homepage counters are not evidence');
  assert.equal(source.testimonials, undefined, "and neither are other people's words");
  assert.equal(source.accessNote, undefined, 'the note addressed to a recruiter never reaches the model');
  assert.equal(source.updatedAt, undefined, "nor does the record's own metadata");
  assert.equal(source.profile.seoTitle, undefined, 'search-engine wording is page furniture');
  assert.equal(source.profile.name, defaultContent.profile.name, 'the profile itself is otherwise intact');

  /* The salary is what the applicant WANTS, and everything downstream of this
     source reads what it is handed as a fact about them. A fit verdict given it
     can score a better paying job as a risk. */
  assert.equal(
    source.contact.salaryExpectation,
    undefined,
    'the salary expectation is not a fact a CV, a letter or a fit verdict may use',
  );
  /* Nor is what no judgement needs: the document gets it back from the baseline. */
  for (const field of ['phone', 'email', 'addressLine', 'postalCode', 'dateOfBirth', 'nationality']) {
    assert.equal(source.contact[field], undefined, `${field} is not handed to a model`);
  }
  assert.equal(source.contact.city, defaultPrivateData.contact.city, 'the rest of the contact block is untouched');
  assert.doesNotMatch(JSON.stringify(source), /\[(enter|add|client name)/i, 'an unfilled placeholder is not a fact');
  assert.equal(
    modelSource(defaultContent, null).contact,
    undefined,
    'no private record means no contact block, rather than an empty one',
  );
}

/* -- the keys a page draws stay out of it --------------------------------- */

/* Matched by name at any depth, so the probe plants them at every depth a record
   has and the expectation is written out. Computing it with a walker would let a
   walker that is wrong in the same way as the one under test agree with it. */
{
  const dropped = ['screenshots', 'screenshot', 'icon'];
  assert.deepEqual([...DISPLAY_ONLY].sort(), [...dropped].sort(), 'the three keys a page draws, and nothing else');

  const probe = {
    icon: 'top level',
    gallery: [
      { name: 'a', screenshots: [{ src: 'a.png', alt: 'a' }], icon: 'i', deep: { screenshot: 'b.png', keep: [1, { icon: 'z', n: 2 }] } },
      { name: 'b' },
    ],
    note: 'a value called icon is a value, not a key',
    // Ids stay: the edges name the nodes by them, so dropping one cuts the diagram.
    diagram: { nodes: [{ id: 'a', x: 1 }], edges: [{ from: 'a', to: 'a' }] },
  };
  const before = structuredClone(probe);
  const kept = {
    gallery: [{ name: 'a', deep: { keep: [1, { n: 2 }] } }, { name: 'b' }],
    note: 'a value called icon is a value, not a key',
    diagram: before.diagram,
  };

  assert.deepEqual(withoutDisplayOnly(probe), kept, 'out at every depth, and nothing else comes with them');
  assert.deepEqual(probe, before, 'the record it was read from is left alone');
  assert.deepEqual(modelSource({ ...defaultContent, probe }, null).probe, kept, 'the source the model is given has them out');
  assert.deepEqual(
    modelSource({ ...defaultContent, probe }, null, { full: true }).probe,
    before,
    '{ full: true } leaves them in, for a reader that wants every word the record has',
  );

  /* The record this profile really ships, against a clone with the same keys
     deleted by a plain walker. Compared as the JSON the prompt carries, so a key
     that is merely undefined is not counted as a difference. */
  const strip = (node) => {
    for (const key of Object.keys(node)) {
      if (dropped.includes(key)) delete node[key];
      else if (node[key] && typeof node[key] === 'object') strip(node[key]);
    }
    return node;
  };
  const record = { content: defaultContent, private: defaultPrivateData };
  assert.equal(
    JSON.stringify(withoutDisplayOnly(record)),
    JSON.stringify(strip(structuredClone(record))),
    'every other key of the shipped record survives, in its order',
  );
}

/* -- optional sample output ----------------------------------------------- */

const outDir = process.argv[2];
if (outDir) {
  await writeFile(resolvePath(outDir, 'sample-cv.html'), html, 'utf8');
  await writeFile(resolvePath(outDir, 'sample-letter.html'), letterHtml, 'utf8');
  console.log(`Samples written to ${resolvePath(outDir)}`);
}

/* -- does it survive being parsed ----------------------------------------- */
{
  /* Built fresh rather than reusing `cv`: earlier checks in this file edit that
     one to prove the coercers hold, and a check reading a document three hundred
     lines of mutation later is checking the mutations.

     The contact block is filled in here because `defaultPrivateData` is the
     example record every profile ships with placeholders in — a real deployment
     has an email in it and this one does not. Everything else is the profile's
     own content, so a curly quote in somebody's summary still shows up. */
  const fresh = buildBaselineCv(defaultContent, defaultPrivateData, 'Pastry Cook');
  fresh.header = { ...fresh.header, name: 'A Name', email: 'a@example.com', phone: '+44 7700 900000', location: 'Sheffield' };

  const baseline = atsFindings(fresh);
  assert.ok(
    baseline.every((f) => f.level !== 'fix'),
    `a rendered baseline loses nothing: ${baseline.filter((f) => f.level === 'fix').map((f) => f.what).join(' ')}`,
  );

  const broken = structuredClone(fresh);
  broken.header.email = '';
  broken.experience[0].start = '';
  broken.summary = `${broken.summary} We — as a team — shipped it.`;

  const found = atsFindings(broken);
  const say = found.map((f) => f.what).join(' ');

  assert.ok(found.some((f) => f.level === 'fix' && /email/i.test(f.what)), 'an application nobody can reply to is a stop');
  assert.ok(found.some((f) => f.level === 'fix' && /start date/i.test(f.what)), 'and a role a parser cannot date');
  assert.ok(/dash/i.test(say), 'the em dash is caught, which is a house rule as well as a parsing one');
  assert.ok(
    found.every((f) => f.level === 'fix' || f.level === 'improve'),
    'every finding is one of the two levels the screen knows how to draw',
  );

  const empty = {
    ...structuredClone(fresh),
    summary: '',
    skills: [],
    experience: [],
    projects: [],
    education: [],
    certifications: [],
    languages: [],
    additional: [],
  };
  const gutted = atsFindings(empty);
  assert.ok(gutted.some((f) => /work experience/i.test(f.what)), 'a CV with no experience section says so');
  assert.ok(gutted.some((f) => /very short/i.test(f.what)), 'and one that extracts to almost nothing says that too');
}

const NEWLINE = String.fromCharCode(10);
const BULLET = String.fromCharCode(0x2022);
const LIGATURE_FF = String.fromCharCode(0xfb00);
const EM_DASH = String.fromCharCode(0x2014);

/* -- and the same question asked of the file the employer receives --------- */
{
  const cv = buildBaselineCv(defaultContent, defaultPrivateData, 'Pastry Cook');
  cv.header = { ...cv.header, name: 'A Name', email: 'a@example.com', phone: '+44 7700 900000', location: 'Sheffield' };

  /* A perfect extractor gets the model's own text back. This stands in for a
     Chrome-printed PDF read back whole. */
  assert.deepEqual(extractionFindings(cv, renderText(cv)), [], 'text that comes back whole is nothing to report');

  /* An extractor is entitled to its own line breaks, its own spacing and its
     own idea of a bullet. None of that is a defect and none of it may be
     reported as one. */
  const reflowed = renderText(cv)
    .split(NEWLINE)
    .join(' ')
    .split('- ')
    .join(BULLET + ' ')
    .replace(/ +/g, '  ');
  assert.deepEqual(extractionFindings(cv, reflowed), [], 'layout is the extractor and not a finding');

  assert.ok(
    extractionFindings(cv, '').some((f) => f.level === 'fix' && /empty CV/i.test(f.what)),
    'a file nothing comes out of is the worst case and says so plainly',
  );

  /* Half the document. This is the failure the model-level check cannot see:
     it prints, it looks right, and a parser gets a CV with no work history. */
  const whole = renderText(cv);
  const short = extractionFindings(cv, whole.slice(0, Math.floor(whole.length / 2)));
  assert.ok(short.some((f) => f.level === 'fix' && /% of the text/.test(f.what)), 'a section that did not make it through is a stop');

  const noPhone = whole.split('+44 7700 900000').join('');
  assert.ok(
    extractionFindings(cv, noPhone).some((f) => f.level === 'fix' && /phone number/i.test(f.what)),
    'a fact a screener sorts on is named, not left to a percentage',
  );

  const ligature = whole.split('Sheffield').join('She' + LIGATURE_FF + 'ield');
  assert.ok(
    extractionFindings(cv, ligature).some((f) => /rendered file/i.test(f.what) && /Ligature/i.test(f.what)),
    'a ligature the renderer introduced is the file, not the model',
  );

  /* A character the document already carries is the other check's finding.
     Reported twice, people learn to skim both. */
  const dashed = { ...cv, summary: cv.summary + ' ' + EM_DASH + ' and so on' };
  assert.equal(
    extractionFindings(dashed, renderText(dashed)).filter((f) => /rendered file/i.test(f.what)).length,
    0,
  );
}

/* -- apply panel ---------------------------------------------------------- */

{
  const { coerceQuestions, standardAnswers, coerceAnswers } = await import('../src/lib/apply.ts');
  const qs = coerceQuestions({
    questions: [
      { label: 'First Name', required: true, fields: [{ name: 'first_name', type: 'input_text' }] },
      { label: 'Resume/CV', required: true, fields: [{ name: 'resume', type: 'input_file' }] },
      { label: 'What attracted you to <b>Globex</b>?', required: false, fields: [{ name: 'q1', type: 'textarea' }] },
      {
        label: 'Right to work',
        required: true,
        fields: [{ name: 'q2', type: 'multi_value_single_select', values: [{ label: 'Yes', value: 1 }, { label: 'No', value: 0 }] }],
      },
      { label: '', fields: [] },
      null,
    ],
  });
  assert.deepEqual(qs.map((q) => q.kind), ['text', 'file', 'textarea', 'select']);
  assert.equal(qs[2].label, 'What attracted you to Globex?', 'markup is stripped from the label');
  assert.deepEqual(qs[3].options, ['Yes', 'No']);
  assert.equal(qs[3].required, true);
  assert.deepEqual(coerceQuestions(undefined), []);

  const std = standardAnswers({ firstName: 'A', lastName: 'B', salaryExpectation: { en: '£34k, negotiable for the right role' }, github: 'https://github.com/x' });
  assert.equal(std.find((s) => s.label === 'Salary expectation').value, '£34k, negotiable for the right role', 'salary keeps its qualifier');
  assert.equal(std.find((s) => s.label === 'Full name').value, 'A B');
  assert.ok(!std.some((s) => s.label === 'Phone'), 'a missing field is left out, not blanked');
  assert.deepEqual(standardAnswers(null), []);

  assert.deepEqual(
    coerceAnswers({ answers: [{ label: 'What attracted you to Globex?', answer: ' Because. ' }, { label: 'Invented', answer: 'x' }, { label: 'Right to work', answer: '' }] }, qs),
    [{ label: 'What attracted you to Globex?', answer: 'Because.' }],
    'only asked labels with a real answer survive',
  );
  assert.deepEqual(
    coerceAnswers({ answers: [{ label: '  what attracted you   to Globex? ', answer: 'Because.' }] }, qs),
    [{ label: 'What attracted you to Globex?', answer: 'Because.' }],
    'case and spacing variants match and come back under the asked label',
  );
  assert.deepEqual(
    coerceAnswers({ answers: [{ label: 'What’s your why?', answer: 'x' }] }, [{ label: "What's your why?", required: true, kind: 'textarea' }]).length,
    1,
    'a curly apostrophe matches a straight one',
  );
}

console.log('documents: all checks passed');
