import { clean, cleanList } from '../format';
import type { CvDocument, CvExperience, CvProject, LetterDocument } from './types';

/* -------------------------------------------------------------------------- */
/* validation — anything arriving from the model or the JSON editor            */
/* -------------------------------------------------------------------------- */

/**
 * Maps an array from an untrusted response, falling back to the baseline when
 * it is absent OR ends up empty. A model that drops a section is far more
 * likely to be failing than to be making an editorial decision, and silently
 * shipping a CV with no skills section is the worse outcome.
 */
function section<T>(input: unknown, map: (raw: any) => T[], fallback: T[]): T[] {
  if (!Array.isArray(input)) return fallback;
  const mapped = map(input);
  return mapped.length ? mapped : fallback;
}

/**
 * Coerces an untrusted object into a valid document. Missing fields become
 * empty rather than throwing, so a partially-formed model response still
 * produces something printable instead of an error page.
 */
export function coerceCv(input: any, fallback: CvDocument): CvDocument {
  if (!input || typeof input !== 'object') return fallback;

  return {
    kind: 'cv',
    filename: clean(input.filename) || fallback.filename,
    header: {
      name: clean(input.header?.name) || fallback.header.name,
      title: clean(input.header?.title) || fallback.header.title,
      location: clean(input.header?.location) || fallback.header.location,
      phone: clean(input.header?.phone) || fallback.header.phone,
      /* Always the record's. The model sees the public and the private address
         and may pick either; the private one is the one applications use. */
      email: fallback.header.email,
      linkedin: clean(input.header?.linkedin) || fallback.header.linkedin,
    },
    summary: clean(input.summary) || fallback.summary,

    skills: section(
      input.skills,
      (raw) =>
        raw
          .map((g: any) => ({ label: clean(g?.label), items: cleanList(g?.items) }))
          .filter((g: any) => g.items.length),
      fallback.skills,
    ),

    experience: section(
      input.experience,
      (raw) =>
        raw
          .map((job: any) => ({
            role: clean(job?.role),
            company: clean(job?.company),
            location: clean(job?.location),
            start: clean(job?.start),
            end: clean(job?.end),
            bullets: cleanList(job?.bullets),
          }))
          .filter((job: CvExperience) => job.role || job.company),
      fallback.experience,
    ),

    /* Absent on the baseline means this profile has no projects section, and a
       model must not be able to invent one: the fallback is `undefined`, so
       whatever it returns is dropped. */
    projects: fallback.projects
      ? section(
          input.projects,
          (raw) =>
            raw
              .map((p: any) => ({
                name: clean(p?.name),
                role: clean(p?.role),
                period: clean(p?.period),
                stack: cleanList(p?.stack),
                url: clean(p?.url),
                bullets: cleanList(p?.bullets),
              }))
              .filter((p: CvProject) => p.name),
          fallback.projects,
        )
      : undefined,

    education: section(
      input.education,
      (raw) =>
        raw
          .map((e: any) => ({
            qualification: clean(e?.qualification),
            institution: clean(e?.institution),
            location: clean(e?.location),
            period: clean(e?.period),
            note: clean(e?.note),
          }))
          .filter((e: any) => e.qualification),
      fallback.education,
    ),

    certifications: section(
      input.certifications,
      (raw) =>
        raw
          .map((c: any) => ({ title: clean(c?.title), issuer: clean(c?.issuer), date: clean(c?.date) }))
          .filter((c: any) => c.title),
      fallback.certifications,
    ),

    languages: section(input.languages, cleanList, fallback.languages),

    additional: section(
      input.additional,
      (raw) =>
        raw.map((a: any) => ({ label: clean(a?.label), value: clean(a?.value) })).filter((a: any) => a.value),
      fallback.additional,
    ),
  };
}

export function coerceLetter(input: any, fallback: LetterDocument): LetterDocument {
  if (!input || typeof input !== 'object') return fallback;

  const paragraphs = cleanList(input.paragraphs);

  return {
    kind: 'letter',
    filename: clean(input.filename) || fallback.filename,
    sender: {
      name: clean(input.sender?.name) || fallback.sender.name,
      addressLines: Array.isArray(input.sender?.addressLines)
        ? cleanList(input.sender.addressLines)
        : fallback.sender.addressLines,
      phone: clean(input.sender?.phone) || fallback.sender.phone,
      email: fallback.sender.email, // the record's, as on the CV
      linkedin: clean(input.sender?.linkedin) || fallback.sender.linkedin,
    },
    recipient: {
      name: clean(input.recipient?.name) || fallback.recipient.name,
      company: clean(input.recipient?.company) || fallback.recipient.company,
      addressLines: Array.isArray(input.recipient?.addressLines) ? cleanList(input.recipient.addressLines) : [],
    },
    date: clean(input.date) || fallback.date,
    subject: clean(input.subject) || fallback.subject,
    greeting: clean(input.greeting) || fallback.greeting,
    paragraphs: paragraphs.length ? paragraphs : fallback.paragraphs,
    closing: clean(input.closing) || fallback.closing,
    signature: clean(input.signature) || fallback.signature,
  };
}
