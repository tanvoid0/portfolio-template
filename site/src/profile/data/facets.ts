/**
 * The one place a project becomes facets: where it runs, and what it is built
 * with. Shared by the Projects index and the Downloads shelf so "filter by
 * Windows" means the same thing on both, and a new platform or framework only
 * has to be taught here.
 *
 * Platforms are read from a release's own files when there are any (the honest
 * signal), then from a live URL, then from the stack as a last resort. The
 * frameworks facet is deliberately narrow: only the names the skill matrix
 * (`stackGroups`) classifies as a language or a framework, so the list stays
 * "React, Django, Rails" and not "Docker, Git, Linux". A framework the
 * matrix does not know is simply not offered as a filter — the fix is to add it
 * to the matrix, not to widen this.
 */
import type { ReleaseAsset } from '@lib/github';
import { ts } from '@lib/i18n';
import { techLogo } from './devicons';
import { baseLocale } from './locales';
import { ui } from './ui';
import type { Project, StackGroup } from './types';

const en = (value: unknown) => ts(value as never, baseLocale);

export type FacetPlatform = 'windows' | 'macos' | 'linux' | 'android' | 'web';
export const PLATFORM_ORDER: FacetPlatform[] = ['windows', 'macos', 'linux', 'android', 'web'];

const platformLabel = (p: FacetPlatform): string => en(ui.downloads.platformLabel[p] ?? ui.downloads.kindLabel.web);

/** The devicon logo for a platform, when devicon ships one (web has none). */
export const platformGlyph = (p: FacetPlatform): string | undefined =>
  p === 'web' ? undefined : techLogo(platformLabel(p));

/** Where a project runs: its release's files first, then a live URL, then stack. */
export function platformsOf(project: Project, assets: readonly ReleaseAsset[]): FacetPlatform[] {
  const found = new Set<FacetPlatform>();
  for (const asset of assets) if (asset.platform) found.add(asset.platform as FacetPlatform);
  if (project.liveUrl) found.add('web');
  if (found.size === 0) {
    const hay = project.stack.join(' ').toLowerCase();
    if (/\bwindows\b/.test(hay)) found.add('windows');
    if (/\bmac(os)?\b|\bapple\b|\bios\b/.test(hay)) found.add('macos');
    if (/\blinux\b/.test(hay)) found.add('linux');
    if (/\bandroid\b/.test(hay)) found.add('android');
  }
  return PLATFORM_ORDER.filter((p) => found.has(p));
}

/** The glyphs for a release's platforms, in canonical order (web dropped: no logo). */
export const platformGlyphsOf = (assets: readonly ReleaseAsset[]): { platform: FacetPlatform; svg: string }[] =>
  PLATFORM_ORDER.flatMap((platform) => {
    if (platform === 'web' || !assets.some((a) => a.platform === platform)) return [];
    const svg = platformGlyph(platform);
    return svg ? [{ platform, svg }] : [];
  });

/**
 * A matcher for the frameworks facet, built from the skill matrix. Splits
 * compound entries ("Express / Node", "Pandas / NumPy") and tolerates a trailing
 * version ("Vue 3" matches "Vue"), returning the stack token as written.
 */
export function frameworkMatcher(stackGroups: readonly StackGroup[]): (token: string) => string | null {
  const names = stackGroups
    .filter((g) => g.kind === 'language' || g.kind === 'framework')
    .flatMap((g) => g.items.map((i) => i.name))
    .flatMap((name) => name.split('/').map((s) => s.trim()))
    .filter(Boolean);
  const set = new Set(names.map((n) => n.toLowerCase()));
  return (token) => {
    const t = token.trim();
    const low = t.toLowerCase();
    if (set.has(low)) return t;
    const base = low.replace(/\s+v?\d+(\.\d+)*$/, '');
    return base !== low && set.has(base) ? t : null;
  };
}

/** The language/framework tokens of a stack, de-duplicated, order preserved. */
export const frameworksOf = (stack: readonly string[], match: (t: string) => string | null): string[] => {
  const out: string[] = [];
  for (const token of stack) {
    const hit = match(token);
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
};

/** One project's filter facts, ready to render as `data-*` on its card. */
export interface Facets {
  name: string;
  /** name + tagline + stack, lowered, for the search box. */
  search: string;
  platforms: FacetPlatform[];
  frameworks: string[];
  /** ISO date for the recency sort: release or last push. */
  date?: string;
  /** For the stars sort; omitted where there is nothing to count. */
  stars?: number;
}

export const facetsOf = (
  project: Project,
  opts: { assets?: readonly ReleaseAsset[]; match: (t: string) => string | null; date?: string; stars?: number },
): Facets => ({
  name: project.name,
  search: [project.name, en(project.tagline), ...project.stack].join(' ').toLowerCase(),
  platforms: platformsOf(project, opts.assets ?? []),
  frameworks: frameworksOf(project.stack, opts.match),
  date: opts.date || undefined,
  stars: opts.stars,
});

/** The `data-*` attributes the filter engine reads off one card. */
export const facetAttrs = (facets: Facets, index: number): Record<string, string> => ({
  'data-item': '',
  'data-index': String(index),
  'data-name': facets.name.toLowerCase(),
  'data-search': facets.search,
  'data-platforms': facets.platforms.join(' '),
  'data-frameworks': facets.frameworks.map((f) => f.toLowerCase()).join('|'),
  ...(facets.date ? { 'data-date': facets.date } : {}),
  ...(facets.stars != null ? { 'data-stars': String(facets.stars) } : {}),
});

/** The union a page's filter bar offers: every platform and framework in view. */
export function facetOptions(items: readonly Facets[]): {
  platforms: { key: FacetPlatform; label: string; svg?: string }[];
  frameworks: { key: string; label: string; svg?: string }[];
  hasStars: boolean;
  hasDate: boolean;
} {
  const platforms = new Set<FacetPlatform>();
  const frameworks = new Map<string, string>();
  let hasStars = false;
  let hasDate = false;
  for (const item of items) {
    item.platforms.forEach((p) => platforms.add(p));
    item.frameworks.forEach((f) => frameworks.set(f.toLowerCase(), f));
    if (item.stars != null && item.stars > 0) hasStars = true;
    if (item.date) hasDate = true;
  }
  return {
    platforms: PLATFORM_ORDER.filter((p) => platforms.has(p)).map((key) => ({
      key,
      label: platformLabel(key),
      svg: platformGlyph(key),
    })),
    frameworks: [...frameworks.entries()]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([key, label]) => ({ key, label, svg: techLogo(label) })),
    hasStars,
    hasDate,
  };
}
