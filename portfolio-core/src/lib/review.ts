/**
 * Change review for generated documents.
 *
 * The generator returns a whole rewritten document, which is the wrong unit for
 * a human to judge — you either take everything the model did or none of it.
 * This module breaks the difference between the baseline and the tailored
 * document into individually reviewable changes, each of which can be kept,
 * discarded or amended, and rebuilds the final document from those decisions.
 *
 * Everything is expressed as text, because text is what the reviewer is
 * actually judging. A field knows how to read itself out of a document as
 * plain text and how to write that text back, so the UI never has to know
 * anything about the document shape.
 *
 * Apply always starts from the BASELINE, never from the tailored document:
 * discarding a change must restore the known-correct text, not whatever the
 * model happened to leave nearby.
 */

import type { ApplicationDocument, CvDocument, LetterDocument } from './documents';

export interface ReviewField {
  /** Stable across regenerations of the same baseline — the UI keys off it. */
  id: string;
  label: string;
  /** `lines` fields are lists: one item per line. */
  kind: 'text' | 'lines';
  hint?: string;
  read(doc: ApplicationDocument): string;
  write(doc: ApplicationDocument, value: string): void;
}

export interface Change {
  id: string;
  label: string;
  kind: 'text' | 'lines';
  hint?: string;
  before: string;
  after: string;
}

/* -------------------------------------------------------------------------- */
/* text <-> structure                                                          */
/* -------------------------------------------------------------------------- */

const lines = (value: string): string[] =>
  value
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** "Pastry: lamination, tempering" */
function parseSkills(value: string): CvDocument['skills'] {
  return lines(value)
    .map((line) => {
      const at = line.indexOf(':');
      const label = at >= 0 ? line.slice(0, at).trim() : 'Other';
      const items = (at >= 0 ? line.slice(at + 1) : line)
        .split(',')
        .map((i) => i.trim())
        .filter(Boolean);
      return { label, items };
    })
    .filter((g) => g.items.length);
}

/** "Food hygiene, Example Awards, 2025" */
function parseCertifications(value: string): CvDocument['certifications'] {
  return lines(value).map((line) => {
    const [title = '', issuer = '', date = ''] = line.split(/\s*,\s*/);
    return { title: title.trim(), issuer: issuer.trim(), date: date.trim() };
  });
}

/** "Work authorisation: no sponsorship needed" */
function parseAdditional(value: string): CvDocument['additional'] {
  return lines(value).map((line) => {
    const at = line.indexOf(':');
    return at >= 0
      ? { label: line.slice(0, at).trim(), value: line.slice(at + 1).trim() }
      : { label: '', value: line };
  });
}

/* -------------------------------------------------------------------------- */
/* fields                                                                      */
/* -------------------------------------------------------------------------- */

const cv = (doc: ApplicationDocument): CvDocument => doc as CvDocument;
const letter = (doc: ApplicationDocument): LetterDocument => doc as LetterDocument;

function cvFields(baseline: CvDocument): ReviewField[] {
  return [
    {
      id: 'header.title',
      label: 'Job title on the CV',
      kind: 'text',
      read: (d) => cv(d).header.title,
      write: (d, v) => {
        cv(d).header.title = v.trim();
      },
    },
    {
      id: 'summary',
      label: 'Professional summary',
      kind: 'text',
      read: (d) => cv(d).summary,
      write: (d, v) => {
        cv(d).summary = v.trim();
      },
    },
    {
      id: 'skills',
      label: 'Key skills',
      kind: 'lines',
      hint: 'One group per line, written as "Group: item, item".',
      read: (d) => cv(d).skills.map((g) => `${g.label}: ${g.items.join(', ')}`).join('\n'),
      write: (d, v) => {
        cv(d).skills = parseSkills(v);
      },
    },

    // Bullets are matched to the employer, not to a position in the list, so a
    // model that reorders or drops a job still lands its bullets on the right
    // one — and the write always targets the baseline's own index.
    ...baseline.experience.map((job, index) => ({
      id: `experience.${index}.bullets`,
      label: `Experience: ${[job.role, job.company].filter(Boolean).join(', ')}`,
      kind: 'lines' as const,
      hint: 'One bullet per line.',
      read: (d: ApplicationDocument) => {
        const list = cv(d).experience ?? [];
        const match = list.find((e) => e.company === job.company && e.role === job.role) ?? list[index];
        return (match?.bullets ?? []).join('\n');
      },
      write: (d: ApplicationDocument, v: string) => {
        const target = cv(d).experience[index];
        if (target) target.bullets = lines(v);
      },
    })),

    // Same matching rule as experience: find the project by name, fall back to
    // the position, and always write to the baseline's own index.
    ...(baseline.projects ?? []).map((project, index) => ({
      id: `projects.${index}.bullets`,
      label: `Project: ${project.name}`,
      kind: 'lines' as const,
      hint: 'One bullet per line.',
      read: (d: ApplicationDocument) => {
        const list = cv(d).projects ?? [];
        const match = list.find((p) => p.name === project.name) ?? list[index];
        return (match?.bullets ?? []).join('\n');
      },
      write: (d: ApplicationDocument, v: string) => {
        const target = cv(d).projects?.[index];
        if (target) target.bullets = lines(v);
      },
    })),

    {
      id: 'certifications',
      label: 'Licences, certifications and training',
      kind: 'lines',
      hint: 'One per line, written as "Title, issuer, date".',
      read: (d) =>
        cv(d)
          .certifications.map((c) => [c.title, c.issuer, c.date].filter(Boolean).join(', '))
          .join('\n'),
      write: (d, v) => {
        cv(d).certifications = parseCertifications(v);
      },
    },
    {
      id: 'languages',
      label: 'Languages',
      kind: 'lines',
      hint: 'One per line.',
      read: (d) => cv(d).languages.join('\n'),
      write: (d, v) => {
        cv(d).languages = lines(v);
      },
    },
    {
      id: 'additional',
      label: 'Additional information',
      kind: 'lines',
      hint: 'One per line, written as "Label: value".',
      read: (d) => cv(d).additional.map((a) => `${a.label}: ${a.value}`).join('\n'),
      write: (d, v) => {
        cv(d).additional = parseAdditional(v);
      },
    },
  ];
}

function letterFields(baseline: LetterDocument, tailored: LetterDocument): ReviewField[] {
  // The model may write more or fewer paragraphs than the baseline has; review
  // every slot either of them uses so nothing is silently dropped.
  const count = Math.max(baseline.paragraphs.length, tailored.paragraphs.length);

  return [
    {
      id: 'subject',
      label: 'Subject line',
      kind: 'text',
      read: (d) => letter(d).subject,
      write: (d, v) => {
        letter(d).subject = v.trim();
      },
    },
    {
      id: 'greeting',
      label: 'Greeting',
      kind: 'text',
      read: (d) => letter(d).greeting,
      write: (d, v) => {
        letter(d).greeting = v.trim();
      },
    },
    ...Array.from({ length: count }, (_, index) => ({
      id: `paragraphs.${index}`,
      label: `Paragraph ${index + 1}`,
      kind: 'text' as const,
      read: (d: ApplicationDocument) => letter(d).paragraphs[index] ?? '',
      write: (d: ApplicationDocument, v: string) => {
        letter(d).paragraphs[index] = v.trim();
      },
    })),
    {
      id: 'closing',
      label: 'Sign-off',
      kind: 'text',
      read: (d) => letter(d).closing,
      write: (d, v) => {
        letter(d).closing = v.trim();
      },
    },
  ];
}

export function reviewFields(baseline: ApplicationDocument, tailored: ApplicationDocument): ReviewField[] {
  return baseline.kind === 'cv'
    ? cvFields(baseline)
    : letterFields(baseline, tailored as LetterDocument);
}

/* -------------------------------------------------------------------------- */
/* diff and apply                                                              */
/* -------------------------------------------------------------------------- */

/** Whitespace is not a change worth a reviewer's attention. */
const norm = (value: string): string => lines(value).join('\n');

/** One entry per field the model actually changed. */
export function diffDocuments(baseline: ApplicationDocument, tailored: ApplicationDocument): Change[] {
  if (baseline.kind !== tailored.kind) return [];

  return reviewFields(baseline, tailored)
    .map((field) => ({
      id: field.id,
      label: field.label,
      kind: field.kind,
      hint: field.hint,
      before: norm(field.read(baseline)),
      after: norm(field.read(tailored)),
    }))
    .filter((change) => change.before !== change.after);
}

/**
 * Rebuilds the document from the baseline plus the accepted changes, keyed by
 * change id. The value is whatever the reviewer settled on, so an amended
 * change is applied exactly like an untouched one.
 */
export function applyChanges(
  baseline: ApplicationDocument,
  tailored: ApplicationDocument,
  accepted: Record<string, string>,
): ApplicationDocument {
  const result = structuredClone(baseline);
  const fields = reviewFields(baseline, tailored);

  for (const [id, value] of Object.entries(accepted)) {
    fields.find((f) => f.id === id)?.write(result, value);
  }

  if (result.kind === 'letter') {
    // A discarded extra paragraph leaves a hole in the array.
    result.paragraphs = result.paragraphs.filter((p) => typeof p === 'string' && p.trim());
  }

  return result;
}
