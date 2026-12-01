/**
 * CV scoring.
 *
 * Answers one question: if this CV is dropped into an employer's ATS and then
 * read for thirty seconds by a human, how well does it do? Everything here is
 * deterministic and runs in the browser — no API call, no cost, no waiting —
 * so the score can update on every keystroke and every kept or discarded
 * change.
 *
 * The five bands, and why they exist:
 *
 *   advert     what the ATS actually filters on: does the CV use the advert's
 *              own words for things the applicant genuinely does.
 *   evidence   what a human reads: bullets that start with a verb and carry a
 *              number, rather than a list of nouns.
 *   structure  the fields a parser expects to find, and finds missing more
 *              often than anyone expects.
 *   length     an unread second page is worse than a tight first one.
 *   region     hiring conventions differ by market. See REGIONS.
 *
 * The keyword work is intentionally dumb: frequency times specificity, no
 * model. An advert is a short document written by someone listing what they
 * want, so the words they repeat ARE the requirements, and codes like RM60,
 * HACCP-2 or V2.5 are worth more than prose. A model would cost a request per
 * keystroke to do the same job slightly better.
 *
 * Nothing here ever suggests claiming something the record does not support:
 * an advert term the applicant cannot evidence is reported as a gap, not as a
 * missing keyword to paste in.
 */

import { REGION } from './region';
import type { CvDocument } from './documents';
import { renderText } from './documents';
import * as theme from '@profile/theme';

/* -------------------------------------------------------------------------- */
/* regions                                                                     */
/* -------------------------------------------------------------------------- */

export type RegionId = 'de' | 'uk' | 'us' | 'cn' | 'intl';

export interface Region {
  id: RegionId;
  label: string;
  /** Above this, the last page tends not to be read. */
  maxPages: number;
  /** Markets where a languages section is read rather than skipped. */
  wantsLanguages: boolean;
  /** The language the employer works in day to day, if it is not English. */
  localLanguage: string | null;
  hint: string;
}

/**
 * Deliberately five presets, not a taxonomy. The document model cannot hold a
 * photo, a date of birth or a marital status, which is where most of the real
 * country-to-country difference used to live — what is left is page count,
 * whether languages are read, and whether the local language matters.
 *
 * The default is set per profile via `theme.scoring.defaultRegion`, since
 * which market is "home" depends on where that profile's record is based.
 */
export const REGIONS: Region[] = [
  {
    id: 'de',
    label: 'Germany / DACH',
    maxPages: 2,
    wantsLanguages: true,
    localLanguage: 'German',
    hint: 'Two pages is normal and expected. Languages are read. State your German level even when the advert is in English.',
  },
  {
    id: 'uk',
    label: 'UK / Ireland',
    maxPages: 2,
    wantsLanguages: false,
    localLanguage: null,
    hint: 'Two pages maximum. No photo, no date of birth: both are discrimination risks and get CVs binned.',
  },
  {
    id: 'us',
    label: 'US / Canada',
    maxPages: 1,
    wantsLanguages: false,
    localLanguage: null,
    hint: 'One page under ten years of experience. No personal details of any kind. Say plainly whether you are authorised to work there.',
  },
  {
    id: 'cn',
    label: 'China',
    maxPages: 1,
    wantsLanguages: true,
    localLanguage: 'Chinese',
    hint: 'One page is standard. State your Chinese level even when the advert is in English; a photo is commonly expected on the application form even where it is not on the CV itself.',
  },
  {
    id: 'intl',
    label: 'Middle East / international',
    maxPages: 2,
    wantsLanguages: true,
    localLanguage: 'English',
    hint: theme.scoring.internationalHint,
  },
];

/** Which market is "home" for this profile — first thing a new document is scored against. */
export const DEFAULT_REGION_ID: RegionId = (['de', 'uk', 'us', 'cn', 'intl'] as const).find((id) => id === REGION) ?? 'intl';

export const regionById = (id: RegionId = DEFAULT_REGION_ID): Region =>
  REGIONS.find((r) => r.id === id) ?? REGIONS[0]!;

/* -------------------------------------------------------------------------- */
/* text                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Words an advert is full of and which say nothing about the job.
 *
 * The second block is the blurb every advert opens with and the character
 * sketch it closes with. Words such as "experience",
 * "environment" and "personality", and the compounds they sit in, can take a
 * third of the terms and the heaviest weight while the actual stack names do not
 * make the list at all. None of them is a thing a record can evidence or a thing a CV should
 * echo, so they are as empty here as "requirements" is.
 *
 * Kept out of it deliberately: "delivery" (continuous delivery), "field"
 * (field work), "product", and every language, place and tool name.
 */
const STOP = new Set(
  `a an the and or of to in on for with within without at by from as is are be been being am was were you your yours we our us they their it its this that these those there here will shall would should could can may might must have has had do does did not no nor but if then than so such very just also into over under up down out off only too own same all any both each few more most other others some own s t don now about above below after before between during while when where why how what which who whom whose per etc eg ie including include includes included required require requires requirement requirements essential desirable preferred ideally role roles position positions job jobs vacancy vacancies candidate candidates applicant applicants apply application applications team teams company companies business please closing date full part time permanent contract salary benefits offer offers looking recruiting join new good strong excellent ability able willing willingness opportunity opportunities you'll we're across also may experience experiences environment environments personality attitude learner growth culture mission success world people person customer customers client clients million billion thing things focus passion passionate ambitious knowledge understanding communication communications organisational organizational skill skills interpersonal proficiency fluency background results-driven fast-paced fast-moving detail-oriented self-motivated product-focused customer-focused lightning-fast hands-on well-being`
    .split(/\s+/)
    .filter(Boolean),
);

/** Crude singular form. Enough to match "inspection" against "inspections". */
function stem(token: string): string {
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

/**
 * Splits into clauses. Pairs of words are only meaningful inside one clause —
 * without this, "…viennoiserie sections. Allergen records…" yields the phantom term
 * "viennoiserie allergen".
 *
 * Two details are load-bearing:
 *  - a full stop ends a clause only when whitespace follows it, which keeps
 *    "v2.5" and "haccp-2" in one piece;
 *  - a bare line break does NOT end a clause. Pasted adverts are hard-wrapped
 *    mid-sentence, and treating every wrap as a boundary loses exactly the
 *    phrases worth matching ("safety\ninspections"). A blank line or a
 *    bullet marker is a real boundary; a wrap is not.
 */
const CLAUSE = /[.;:!?]\s+|[,()[\]"“”]+|\s[-–—]\s|\n\s*[-•*]\s*|\n\s*\n/;

/** Keeps the shapes that matter in a code: haccp-2, rm60, v2.5. */
function tokensOf(clause: string): string[] {
  return (clause.match(/[a-z0-9][a-z0-9+/.-]*/g) ?? [])
    .map((token) => token.replace(/^[.\-/+]+|[.\-/+]+$/g, ''))
    .filter(Boolean)
    .map(stem);
}

const clauses = (text: string): string[] => text.toLowerCase().split(CLAUSE);

function tokenise(text: string): string[] {
  return clauses(text).flatMap(tokensOf);
}

const haystack = (text: string): string => ` ${tokenise(text).join(' ')} `;

const contains = (hay: string, term: string): boolean => hay.includes(` ${term} `);

/**
 * The skills this advert gives a reason to print, in the order the record wrote
 * them.
 *
 * The record is a complete inventory and a CV is an argument, and the two must not
 * be shipped as the same document: in a long skills list the names an advert
 * asks for sit among things the job will never touch. Every item was true. The section still read as a
 * list nobody had edited, which is the opposite of what tailoring is for.
 *
 * Deterministic rather than asked for, and that is the point rather than a
 * shortcut. `CV_RULES` has told the model to select and cap for as long as there
 * have been rules, and a local 8B returns the input array unchanged: measured on
 * this advert, before and after the instruction was rewritten and sharpened, the
 * output was byte-identical to the record both times and broke the stated cap of
 * twelve by eight. This file already carries the argument for doing it this way,
 * one section down, about a keyword a model was told not to introduce and
 * introduced. An instruction inside a prompt is not a guard.
 *
 * What it does NOT do is reorder. The record is written most practised first, so
 * its order is evidence about depth that the advert does not have; promoting a
 * keyword over a strength would overwrite what the record knows. An item the
 * advert names is protected from the cut rather than moved to the front, which
 * keeps a relevant skill written low in a long group from being trimmed away
 * without pretending the advert knows better than the record what is strongest.
 *
 * A group where nothing is named is kept and merely shortened. "Food
 * safety" is worth printing against an advert that never mentions it,
 * and dropping it would be reading silence as a judgement.
 */
export function selectSkills(
  groups: { label: string; items: string[] }[],
  advert: string,
  cap = 8,
): { label: string; items: string[] }[] {
  const hay = haystack(advert);

  /* Any token, not every token: an advert naming viennoiserie is a reason to
     keep "Lamination / viennoiserie", and requiring the whole phrase would drop it. */
  const named = (item: string): boolean => {
    const tokens = tokensOf(item.toLowerCase());
    return tokens.length > 0 && tokens.some((token) => contains(hay, token));
  };

  return groups
    .map((group) => {
      if (group.items.length <= cap) return group;

      const keep = new Set(group.items.filter(named));
      // Topped up in record order, so what survives the cut is the front of the
      // list plus whatever this advert asked for.
      for (const item of group.items) {
        if (keep.size >= cap) break;
        keep.add(item);
      }

      return { ...group, items: group.items.filter((item) => keep.has(item)) };
    })
    .filter((group) => group.items.length > 0);
}

/* -------------------------------------------------------------------------- */
/* advert terms                                                                */
/* -------------------------------------------------------------------------- */

export interface Term {
  term: string;
  /** How much this one term is worth relative to the others. */
  weight: number;
}

/**
 * A code or a designation is a hard filter; a common English word is not.
 * Digits and separators are what distinguish "rm60", "haccp-2" and "v2.5"
 * from "oven".
 */
function specificity(term: string): number {
  /* A pair is two tokens with a space in it, so the LENGTH of the join says
     nothing about either of them: "money every" is eleven characters and was
     scored as specific as "lamination". Measured on a real advert, that one line
     put a dozen prose pairs above every name in the employer's own stack list. */
  if (term.includes(' ')) return Math.max(...term.split(' ').map(specificity));
  if (/\d/.test(term)) return 3;
  if (term.includes('-') || term.includes('/') || term.includes('.')) return 2.2;
  if (term.length >= 9) return 1.6;
  return 1;
}

const MAX_TERMS = 30;

/** The advert's own vocabulary, most load-bearing first. */
export function advertTerms(jobAd: string, max = MAX_TERMS, ignore = ''): Term[] {
  const counts = new Map<string, number>();

  /* The employer's own name, which runs through the blurb — "Hooli" and the
     pairs around it took four of the twenty-four terms on the advert this was
     measured against. No record will ever contain it, so counting it scores the
     applicant on not already being the company. */
  const named = new Set(ignore ? tokenise(ignore) : []);

  const usable = (token: string | undefined): token is string =>
    !!token && token.length >= 2 && !STOP.has(token) && !named.has(token) && !/^\d+$/.test(token);

  for (const clause of clauses(jobAd)) {
    const tokens = tokensOf(clause);

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (!usable(token)) continue;

      counts.set(token, (counts.get(token) ?? 0) + 1);

      // Pairs carry the meaning single words lose: "dough lamination",
      // "stock rotation", "temperature check".
      const next = tokens[i + 1];
      if (usable(next)) {
        const pair = `${token} ${next}`;
        counts.set(pair, (counts.get(pair) ?? 0) + 1.6);
      }
    }
  }

  return [...counts]
    .map(([term, count]) => ({ term, weight: count * specificity(term) }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, max);
}

/**
 * Which of these terms a body of text evidences, and which it does not.
 *
 * The same question `advertBand` asks of a CV, asked of anything — the whole
 * record, for one, which is how the fit panel decides what an advert wants that
 * the applicant cannot back up. One haystack for the whole list rather than one
 * per term, because the tokenising is the expensive half.
 */
export function splitTerms(text: string, terms: Term[]): { covered: Term[]; absent: Term[] } {
  const hay = haystack(text);
  const covered: Term[] = [];
  const absent: Term[] = [];

  for (const term of terms) (contains(hay, term.term) ? covered : absent).push(term);

  return { covered, absent };
}

/* -------------------------------------------------------------------------- */
/* bands                                                                       */
/* -------------------------------------------------------------------------- */

export type Severity = 'fix' | 'improve' | 'ok';

export interface Note {
  severity: Severity;
  text: string;
}

export interface Band {
  id: 'advert' | 'evidence' | 'structure' | 'length' | 'region';
  label: string;
  /** 0-100. */
  score: number;
  weight: number;
  notes: Note[];
}

export interface Score {
  /** 0-100, weighted across the bands. */
  total: number;
  verdict: string;
  bands: Band[];
  pages: number;
  words: number;
  /** Advert terms the CV already uses. */
  matched: string[];
  /** Advert terms the record supports but the CV does not mention — free marks. */
  missing: string[];
  /** Advert terms nothing in the record supports. Never claim these. */
  gaps: string[];
  /**
   * Advert terms this CV DOES claim and the record cannot back up.
   *
   * The one an applicant has to see. Everything else on this list is about
   * marks; this is about a sentence in a document going to an employer that
   * nothing behind it supports, and it is read back in an interview.
   *
   * Empty when no record was supplied — with nothing to check against, silence
   * is the only honest answer.
   */
  unsupported: string[];
}

const VERBS = new Set(
  `perform performed carry carried complete completed inspect inspected remove removed install installed
   strip stripped assemble assembled troubleshoot troubleshot diagnose diagnosed
   repair repaired replace replaced service serviced test tested document documented record recorded
   raise raised support supported lead led train trained supervise supervised coordinate coordinated plan planned
   maintain maintained measure measured verify verified apply applied operate operated build built
   deliver delivered reduce reduced improve improved achieve achieved manage managed assist assisted release released
   certify certified sign signed fit fitted balance balanced clean cleaned
   dismantle dismantled reassemble reassembled interpret interpreted read tighten tightened
   monitor monitored investigate investigated resolve resolved implement implemented
   organise organised organize organized create created design designed write wrote teach taught
   cook cooked bake baked sell sold run ran`
    .split(/\s+/)
    .filter(Boolean),
);

const isVerb = (word: string): boolean => VERBS.has(word) || /(?:ed|ing)$/.test(word);

const ratio = (part: number, whole: number): number => (whole ? part / whole : 0);
const pct = (value: number): number => Math.max(0, Math.min(100, Math.round(value * 100)));

/**
 * An unfilled placeholder from the private-record template, e.g.
 * `[enter your phone number in the dashboard]`. Matched on the template's own
 * wording rather than on any bracket, so a document that legitimately uses
 * square brackets is left alone.
 */
const PLACEHOLDER_RE = /\[[^[\]]*\benter\b[^[\]]*\]/i;

/**
 * Advert terms a text asserts that the record cannot evidence. The same test the
 * CV's score makes, for a document that has no score. `targets` are words that
 * are aimed at rather than claimed: the employer, the post.
 */
export function unsupportedClaims(text: string, jobAd: string, recordText: string, targets = ''): string[] {
  const hay = haystack(text);
  const record = haystack(recordText);
  const target = new Set(tokenise(targets));
  return advertTerms(jobAd)
    .map(({ term }) => term)
    .filter((term) => contains(hay, term) && !contains(record, term) && !term.split(' ').every((word) => target.has(word)));
}

/** Words per A4 page at the template's 10.5pt and margins, measured off real output. */
const WORDS_PER_PAGE = 470;

function advertBand(
  doc: CvDocument,
  terms: Term[],
  recordText: string,
): { band: Band; matched: string[]; missing: string[]; gaps: string[]; unsupported: string[] } {
  const cvHay = haystack(renderText(doc));
  const recordHay = haystack(recordText);

  const matched: string[] = [];
  const missing: string[] = [];
  const gaps: string[] = [];

  /* The fourth quadrant, and the one that was never computed. A term splits
     four ways against a CV and a record, not three: in both, in the record
     only, in neither — and IN THE CV ONLY, which is the applicant claiming
     something nothing behind them supports.

     Left out, that case fell into `matched` and EARNED MARKS, so a tailored CV
     that had absorbed a word straight out of the advert scored better for it.
     A generated CV can claim a practice named in the advert and found
     nowhere in the record, and the band would count it as a hit. The note the band already prints, "do not claim them", only ever
     fired for terms the CV had NOT claimed. */
  const unsupported: string[] = [];

  /* The heading is a TARGET, not a claim about the past. A baseline CV is built
     for a named role and a tailored one is told to carry the advert's job
     title, so "senior pastry chef" is in every
     document by construction and in nobody's record — reporting it as something
     the applicant is pretending to be would fire on every CV ever scored, and a
     warning that always fires is one nobody reads by the third generation. */
  const heading = new Set(doc.kind === 'cv' ? tokenise(doc.header?.title ?? '') : []);
  const targeted = (term: string): boolean => term.split(' ').every((word) => heading.has(word));

  let hit = 0;
  let total = 0;

  for (const { term, weight } of terms) {
    total += weight;
    if (contains(cvHay, term)) {
      /* Still a hit: an ATS matches the word whatever the record says, and
         re-weighting here would silently move every score in the app. The
         honesty of the claim is a separate question from the ATS's arithmetic,
         and it is answered separately, below.
         ponytail: flag rather than re-weight; revisit if anyone ever games it. */
      hit += weight;
      matched.push(term);
      if (recordText && !contains(recordHay, term) && !targeted(term)) unsupported.push(term);
    } else if (recordText && contains(recordHay, term)) {
      // Supported by the record but absent from this CV: a free mark.
      missing.push(term);
    } else {
      gaps.push(term);
    }
  }

  // "software V2.5" is not a gap when the CV already says software and says
  // V2.5 — only the exact phrase is absent. Reporting it as something the
  // applicant lacks would be wrong, so it is dropped from the list. It still
  // costs marks, because the phrase really is what the ATS looks for.
  const matchedWords = new Set(matched.flatMap((term) => term.split(' ')));
  const realGaps = gaps.filter((term) => term.split(' ').some((word) => !matchedWords.has(word)));

  const notes: Note[] = [];

  /* First, above the marks. Every other note here is about a better score; this
     one is about a claim that has to come out before the document is sent. */
  if (unsupported.length) {
    notes.push({
      severity: 'fix',
      text: `This CV claims ${unsupported.slice(0, 6).join(', ')}, and your record does not evidence ${unsupported.length === 1 ? 'it' : 'them'}. Remove ${unsupported.length === 1 ? 'it' : 'them'}, or add the evidence to your record first — it will be asked about.`,
    });
  }

  if (!terms.length) {
    notes.push({ severity: 'improve', text: 'Paste the job advert to score the CV against it.' });
  } else if (missing.length) {
    notes.push({
      severity: 'fix',
      text: `The advert asks for ${missing.slice(0, 6).join(', ')} and your record supports ${missing.length === 1 ? 'it' : 'them'}, but this CV never says so.`,
    });
  }
  if (realGaps.length > 4) {
    notes.push({
      severity: 'improve',
      text: `${realGaps.length} advert terms are not in your record at all (${realGaps.slice(0, 4).join(', ')}…). Leave them out; do not claim them.`,
    });
  }
  if (terms.length && !missing.length && !unsupported.length && hit / (total || 1) > 0.7) {
    notes.push({ severity: 'ok', text: 'The CV uses the advert’s own vocabulary for everything you can evidence.' });
  }

  return {
    band: { id: 'advert', label: 'Advert match', score: terms.length ? pct(hit / total) : 0, weight: 40, notes },
    matched,
    missing,
    gaps: realGaps,
    unsupported,
  };
}

function evidenceBand(doc: CvDocument): Band {
  /* Project bullets are graded with the experience ones: a reviewer does not
     read them to a different standard, and on a CV whose projects *are* the
     evidence, scoring only the employment section grades half the document. */
  const bullets = [
    ...doc.experience.flatMap((job) => job.bullets),
    ...(doc.projects ?? []).flatMap((project) => project.bullets),
  ];
  const notes: Note[] = [];

  if (!bullets.length) {
    return {
      id: 'evidence',
      label: 'Evidence',
      score: 0,
      weight: 20,
      notes: [{ severity: 'fix', text: 'No experience bullets at all.' }],
    };
  }

  const words = (b: string) => b.trim().split(/\s+/).length;
  const verbLed = bullets.filter((b) => isVerb(tokenise(b)[0] ?? ''));
  const quantified = bullets.filter((b) => /\d/.test(b));
  const rightLength = bullets.filter((b) => words(b) >= 7 && words(b) <= 32);

  const verbScore = ratio(verbLed.length, bullets.length);
  // A third of bullets carrying a number is the realistic target for hands-on
  // work — counts, standards, quantities, times.
  const numberScore = Math.min(1, ratio(quantified.length, bullets.length) / 0.33);
  const lengthScore = ratio(rightLength.length, bullets.length);

  if (verbScore < 0.8) {
    const offenders = bullets.filter((b) => !isVerb(tokenise(b)[0] ?? '')).slice(0, 2);
    notes.push({
      severity: verbScore < 0.5 ? 'fix' : 'improve',
      text: `${bullets.length - verbLed.length} of ${bullets.length} bullets do not start with a verb${offenders.length ? `, e.g. “${offenders[0]!.slice(0, 60)}…”` : ''}.`,
    });
  }
  if (numberScore < 1) {
    notes.push({
      severity: 'improve',
      text: `Only ${quantified.length} of ${bullets.length} bullets carry a number. Add ${theme.scoring.quantifyWith}.`,
    });
  }
  if (lengthScore < 0.8) {
    notes.push({ severity: 'improve', text: 'Some bullets run long or short. Aim for one to two lines each.' });
  }
  if (!notes.length) notes.push({ severity: 'ok', text: 'Bullets read as achievements, not as a duty list.' });

  return {
    id: 'evidence',
    label: 'Evidence',
    score: pct((verbScore + numberScore + lengthScore) / 3),
    weight: 20,
    notes,
  };
}

function structureBand(doc: CvDocument): Band {
  const summaryWords = doc.summary.trim() ? doc.summary.trim().split(/\s+/).length : 0;

  const checks: { pass: boolean; severity: Severity; text: string }[] = [
    { pass: !!doc.header.name, severity: 'fix', text: 'No name in the header.' },
    { pass: !!doc.header.title, severity: 'fix', text: 'No job title under your name, the first thing a screener looks for.' },
    { pass: !!doc.header.email, severity: 'fix', text: 'No email address.' },
    { pass: !!doc.header.phone, severity: 'fix', text: 'No phone number.' },
    { pass: !!doc.header.location, severity: 'improve', text: 'No location. Employers filter on commutable distance.' },
    { pass: !!doc.header.linkedin, severity: 'improve', text: 'No LinkedIn address.' },
    {
      pass: summaryWords >= 40 && summaryWords <= 130,
      severity: 'improve',
      text: summaryWords < 40 ? 'The summary is too short to position you (aim for 40 to 130 words).' : 'The summary runs long (aim for 40 to 130 words).',
    },
    { pass: doc.skills.length >= 2, severity: 'improve', text: 'Fewer than two skills groups; an ATS reads these directly.' },
    { pass: doc.experience.length > 0, severity: 'fix', text: 'No work experience section.' },
    {
      pass: doc.experience.every((job) => job.bullets.length >= 3 && job.bullets.length <= 7),
      severity: 'improve',
      text: 'Some roles have fewer than three or more than seven bullets.',
    },
    {
      pass: doc.experience.every((job) => job.company && job.start),
      severity: 'fix',
      text: 'A role is missing its employer or its dates, parsers drop the whole entry.',
    },
    {
      /* The private record ships as a template of `[enter ... in the dashboard]`
         placeholders, and every one of them is a truthy string. Without this the
         phone check above passes on a CV whose phone number literally reads
         "[enter your phone number in the dashboard]" and the document goes to an
         employer that way. Matched on the template's own wording rather than on
         any bracket, so a CV that legitimately uses square brackets is untouched. */
      pass: !PLACEHOLDER_RE.test(renderText(doc)),
      severity: 'fix',
      text: 'A placeholder from the record template is still in the document. Fill it in on the private record before sending this.',
    },
    { pass: doc.education.length > 0, severity: 'improve', text: 'No education section.' },
    { pass: doc.certifications.length > 0, severity: 'fix', text: theme.scoring.noCertifications },
  ];

  const passed = checks.filter((c) => c.pass).length;
  const notes: Note[] = checks.filter((c) => !c.pass).map((c) => ({ severity: c.severity, text: c.text }));
  if (!notes.length) notes.push({ severity: 'ok', text: 'Every field a parser looks for is present.' });

  return { id: 'structure', label: 'ATS structure', score: pct(ratio(passed, checks.length)), weight: 20, notes };
}

function lengthBand(words: number, pages: number, region: Region): Band {
  const notes: Note[] = [];
  let score = 1;

  if (pages > region.maxPages) {
    score -= 0.35 * (pages - region.maxPages);
    notes.push({
      severity: 'fix',
      text: `About ${pages} pages. ${region.label} expects ${region.maxPages}. Cut the oldest bullets first.`,
    });
  }
  if (words < 320) {
    score -= 0.3;
    notes.push({ severity: 'improve', text: 'Thin; there is room to evidence more.' });
  }
  if (!notes.length) notes.push({ severity: 'ok', text: `About ${pages} page${pages === 1 ? '' : 's'}, ${words} words. Right for this market.` });

  return { id: 'length', label: 'Length', score: pct(score), weight: 10, notes };
}

function regionBand(doc: CvDocument, region: Region, pages: number): Band {
  const text = renderText(doc);
  const hay = haystack(text);

  const checks: { pass: boolean; severity: Severity; text: string }[] = [
    {
      pass: pages <= region.maxPages,
      severity: 'improve',
      text: `${region.label}: keep it to ${region.maxPages} page${region.maxPages === 1 ? '' : 's'}.`,
    },
    {
      pass: !region.wantsLanguages || doc.languages.length > 0,
      severity: 'improve',
      text: `${region.label}: a languages section is read here, and yours is missing.`,
    },
    {
      pass:
        !region.localLanguage ||
        doc.languages.some((l) => l.toLowerCase().includes(region.localLanguage!.toLowerCase())),
      severity: 'improve',
      text: `${region.label}: state your ${region.localLanguage} level explicitly. Its absence is read as "none".`,
    },
    {
      pass: /work|permit|authoris|authoriz|visa|sponsorship|citizen/i.test(text),
      severity: 'improve',
      text: 'No work authorisation line. One sentence removes the recruiter’s biggest unknown.',
    },
    {
      /* Traditional in German CVs, fatal in UK and US screening, and unparseable
         everywhere. Not worth the risk in either direction.

         Matched on the LABEL rather than on the value: a bare "married" or
         "single" was flagging every CV that mentioned a single endpoint, a
         single point of failure or single sign-on, and accusing its author of
         putting marital status on it. `familienstand` covers the German form,
         which is the market that actually writes one.

         `photograph` needs the same treatment for the same reason, and did not
         have it: unbounded, it matches "photographed", "photographs",
         "photographer" and "photography". A CV that merely
         mentions photography would be told to remove a photo.
         Bounded, it still catches the label a person actually writes, because
         the colon in "Photograph:" is a word boundary. */
      pass: !/(date of birth|geburtsdatum|marital|familienstand|nationality|\bphotograph\b)/i.test(text),
      severity: 'fix',
      text: 'Personal details (date of birth, marital status, nationality) are in the text. Remove them: no ATS parses them and two of these markets treat them as a discrimination risk.',
    },
    {
      pass: !contains(hay, 'reference') || !/references available/i.test(text),
      severity: 'improve',
      text: '“References available on request” wastes a line. Everyone assumes it.',
    },
  ];

  const passed = checks.filter((c) => c.pass).length;
  const notes: Note[] = checks.filter((c) => !c.pass).map((c) => ({ severity: c.severity, text: c.text }));
  notes.push({ severity: 'ok', text: region.hint });

  return { id: 'region', label: 'Market fit', score: pct(ratio(passed, checks.length)), weight: 10, notes };
}

/* -------------------------------------------------------------------------- */
/* score                                                                       */
/* -------------------------------------------------------------------------- */

function verdictFor(total: number): string {
  if (total >= 85) return 'Send it';
  if (total >= 70) return 'Strong, worth one more pass';
  if (total >= 55) return 'Competitive, but leaving marks on the table';
  if (total >= 40) return 'Needs work before you send it';
  return 'Not ready';
}

/**
 * `recordText` is everything true about the applicant — the public content and
 * the private record. It is what separates "you can say this and are not
 * saying it" from "you cannot say this at all".
 */
export function scoreCv(doc: CvDocument, jobAd = '', regionId: RegionId = DEFAULT_REGION_ID, recordText = ''): Score {
  const region = regionById(regionId);
  const terms = advertTerms(jobAd);

  const plain = renderText(doc);
  const words = plain.trim() ? plain.trim().split(/\s+/).length : 0;
  const pages = Math.max(1, Math.ceil(words / WORDS_PER_PAGE));

  const advert = advertBand(doc, terms, recordText);
  const bands: Band[] = [
    advert.band,
    evidenceBand(doc),
    structureBand(doc),
    lengthBand(words, pages, region),
    regionBand(doc, region, pages),
  ];

  // With no advert pasted there is nothing to match against, so that band is
  // dropped rather than scored as zero — a CV is not bad for lacking a target.
  const scored = terms.length ? bands : bands.filter((b) => b.id !== 'advert');
  const weight = scored.reduce((sum, b) => sum + b.weight, 0);
  const total = Math.round(scored.reduce((sum, b) => sum + b.score * b.weight, 0) / (weight || 1));

  return {
    total,
    verdict: verdictFor(total),
    bands,
    pages,
    words,
    matched: advert.matched,
    missing: advert.missing,
    gaps: advert.gaps,
    unsupported: advert.unsupported,
  };
}
