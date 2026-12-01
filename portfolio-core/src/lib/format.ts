/**
 * Formatting helpers shared by the document renderer and by each profile's
 * baseline CV builder.
 *
 * They live in their own module because the two sides import each other:
 * `documents.ts` re-exports the builders from `@profile/cv`, and `@profile/cv`
 * needs these. A third module both can depend on keeps that acyclic.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-03" -> "Mar 2026". Anything unparseable is passed through untouched. */
export function monthLabel(iso: string | null, whenNull = 'Present'): string {
  if (!iso) return whenNull;
  const match = /^(\d{4})-(\d{2})/.exec(iso.trim());
  if (!match) return iso;
  return `${MONTHS[Number(match[2]) - 1] ?? ''} ${match[1]}`.trim();
}

/** Filesystem-safe slug for download filenames. */
export function slug(value: string): string {
  return (
    String(value ?? '')
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 60) || 'document'
  );
}

/**
 * Trims to a word boundary so a value never ends mid-word.
 *
 * Lives here rather than beside its first caller because a meta description
 * and an AI-written SEO field want the same cut, and the API route that owned
 * it imports `astro:env/server` — which a prerendered page cannot pull in.
 */
export function clamp(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
}

export const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export const cleanList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(clean).filter(Boolean) : [];

/** A request field cut to `max` characters, or '' when it is not a string. Not trimmed: the caller decides. */
export const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

/** A literal made safe to build into a `RegExp`. */
export const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "Senior Dev, Leeds" -> "senior-dev-leeds". Uncapped, so a caller that wants a limit slices. */
export const kebab = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
