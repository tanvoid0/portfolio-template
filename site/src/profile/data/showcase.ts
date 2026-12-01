/**
 * Where a project's pictures come from when nobody wrote any down.
 *
 * `scripts/sync-showcase.mjs` walks each project's repository and lands what it
 * finds there — the application icon, the screenshots under `docs/` — in
 * `public/projects/<slug>/` and in `showcase.json` beside this file. That file
 * is generated and committed, so a project that gains a screenshot upstream
 * gains one here on the next sync, with no edit to the content record.
 *
 * The rule this file exists to hold is precedence, and it runs one way only:
 * what a person put in the record wins. `project.icon` and `project.screenshots`
 * are a deliberate choice — this shot, in this order, with this alt text — and
 * the manifest fills in only where the record is silent. The two are never
 * merged: a project that lists two screenshots of its own shows those two, not
 * those two plus whatever a directory scan happened to pick up next to them.
 *
 * Every surface goes through `assetsFor`. Before it, `Downloads.astro` and
 * `Project.astro` each read `project.icon` and `project.screenshots` directly
 * and each carried its own `&&` guard, which is how a page ends up rendering an
 * empty bordered box for a project that has no pictures at all.
 */

import manifestJson from '@instance/showcase.json' with { type: 'json' };
import { clamp, clean } from '@lib/format';
import type { Project } from './types';

interface ShowcaseEntry {
  /** How the sync found them. Nothing on the site branches on it; it is there
      so a surprising picture can be traced back to a manifest or to the scan. */
  source: 'manifest' | 'convention';
  icon?: string;
  screenshots?: { src: string; alt: string; caption?: string }[];
  /** The repository's `product` block, exactly as written. Unchecked until
      `productFor` reads it. */
  product?: unknown;
}

/* Typed once, here. TypeScript reads the JSON's *literal* shape — the exact
   slugs that happen to be in it the day it is compiled — so untyped it would
   claim `assetsFor` only works for those, and every caller would need its own
   cast to say otherwise. */
const manifest = manifestJson as Record<string, ShowcaseEntry>;

/**
 * The pictures to render for one project, record first, manifest second.
 *
 * Always returns both fields. A project with neither gets `''` and `[]` rather
 * than `undefined`, so a caller can render the icon into a `src` and map the
 * screenshots without inventing a guard for the empty case — which was the
 * thing each page used to get subtly differently.
 */
export function assetsFor(project: Project): {
  icon: string;
  screenshots: NonNullable<Project['screenshots']>;
} {
  const found = manifest[project.slug];

  /* Falsy rather than nullish on both: a field cleared in the dashboard comes
     back as `''` or `[]`, not as `undefined`, and an empty value is the record
     having nothing to say — exactly the case the manifest is here to answer. */
  return {
    icon: project.icon || found?.icon || '',
    screenshots: project.screenshots?.length ? project.screenshots : found?.screenshots ?? [],
  };
}

/**
 * What the product does, in its own repository's words.
 *
 * Here the precedence runs the other way from the pictures: the repository
 * wins. A picture in the record is a person overriding a directory scan. A
 * description in the repository is the product stating what it is, kept next to
 * the code that changes it, and it is the one place that is meant to be true
 * across every site that shows the project. The record is the fallback, so a
 * project whose repository says nothing, or could not be read at the last sync,
 * still renders exactly what it rendered before.
 */
export interface Product {
  /** One line. Replaces the record's tagline when present, everywhere. */
  tagline: string;
  /** Two or three sentences: what it does and for whom. */
  summary: string;
  features: { title: string; detail: string }[];
  /** "Windows 10 and 11", "Android 10+". Shown as written. */
  platforms: string[];
}

/**
 * The repository's block, checked. It is somebody else's file arriving through
 * a script nobody watches, so anything that is not the right shape is dropped
 * rather than rendered, and every string is clamped to a length the layouts
 * survive. Always returns every field, empty when there is nothing to say.
 */
export function cleanProduct(raw: unknown): Product {
  const block = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const text = (value: unknown, max: number) => clamp(clean(value), max);
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

  return {
    tagline: text(block.tagline, 160),
    summary: text(block.summary, 600),
    features: list(block.features)
      .map((item) => {
        const feature = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
        return { title: text(feature.title, 70), detail: text(feature.detail, 240) };
      })
      .filter((feature) => feature.title)
      .slice(0, 8),
    platforms: list(block.platforms)
      .map((platform) => text(platform, 40))
      .filter(Boolean)
      .slice(0, 6),
  };
}

export const productFor = (project: Pick<Project, 'slug'>): Product =>
  cleanProduct(manifest[project.slug]?.product);
