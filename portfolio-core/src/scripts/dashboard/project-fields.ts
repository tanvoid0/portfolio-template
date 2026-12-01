/**
 * A project entry as form text, and back again. No DOM.
 *
 * Only a field whose text was changed is written, so everything else (locale
 * maps, `apps`, `screenshots`, keys the form has never heard of) survives
 * exactly as it was. In a localised field the base language is replaced and the
 * other languages are kept.
 */

import { isLocalised, t } from '../../lib/i18n';

export type ProjectRecord = Record<string, any>;
export type ProjectValues = Record<string, string>;

export const KINDS = ['product', 'open-source', 'internal', 'side'];
export const STATUSES = ['live', 'in-progress', 'archived'];

type Shape = 'plain' | 'prose' | 'lines' | 'paragraphs' | 'list' | 'metrics';

const FIELDS: Record<string, Shape> = {
  name: 'plain',
  slug: 'plain',
  kind: 'plain',
  status: 'plain',
  period: 'plain',
  role: 'prose',
  tagline: 'prose',
  problem: 'prose',
  approach: 'prose',
  outcome: 'lines',
  detail: 'paragraphs',
  stack: 'list',
  metrics: 'metrics',
  repoUrl: 'plain',
  liveUrl: 'plain',
  releasesUrl: 'plain',
};

const split = (text: string, by: RegExp): string[] =>
  text.split(by).map((part) => part.trim()).filter(Boolean);

function format(shape: Shape, value: any, base: string): string {
  const own: any = shape === 'plain' || shape === 'list' || shape === 'metrics' ? value : t(value, base);
  if (own === undefined || own === null) return '';
  if (!Array.isArray(own)) return String(own).replace(/\r\n/g, '\n');
  if (shape === 'metrics') return own.map((m) => `${t(m.label, base) ?? ''} | ${m.value ?? ''}`).join('\n');
  return own.join(shape === 'list' ? ', ' : shape === 'paragraphs' ? '\n\n' : '\n');
}

/** Replaces the base language of a localised value; a plain one is just replaced. */
function localise(old: unknown, next: unknown, base: string): unknown {
  return isLocalised(old) ? { ...(old as object), [base]: next } : next;
}

function parseMetrics(text: string, old: any[], base: string): unknown[] {
  const lines = split(text, /\n/);
  return lines.map((line, index) => {
    const at = line.indexOf('|');
    if (at < 0) throw new Error(`Metric "${line}" needs a "|" between label and value.`);
    const label = line.slice(0, at).trim();
    // Same label wins; same position is only trusted when nothing was added or removed.
    const was = old.find((m) => t(m.label, base) === label) ?? (lines.length === old.length ? old[index] : undefined);
    return { ...was, label: localise(was?.label, label, base), value: line.slice(at + 1).trim() };
  });
}

export function toValues(project: ProjectRecord, base: string): ProjectValues {
  return Object.fromEntries(
    Object.entries(FIELDS).map(([key, shape]) => [key, format(shape, project[key], base)]),
  );
}

export function applyValues(project: ProjectRecord, values: ProjectValues, base: string): ProjectRecord {
  const before = toValues(project, base);
  const next: ProjectRecord = { ...project };

  for (const [key, shape] of Object.entries(FIELDS)) {
    const text = (values[key] ?? '').replace(/\r\n/g, '\n');
    if (text === before[key]) continue;
    const old = project[key];
    if (shape === 'plain') next[key] = text.trim();
    else if (shape === 'prose') next[key] = localise(old, text.trim(), base);
    else if (shape === 'list') next[key] = split(text, /[,\n]/);
    else if (shape === 'metrics') next[key] = parseMetrics(text, old ?? [], base);
    else next[key] = localise(old, split(text, shape === 'lines' ? /\n/ : /\n\s*\n/), base);
  }
  return next;
}

/** The shape every new entry starts from: all the keys the pages read. */
export const blankProject = (): ProjectRecord => ({
  id: '',
  slug: '',
  name: '',
  kind: 'side',
  status: 'in-progress',
  period: '',
  role: '',
  tagline: '',
  problem: '',
  approach: '',
  outcome: [],
  stack: [],
  repoUrl: '',
  liveUrl: '',
  metrics: [],
});

/**
 * The projects array with one entry added (`editing` null) or replaced, found by
 * the slug it had when it was opened. Throws rather than create a second
 * project at one address.
 */
export function upsertProject(
  projects: ProjectRecord[],
  editing: string | null,
  values: ProjectValues,
  base: string,
): ProjectRecord[] {
  const index = editing === null ? -1 : projects.findIndex((p) => p.slug === editing);
  if (editing !== null && index < 0) throw new Error(`"${editing}" is no longer in the content.`);

  const next = applyValues(index < 0 ? blankProject() : projects[index]!, values, base);
  if (!next.name || !next.slug) throw new Error('A project needs a name and a slug.');
  if (projects.some((p, i) => i !== index && p.slug === next.slug)) {
    throw new Error(`Another project already uses the slug "${next.slug}".`);
  }
  if (index < 0) {
    next.id = next.slug;
    return [...projects, next];
  }
  return projects.map((p, i) => (i === index ? next : p));
}
