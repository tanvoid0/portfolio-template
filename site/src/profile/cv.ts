/**
 * Turns this profile's content into the shared CV and cover-letter model.
 *
 * The model (`CvDocument`, `LetterDocument`) and both renderers are shared —
 * an ATS parses every CV the same way regardless of trade. What is *not*
 * shared is this mapping: which parts of somebody's content become experience
 * bullets, what counts as a certification, which extra rows are worth a line.
 * That is trade knowledge, so it belongs to the profile.
 *
 * Every profile must export `buildBaselineCv` and `buildBaselineLetter` with
 * these signatures. `src/lib/documents.ts` re-exports them.
 */

import type { CvDocument, LetterDocument } from '@lib/documents';
import { clean, monthLabel, slug } from '@lib/format';
import { t, ts } from '@lib/i18n';
import { baseLocale } from './data/locales';
import type { SiteContent } from './data/types';
import type { PrivateData } from './data/private-default';

/**
 * A CV is submitted in one language, so everything below is resolved to the
 * base locale rather than carrying both.
 *
 * ponytail: hard-wired to `baseLocale`. If a second-language CV is ever wanted,
 * thread a locale through `buildBaselineCv` / `buildBaselineLetter` and the
 * dashboard's generate form — these two helpers are the only place that has to
 * choose.
 */
const one = (value: unknown): string => ts(value as never, baseLocale);
/** Capitalised and full-stopped, for a record field placed as a sentence of its own. */
const sentence = (text: string): string => {
  const t = text.trim();
  return t ? `${t[0]!.toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : '';
};
const list = (value: unknown): string[] => t(value as never, baseLocale) ?? [];

/**
 * Joins the parts of a place, dropping repeats.
 *
 * A role whose `location` is already the country renders "Iceland,
 * Iceland" when the country is appended to it. Comparing case-insensitively rather than exactly, because
 * "iceland" and "Iceland" are the same place and one of them is a
 * typo away.
 */
function place(...parts: unknown[]): string {
  const seen = new Set<string>();
  return parts
    .map(one)
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const key = part.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(', ');
}

/**
 * Builds a complete, correct CV straight from the structured data. This is the
 * starting point the model is asked to tailor, and it is also the fallback when
 * no Gemini key is configured or a generation fails — the feature never hard
 * depends on the API being reachable.
 */
/* A seed value still in brackets is a prompt to fill it in, not a fact. */
function filled(contact: PrivateData['contact'] | undefined): PrivateData['contact'] | undefined {
  if (!contact) return contact;
  return Object.fromEntries(
    Object.entries(contact).map(([key, value]) => [key, typeof value === 'string' && /^\[.*\]$/.test(value.trim()) ? '' : value]),
  ) as PrivateData['contact'];
}

export function buildBaselineCv(content: SiteContent, priv: PrivateData | null, role = ''): CvDocument {
  const { profile } = content;
  const contact = filled(priv?.contact);

  return {
    kind: 'cv',
    filename: `${slug(profile.name)}_CV${role ? `_${slug(role)}` : ''}`,
    header: {
      name: contact?.fullName || profile.name,
      title: role || one(profile.headline),
      location: place(contact?.city, contact?.country) || one(profile.locationRegion),
      phone: contact?.phone ?? '',
      email: contact?.email || profile.email,
      linkedin: (contact?.linkedin || profile.linkedin).replace(/^https?:\/\/(www\.)?/, ''),
    },

    summary: one(profile.summary),

    /* Technology names are never localised, so the group label is the only
       thing resolved here. Sorted by level: an ATS reads the whole line, a
       human reads the first three words of it. */
    skills: content.stackGroups.map((group) => ({
      label: one(group.label),
      items: [...group.items].sort((a, b) => (b.level ?? 0) - (a.level ?? 0)).map((item) => item.name),
    })),

    experience: content.employment.map((job) => ({
      role: one(job.role),
      company: job.company,
      location: place(job.location, job.country),
      start: monthLabel(job.start),
      end: monthLabel(job.end),
      /* Quantified first, deliberately: these are the lines that survive a
         thirty-second read, and `score.ts` grades a bullet on whether it starts
         with a verb and carries a number.

         Capped at seven. The site can carry every duty; a CV cannot, and the
         shared structure check fails a role with more than seven bullets for
         exactly the reason a reviewer would. The stack line is always kept —
         it is what a keyword filter reads. */
      bullets: [
        ...job.impact.map((i) => `${one(i.metric)}: ${i.value}.`),
        ...list(job.duties),
      ]
        .filter(Boolean)
        .slice(0, job.stack.length ? 6 : 7)
        .concat(job.stack.length ? [`Tools used: ${job.stack.join(', ')}.`] : []),
    })),

    /* Between experience and education, and only what is worth the space: the
       three most recent live or in-progress projects, three bullets each. The
       outcome lines are already written as evidence, so they are the bullets —
       but a CV that runs to three pages is a CV whose last page is unread, and
       every project added here costs a third of a page. */
    projects: content.projects
      .filter((p) => p.status !== 'archived')
      .slice(0, 3)
      .map((p) => {
        /* The tagline is a headline for the site's project card: it restates
           the name in prose and never carries a number, so on a CV it displaces
           an outcome line that does both. It earns the space only when a
           project has no outcome written yet. */
        const outcomes = list(p.outcome).filter(Boolean);
        return {
          name: p.name,
          role: one(p.role),
          period: p.period,
          stack: p.stack,
          url: p.repoUrl || p.liveUrl,
          bullets: (outcomes.length ? outcomes : [one(p.tagline)].filter(Boolean)).slice(0, 3),
        };
      }),

    education: content.education.map((e) => ({
      qualification: `${e.degree} ${one(e.field)}`.trim(),
      institution: e.institution,
      location: one(e.location),
      period: [monthLabel(e.start, ''), monthLabel(e.end, '')].filter(Boolean).join(' - '),
      note: one(e.note),
    })),

    certifications: content.certifications
      .filter((c) => c.status !== 'planned')
      .map((c) => ({
        title: `${one(c.title)}${c.status === 'in-progress' ? ' (in progress)' : ''}`,
        issuer: c.issuer,
        date: c.issued,
      })),

    languages: profile.languagesSpoken.map((l) => [one(l.name), one(l.level)].filter(Boolean).join(': ')),

    /* Achievements ride in `additional` rather than in a section of their own.
       `CvDocument` has no field for them, and adding one would mean the
       interface, three renderers and the structure check for something that is
       already a label and a value. Capped at three for the same reason the
       projects are: the fourth costs page space it does not earn. */
    additional: [
      { label: 'Work authorisation', value: one(contact?.workAuthorisation) || one(profile.workAuth) },
      { label: 'Notice period', value: one(contact?.noticePeriod) || one(profile.noticePeriod) },
      /* Only on the general CV. A document aimed at one role that says it is
         open to three kinds of role tells that employer they are the third
         preference. */
      { label: 'Availability', value: role ? '' : one(profile.availability) },
      { label: 'GitHub', value: profile.github.replace(/^https?:\/\/(www\.)?/, '') },
      /* Lists of their own (registrations, tickets, menus): a CV without them
         is missing what that kind of work is hired on. */
      ...Object.values(content.collections ?? {}).map((collection) => ({
        label: one(collection.label),
        value: collection.items
          .slice(0, 6)
          .map((item) =>
            collection.fields
              .filter((field) => field.type !== 'image' && field.type !== 'url')
              .map((field) => {
                const value = item[field.key];
                if (value === undefined || value === '') return '';
                if (Array.isArray(value)) return value.join(', ');
                /* Joined with commas below, so a sentence loses its full stop. */
                return field.type === 'date' ? monthLabel(String(value), '') : String(value).replace(/[.;,]+s*$/, '');
              })
              .filter(Boolean)
              .join(', '),
          )
          .filter(Boolean)
          .join('; '),
      })),
      ...content.achievements.slice(0, 3).map((a) => ({
        label: `${one(a.title)}${a.year ? ` (${a.year})` : ''}`,
        value: one(a.detail),
      })),
    ].filter((row) => row.value),
  };
}

export function buildBaselineLetter(
  content: SiteContent,
  priv: PrivateData | null,
  opts: { company?: string; role?: string; today?: string } = {},
): LetterDocument {
  const { profile } = content;
  const contact = filled(priv?.contact);
  const company = opts.company || 'the company';
  const role = opts.role || one(profile.headline);

  /* The evidence paragraph reaches for the one system that is documented
     properly, and falls back to the current role. Both are facts already in
     the record — nothing here may say anything the content does not. */
  const system = content.systems[0];
  const job = content.employment[0];

  return {
    kind: 'letter',
    filename: `${slug(contact?.fullName || profile.name)}_Cover_Letter${opts.company ? `_${slug(opts.company)}` : ''}`,
    sender: {
      name: contact?.fullName || profile.name,
      addressLines: [
        contact?.addressLine,
        [contact?.postalCode, contact?.city].filter(Boolean).join(' '),
        one(contact?.country),
      ]
        .map(clean)
        .filter(Boolean),
      phone: contact?.phone ?? '',
      email: contact?.email || profile.email,
      linkedin: (contact?.linkedin || profile.linkedin).replace(/^https?:\/\/(www\.)?/, ''),
    },
    recipient: { name: 'Hiring Manager', company: opts.company || '', addressLines: [] },
    /* The writer's own day, not the one in Greenwich. */
    date: opts.today ?? new Date().toLocaleDateString('en-CA'),
    subject: `Application for ${role}`,
    greeting: 'Dear Hiring Manager,',
    /* Four paragraphs, and the shared self-check enforces it: a cover letter
       that runs past one page is a cover letter that gets skimmed. The system
       evidence rides with the current role rather than taking a fifth. */
    paragraphs: [
      `I am writing to apply for the position of ${role} at ${company}. ${one(profile.shortSummary)}`,
      [
        /* The summary is its own sentence, never spliced onto the role. */
        job ? `I currently work as ${one(job.role)} at ${job.company}. ${sentence(one(job.summary))}` : '',
        system
          ? `The work I would point at first is ${one(system.name)}: ${system.results
              .map((r) => `${one(r.metric)} went from ${r.before} to ${r.after}`)
              .join('; ')}.`
          : '',
      ]
        .filter(Boolean)
        .join(' '),
      /* Only what the record says. An empty field drops its clause. */
      [
        sentence(one(contact?.workAuthorisation) || one(profile.workAuth)),
        one(profile.locationRegion) &&
          `I am based in ${one(profile.locationRegion)}${one(profile.noticePeriod) ? `, on ${one(profile.noticePeriod).toLowerCase()} notice` : ''}.`,
      ]
        .filter(Boolean)
        .join(' '),
      'Thank you for considering my application. I would welcome the chance to discuss how this experience matches what you need.',
    ].filter(Boolean),
    closing: 'Yours sincerely,',
    signature: contact?.fullName || profile.name,
  };
}
