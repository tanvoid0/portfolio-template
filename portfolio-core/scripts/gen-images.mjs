#!/usr/bin/env node
/**
 * Generates every static brand image for the site: the favicon, the touch
 * icons, the social cards and the web app manifest.
 *
 *   pnpm gen:images
 *
 * This file is the rasteriser and nothing more. What the pictures look like
 * lives in `@profile/images.mjs`, and the mark itself in `@profile/data/logo`,
 * so a change to either shows up on the next run instead of quietly going
 * stale in a hand-written SVG. Only `/` is indexable — every other route is
 * noindex — so there is nothing to gain from rendering a card per URL at
 * request time; these are built once and served as static files.
 *
 * Rasterises with `sharp` (a devDependency — pnpm does not hoist Astro's own
 * copy to the root, so it is declared rather than borrowed). Output is
 * committed to the profile's `public/` and served as plain static files.
 */
import { register } from 'node:module';
import { instanceDir, siteUrl } from '../instance.mjs';
import { existsSync } from 'node:fs';
import sharp from 'sharp';
import { writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

register('./ts-resolve.mjs', import.meta.url);

/* The profile's own `.env`, so a DATABASE_URI in it means the cards say what the
   site says. Loaded before the imports below, which read it. */
if (existsSync('.env')) process.loadEnvFile('.env');

/* The record, falling back to the bundled `site.ts` when it cannot be reached. */
const { getSiteContent, defaultContent } = await import('../src/lib/content.ts');
const { baseLocale } = await import('@profile/data/locales');
const { markSvg } = await import('@profile/data/logo');
const { cards, palette } = await import('@profile/images.mjs');

const publicDir = resolve(instanceDir(), 'public');
const content = await getSiteContent();
if (content === defaultContent) console.log('Drawing from instance/content.json (no stored record).');

/* Cards and manifest are one image each, so a translated field is read in the
   base language. */
const profile = Object.fromEntries(
  Object.entries(content.profile).map(([key, value]) => [key, value?.[baseLocale] ?? value]),
);

/* No address yet means none on the card, not a placeholder one. */
const host = siteUrl()
  .replace(/^https?:\/\//, '')
  .replace(/\/$/, '')
  .replace(/^example\.com$/, '');

await mkdir(publicDir, { recursive: true });

const png = (svg, file, size) =>
  (size ? sharp(Buffer.from(svg)).resize(size, size) : sharp(Buffer.from(svg)))
    .png({ compressionLevel: 9 })
    .toFile(join(publicDir, file));

const written = ['favicon.svg', 'site.webmanifest'];

await writeFile(join(publicDir, 'favicon.svg'), `${markSvg({ size: 64 })}\n`);

for (const [file, svg] of Object.entries(cards({ profile, content, host }))) {
  await png(svg, file);
  written.push(file);
}

// Touch icons carry an inset: iOS crops to a squircle and Android to a circle.
await png(markSvg({ size: 512, inset: 7 }), 'apple-touch-icon.png', 180);
await png(markSvg({ size: 512, inset: 7 }), 'icon-512.png', 512);
await png(markSvg({ size: 512, inset: 12 }), 'icon-maskable-512.png', 512);
written.push('apple-touch-icon.png', 'icon-512.png', 'icon-maskable-512.png');

// Web app manifest, so a saved-to-homescreen copy looks intentional.
await writeFile(
  join(publicDir, 'site.webmanifest'),
  `${JSON.stringify(
    {
      name: `${profile.name}, ${profile.jobTitleForSchema}`,
      short_name: `${profile.name.split(' ')[0][0]}. ${profile.name.split(' ').at(-1)}`,
      description: profile.shortSummary,
      start_url: '/',
      display: 'standalone',
      background_color: palette.background,
      theme_color: palette.theme,
      icons: [
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        { src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
      ],
    },
    null,
    2,
  )}\n`,
);

console.log(`Generated for "${profile.name}": ${written.sort().join(', ')}`);

/* The store may hold an open Mongo connection; do not wait for it to time out. */
process.exit(0);
