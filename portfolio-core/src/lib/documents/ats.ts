import type { ApplicationDocument } from './types';

/* -------------------------------------------------------------------------- */
/* does it survive being parsed                                                */
/* -------------------------------------------------------------------------- */

export interface AtsFinding {
  /** `fix` is a document that will lose something. `improve` is a document that might. */
  level: 'fix' | 'improve';
  what: string;
}

/**
 * Characters that arrive from a model or a paste and do not survive the trip.
 *
 * Not a style rule. A curly quote, a ligature and a non-breaking space all
 * extract as something other than what they look like — the ligature as one
 * glyph where two letters were, which is how "identified" stops matching a
 * search for "identified" — and the em dash is the one this record has a
 * standing objection to for a different reason again.
 *
 * Deliberately narrow. Accented letters in a name or an employer are correct
 * and every parser written this century handles them; flagging them would be
 * telling somebody their own name is a defect.
 */
const MANGLES: { pattern: RegExp; what: string }[] = [
  { pattern: /[‘’“”]/, what: 'Curly quotes. They extract inconsistently — use straight ones.' },
  { pattern: /[–—]/, what: 'En or em dashes. Use a hyphen, or rewrite the sentence without one.' },
  { pattern: /[ﬀ-ﬆ]/, what: 'Ligatures (ﬁ, ﬂ). One glyph where two letters were, so the word stops matching a search.' },
  { pattern: / /, what: 'Non-breaking spaces. They come through as one word joined to the next.' },
  { pattern: /[•●▪·]/, what: 'A bullet character typed into the text. The list markup already draws bullets.' },
  { pattern: /\t/, what: 'Tab characters. Column alignment is the thing that parses worst of all.' },
  { pattern: /[\u{1f300}-\u{1faff}\u{2600}-\u{27bf}]/u, what: 'Emoji. They carry meaning visually and nothing at all in a text extraction.' },
];

/**
 * The mechanical check, before the document goes anywhere.
 *
 * Deliberately not a model call and deliberately not an opinion. Everything
 * here is a fact about the text: an address block a parser can find, dates it
 * can read, characters that survive extraction. The prose is somebody else's
 * job — `critique.ts` asks whether the document is true and whether a recruiter
 * would put it down, which is a different question and an expensive one.
 *
 * It costs nothing, so nothing asks for it: the screen runs it on whatever is
 * on screen. A check behind a button is a check that gets skipped on the draft
 * that is already late, which is exactly the draft that needs it.
 */
export function atsFindings(doc: ApplicationDocument): AtsFinding[] {
  const found: AtsFinding[] = [];
  const text = renderText(doc);

  const contact =
    doc.kind === 'cv'
      ? { name: doc.header.name, email: doc.header.email, phone: doc.header.phone, where: doc.header.location }
      : { name: doc.sender.name, email: doc.sender.email, phone: doc.sender.phone, where: doc.sender.addressLines.join(' ') };

  if (!contact.name.trim()) found.push({ level: 'fix', what: 'No name in the contact block.' });
  /* Not a validating pattern — that argument has no end. What is being caught
     is an empty field or a placeholder that was never filled in, both of which
     leave an application nobody can reply to. */
  if (!/@/.test(contact.email)) found.push({ level: 'fix', what: 'No email address a parser can find.' });
  if (!/\d/.test(contact.phone)) found.push({ level: 'improve', what: 'No phone number. Some portals make it a required field.' });
  if (!contact.where.trim()) found.push({ level: 'improve', what: 'No location. It is the first filter on most boards.' });

  for (const { pattern, what } of MANGLES) {
    if (pattern.test(text)) found.push({ level: 'improve', what });
  }

  if (doc.kind === 'cv') {
    /* A role whose dates a parser cannot read is a role that lands in the pile
       with no dates at all, and "how long were they there" is the first
       question the pile is sorted by. `monthLabel` is what writes these, so a
       failure here is a role that came in from a hand edit or from JSON. */
    const undated = doc.experience.filter((role) => !role.start.trim());
    if (undated.length) {
      found.push({
        level: 'fix',
        what: `${undated.length} ${undated.length === 1 ? 'role has' : 'roles have'} no start date: ${undated
          .map((role) => role.role || role.company || 'untitled')
          .join(', ')}.`,
      });
    }

    if (!doc.experience.length) found.push({ level: 'fix', what: 'No work experience section.' });
    if (!doc.skills.length) found.push({ level: 'improve', what: 'No skills section. It is what a keyword match reads first.' });
    if (!doc.summary.trim()) found.push({ level: 'improve', what: 'No summary. It is the only part of a CV read in full.' });
  }

  /* Length last, because it is the one that is about the whole document rather
     than a part of it. Under this and something failed to render; a CV that
     extracts to four hundred characters is a CV a screener will read as empty. */
  if (text.replace(/\s+/g, ' ').trim().length < (doc.kind === 'cv' ? 800 : 400)) {
    found.push({ level: 'fix', what: 'The extracted text is very short. Something did not render — check the preview.' });
  }

  return found;
}

/**
 * The same question asked of the file the employer actually receives.
 *
 * `atsFindings` reads the document model, which is everything that will be
 * rendered and nothing about whether it survives the rendering. The renderer is
 * single column, with real list markup and a real text layer, precisely so that
 * a parser gets the text back out of the PDF — but "should" and "measured" are
 * different words, and the failure this catches is the expensive one: a CV that
 * looks right, prints right, and extracts as half of itself.
 *
 * `extracted` is whatever a text extractor got out of the rendered file.
 * Nothing here produces it: this is a comparison, and what produced the text is
 * the caller's business. @see `scripts/render-document.mjs --pdf`.
 *
 * The comparison is made on letters and digits only. A PDF extractor is
 * entitled to its own idea of where the line breaks go, how much space is
 * between two columns, and whether a bullet is a character or a layout, and
 * none of that is a defect. What is a defect is a word that is not there.
 */
export function extractionFindings(doc: ApplicationDocument, extracted: string): AtsFinding[] {
  const found: AtsFinding[] = [];
  const letters = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '');

  const want = letters(renderText(doc));
  const got = letters(extracted);

  if (!got) {
    found.push({ level: 'fix', what: 'Nothing came back out of the file. A parser reads this as an empty CV.' });
    return found;
  }

  /* Proportion rather than a character count, because a tailored CV is any
     length. Two thirds is deliberately generous: an extractor that drops a
     header, a footer and every bullet glyph is still fine, and one that returns
     half the document has lost a section. */
  const share = got.length / Math.max(want.length, 1);
  if (share < 0.66) {
    found.push({
      level: 'fix',
      what: `Only ${Math.round(share * 100)}% of the text comes back out of the file. A section is not making it through.`,
    });
  }

  /* Ligatures only, of everything `MANGLES` lists.
     The rest of that list is about what somebody typed into a document, and an
     extractor is entitled to answer with a bullet character where the markup
     drew a bullet, a tab where two columns were, and a non-breaking space
     wherever it likes. None of that loses a word. A ligature does: `ﬁ` is one
     glyph where two letters were, so "identified" stops matching a search for
     it, and it is introduced by the rendering rather than by the author.

     Written down because the first version of this check reported the bullet
     and its own test caught it, which is what a test for a check is for. */
  const ligature = MANGLES.find((mangle) => /Ligature/.test(mangle.what));
  if (ligature && ligature.pattern.test(extracted) && !ligature.pattern.test(renderText(doc))) {
    found.push({ level: 'improve', what: `The rendered file, not the text: ${ligature.what}` });
  }

  /* The facts a screener sorts on. Everything else in a CV is prose that can
     lose a word to a line break without costing anything; a missing employer,
     a missing date or a missing email is the row filed wrong. */
  const facts: { label: string; value: string }[] =
    doc.kind === 'cv'
      ? [
          { label: 'the name', value: doc.header.name },
          { label: 'the email address', value: doc.header.email },
          { label: 'the phone number', value: doc.header.phone },
          ...doc.experience.flatMap((role) => [
            { label: `the employer "${role.company}"`, value: role.company },
            { label: `the dates for "${role.company}"`, value: role.start },
          ]),
        ]
      : [
          { label: 'the name', value: doc.sender.name },
          { label: 'the email address', value: doc.sender.email },
          { label: 'the employer being written to', value: doc.recipient.company },
        ];

  const lost = facts.filter((fact) => letters(fact.value) && !got.includes(letters(fact.value)));
  for (const fact of lost) {
    found.push({ level: 'fix', what: `${fact.label} does not come back out of the file.` });
  }

  return found;
}

/**
 * Plain text, for pasting into an application form's free-text box. Many ATS
 * portals ask you to paste the CV as well as upload it, and the pasted copy is
 * what actually gets indexed.
 */
export function renderText(doc: ApplicationDocument): string {
  if (doc.kind === 'letter') {
    return [
      ...[doc.sender.name, ...doc.sender.addressLines, doc.sender.phone, doc.sender.email, doc.sender.linkedin].filter(
        Boolean,
      ),
      '',
      ...[doc.recipient.name, doc.recipient.company, ...doc.recipient.addressLines].filter(Boolean),
      '',
      doc.date,
      '',
      doc.subject,
      '',
      doc.greeting,
      '',
      ...doc.paragraphs.flatMap((p) => [p, '']),
      doc.closing,
      '',
      doc.signature,
    ]
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const lines: string[] = [doc.header.name];
  if (doc.header.title) lines.push(doc.header.title);
  const contactBits = [doc.header.location, doc.header.phone, doc.header.email, doc.header.linkedin].filter(Boolean);
  if (contactBits.length) lines.push(contactBits.join(' | '));

  const heading = (text: string) => lines.push('', text.toUpperCase(), '');

  if (doc.summary) {
    heading('Professional Summary');
    lines.push(doc.summary);
  }

  if (doc.skills.length) {
    heading('Key Skills');
    for (const group of doc.skills) lines.push(`${group.label}: ${group.items.join(', ')}`);
  }

  if (doc.experience.length) {
    heading('Work Experience');
    for (const job of doc.experience) {
      const dates = [job.start, job.end].filter(Boolean).join(' - ');
      lines.push(`${job.role}${dates ? ` | ${dates}` : ''}`);
      const meta = [job.company, job.location].filter(Boolean).join(', ');
      if (meta) lines.push(meta);
      for (const bullet of job.bullets) lines.push(`- ${bullet}`);
      lines.push('');
    }
  }

  if (doc.projects?.length) {
    heading('Projects');
    for (const project of doc.projects) {
      const head = [project.role, project.period].filter(Boolean).join(' | ');
      lines.push(`${project.name}${head ? ` | ${head}` : ''}`);
      const meta = [project.stack.join(', '), project.url].filter(Boolean).join(' | ');
      if (meta) lines.push(meta);
      for (const bullet of project.bullets) lines.push(`- ${bullet}`);
      lines.push('');
    }
  }

  if (doc.education.length) {
    heading('Education');
    for (const e of doc.education) {
      lines.push(`${e.qualification}${e.period ? ` | ${e.period}` : ''}`);
      lines.push([e.institution, e.location].filter(Boolean).join(', '));
      if (e.note) lines.push(e.note);
      lines.push('');
    }
  }

  if (doc.certifications.length) {
    heading('Licences, Certifications and Training');
    for (const c of doc.certifications) lines.push(`- ${[c.title, c.issuer, c.date].filter(Boolean).join(' - ')}`);
  }

  if (doc.languages.length) {
    heading('Languages');
    lines.push(doc.languages.join('; '));
  }

  if (doc.additional.length) {
    heading('Additional Information');
    for (const a of doc.additional) lines.push(`${a.label}: ${a.value}`);
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
