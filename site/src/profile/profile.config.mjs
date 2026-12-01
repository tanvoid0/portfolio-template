/**
 * Build-time configuration for the software-engineering profile.
 *
 * Read by `@portfolio/core/config` before Astro starts, so it must stay plain
 * ESM with no TypeScript and no imports from `src/`. Everything here is
 * something the build itself needs to know: which fonts to emit and which
 * extra pages this site adds. The canonical URL is in `instance/settings.json`.
 */

/**
 * Google Analytics, off by default. The banner, the script and the privacy
 * notice's wording follow PUBLIC_GA_MEASUREMENT_ID. The content security policy
 * is a file, so to use it also set this true and copy the policy the drift
 * check (`pnpm -C site test:vercel`) then prints into both `vercel.json` files.
 */
export const analytics = false;

/** Turns on the blog's routes, ISR and sitemap entry. Its two pages are in `routes`. */
export const blog = true;

/**
 * One family for everything a visitor reads: Fraunces, a serif with an optical
 * size axis, so it stays sharp at display size and firm in running text. There
 * is no separate body face: `styles/global.css` points both `--font-display`
 * and `--font-body` at it. IBM Plex Mono stays for real code and the
 * dashboard's fields.
 *
 * Self-hosted, straight from the files committed under `fonts/`. The `local`
 * provider is deliberate: a build that can fail because a font CDN is
 * unreachable is worse than one that reads the files off disk. Both faces are
 * under the SIL Open Font License, see `fonts/LICENSE.txt`.
 */
export const fonts = (dir) => [
  {
    name: 'Fraunces',
    cssVariable: '--font-display-family',
    provider: 'local',
    fallbacks: ['Georgia', 'Times New Roman', 'serif'],
    options: {
      variants: [{ src: [`${dir}/fonts/fraunces-latin-standard-normal.woff2`], weight: '100 900', style: 'normal' }],
    },
  },
  {
    name: 'Inter',
    cssVariable: '--font-sans-family',
    provider: 'local',
    fallbacks: ['Helvetica', 'Arial', 'sans-serif'],
    options: {
      variants: [{ src: [`${dir}/fonts/inter-latin-wght-normal.woff2`], weight: '100 900', style: 'normal' }],
    },
  },
  {
    name: 'IBM Plex Mono',
    cssVariable: '--font-mono-family',
    provider: 'local',
    fallbacks: ['ui-monospace', 'SF Mono', 'Menlo', 'monospace'],
    options: {
      variants: [
        { src: [`${dir}/fonts/ibm-plex-mono-latin-400-normal.woff2`], weight: 400, style: 'normal' },
        { src: [`${dir}/fonts/ibm-plex-mono-latin-500-normal.woff2`], weight: 500, style: 'normal' },
      ],
    },
  },
];

/** The record's look as a stylesheet, written beside global.css at every build. */
export { lookCss as look } from './looks.mjs';

/**
 * Pages this site adds on top of the shared routes. Injected by
 * `@portfolio/core/integration`, so a site with nothing extra simply omits the
 * export and no route appears.
 *
 * Several, because one page cannot hold it: `/projects` is the list a
 * reader can search and filter, `/experience` is the record they read
 * deliberately, and the project pages are where a case study can run past a
 * card without turning the homepage into an essay. `/downloads` is the fourth:
 * the projects that ship a binary, listed from their GitHub releases at build
 * time, so somebody who wants the program rather than the write-up gets it in
 * one click instead of three.
 *
 * `/projects` is declared before `/projects/[slug]`: a static route and a
 * dynamic sibling should never be left to resolve by luck.
 *
 * `/cv` is the fifth and is not a page of the site at all — it emits the shared
 * ATS document renderer's output verbatim, built from PUBLIC content only, so a
 * recruiter can save a CV without asking for one. The gated record still holds
 * everything private; see the note at the top of `pages/Cv.astro`.
 */
export const routes = [
  { pattern: '/projects', entrypoint: './src/profile/pages/Projects.astro' },
  { pattern: '/projects/[slug]', entrypoint: './src/profile/pages/Project.astro' },
  { pattern: '/downloads', entrypoint: './src/profile/pages/Downloads.astro' },
  { pattern: '/experience', entrypoint: './src/profile/pages/Experience.astro' },
  { pattern: '/cv', entrypoint: './src/profile/pages/Cv.astro' },
  /* Rendered on demand, so publishing a post needs no rebuild. */
  { pattern: '/blog', entrypoint: './src/profile/pages/Blog.astro', prerender: false },
  { pattern: '/blog/[slug]', entrypoint: './src/profile/pages/BlogPost.astro', prerender: false },
];
