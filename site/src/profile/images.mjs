/**
 * This profile's brand images, as SVG strings.
 *
 * `scripts/gen-images.mjs` owns the rasteriser, the file names and the
 * manifest — all the same for everybody. This file owns what the pictures look
 * like, which is not. Every profile exports `palette` and `cards` with these
 * shapes.
 *
 * Plain ESM: it runs under `node` with only the TypeScript resolve hook, so no
 * imports from the Astro side of the tree.
 */

import { markPaths } from './data/logo.ts';
import { ui } from './data/ui.ts';
import { palette as tokens } from './palette.ts';
import { lookOf } from './looks.mjs';
import settings from '@instance/settings.json' with { type: 'json' };

// The site's palette, verbatim. Aliased to `C` because it is interpolated into
// a few hundred SVG attributes below, and because this file also exports a
// `palette` of its own shape for the manifest.
const C = tokens;

/**
 * @param {{ profile: any, content: any, host: string }} input
 * @returns {Record<string, string>} file name to SVG document
 */
export function cards({ profile, content, host }) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const W = 1200;
  const H = 630;

  /* The card is a file open in an editor: a dotted canvas, a gutter of line
     numbers down the left, and the content set as if it were source. Nothing
     here is a screenshot of a terminal — a picture of a terminal at thumbnail
     size is a grey rectangle. */

  const FONT = 'Helvetica Neue, Helvetica, Arial, sans-serif';
  const MONO = 'SF Mono, Menlo, Consolas, DejaVu Sans Mono, monospace';

  /* Only the technical look is set as code. The others use their own type, so a
     nurse's or a teacher's card does not read as a source file. */
  const look = lookOf(settings);
  const NAME = look.gutter ? MONO : look.fonts.display.includes('sans') ? FONT : 'Georgia, DejaVu Serif, serif';
  const META = look.gutter ? MONO : FONT;
  const COMMENT = look.gutter ? '// ' : '';

  const defs = `
    <defs>
      <pattern id="dots" width="32" height="32" patternUnits="userSpaceOnUse">
        <circle cx="1" cy="1" r="1" fill="${C.line}"/>
      </pattern>
      <linearGradient id="wash" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${C.amber}" stop-opacity="0.16"/>
        <stop offset="55%" stop-color="${C.amber}" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="rule" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="${C.amber}"/>
        <stop offset="100%" stop-color="${look.gutter ? C.signal : C.amberDim}"/>
      </linearGradient>
    </defs>`;

  const backdrop = `
    <rect width="${W}" height="${H}" fill="${C.void}"/>
    <rect width="${W}" height="${H}" fill="url(#dots)" opacity="0.9"/>
    <rect width="${W}" height="${H}" fill="url(#wash)"/>`;

  /** The gutter: a ruled strip with line numbers, exactly as on the page. */
  const gutter = (from = 1, count = 14) => !look.gutter ? '' : `
    <g>
      <rect x="0" y="0" width="72" height="${H}" fill="${C.hull}"/>
      <rect x="71" y="0" width="1" height="${H}" fill="${C.line}"/>
      <g font-family="${MONO}" font-size="15" fill="${C.inkFaint}" text-anchor="end">
        ${Array.from(
          { length: count },
          (_, i) => `<text x="52" y="${132 + i * 34}">${from + i}</text>`,
        ).join('')}
      </g>
    </g>`;

  /** The mark, drawn straight into a card at an arbitrary size. */
  const markAt = (x, y, box) => `
    <g transform="translate(${x} ${y})">
      <rect width="${box}" height="${box}" rx="4" fill="${C.hull2}" stroke="${C.lineBright}" stroke-width="1.5"/>
      <g transform="translate(${box * 0.15} ${box * 0.15}) scale(${(box * 0.7) / 64})">
        ${markPaths.replaceAll('currentColor', C.amber)}
      </g>
    </g>`;

  /** The accent rule under the header, same gradient as the page. */
  const accentRule = (x, y, w) => `<rect x="${x}" y="${y}" width="${w}" height="3" fill="url(#rule)"/>`;

  /* --------------------------------------------------------------------------
   * Card 1 — the public Open Graph card. 1200x630, the size LinkedIn, X, Slack
   * and WhatsApp all expect.
   * ------------------------------------------------------------------------ */

  const stack = (content.stackGroups?.[0]?.items ?? []).slice(0, 5).map((i) => i.name);
  const infra = (content.stackGroups?.find((g) => g.kind === 'infra')?.items ?? [])
    .slice(0, 4)
    .map((i) => i.name);

  // Mono runs ≈0.6em per character; keep the name inside 700px.
  const nameSize = Math.min(84, Math.floor(700 / Math.max(1, profile.name.length * 0.6)));

  // Two lines, split at the space nearest the middle (the card fits ~60 chars at 28px).
  const hl = profile.headline;
  const cut = hl.length <= 60 ? -1 : hl.indexOf(' ', Math.floor(hl.length / 2));
  const headLines = cut < 0 ? [hl] : [hl.slice(0, cut), hl.slice(cut + 1)];

  const ogSvg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${defs}
    ${backdrop}
    ${gutter(1, 14)}
    ${markAt(112, 62, 52)}

    <g font-family="${META}">
      <text x="180" y="97" fill="${C.inkFaint}" font-size="19">${esc(host)}</text>

      <text x="112" y="200" fill="${C.inkFaint}" font-size="21">${profile.roleTitles[0] && profile.roleTitles[0] !== profile.headline ? `${COMMENT}${esc(profile.roleTitles[0])}` : ''}</text>

      <text x="112" y="${200 + nameSize + 14}" font-family="${NAME}" fill="${C.ink}" font-size="${nameSize}" font-weight="bold" letter-spacing="-2">
        ${esc(profile.name)}
      </text>
    </g>

    ${accentRule(112, 320, 220)}

    <g font-family="${FONT}">
      <text fill="${C.inkDim}" font-size="28">${headLines.map((l, i) => `<tspan x="112" y="${370 + i * 36}">${esc(l)}</tspan>`).join('')}</text>
    </g>

    <g font-family="${META}" font-size="20">
      <text x="112" y="446" fill="${C.data}">${esc(stack.join('  ·  '))}</text>
      <text x="112" y="482" fill="${C.inkFaint}">${esc(infra.join('  ·  '))}</text>
    </g>

    <g font-family="${META}" font-size="19">
      ${profile.availability ? `<circle cx="120" cy="546" r="6" fill="${C.signal}"/><text x="138" y="552" fill="${C.signal}">open to work</text>` : ''}
      <text x="${profile.availability ? 330 : 112}" y="552" fill="${C.inkFaint}">${esc(profile.locationRegion)}</text>
    </g>
  </svg>`;

  /* --------------------------------------------------------------------------
   * Card 2 — what an issued record link unfurls to in an inbox. Same furniture,
   * none of the detail: those URLs are private, so the preview says what the
   * page is and nothing more.
   * ------------------------------------------------------------------------ */

  const ogRecordSvg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${defs}
    ${backdrop}
    ${gutter(1, 14)}
    ${markAt(112, 62, 52)}

    <g transform="translate(112 196)" fill="none" stroke="${C.amber}" stroke-width="3" stroke-linecap="round">
      <rect x="3" y="16" width="34" height="26" rx="4"/>
      <path d="M11 16V9a9 9 0 0 1 18 0v7"/>
    </g>

    <g font-family="${META}">
      <text x="180" y="97" fill="${C.inkFaint}" font-size="19">${esc(host)}</text>
      <text x="176" y="228" fill="${C.amber}" font-size="21">${COMMENT}confidential · access by issued link</text>
      <text x="112" y="330" font-family="${NAME}" fill="${C.ink}" font-size="66" font-weight="bold" letter-spacing="-2">Detailed record</text>
    </g>

    ${accentRule(112, 366, 220)}

    <g font-family="${FONT}">
      <text x="112" y="424" fill="${C.inkDim}" font-size="26">
        ${esc(profile.name)}, ${esc(profile.jobTitleForSchema)}
      </text>
    </g>

    <g font-family="${META}" font-size="19" fill="${C.inkFaint}">
      <text x="112" y="490">verification required · single-use access · revocable</text>
    </g>
  </svg>`;

  /* --------------------------------------------------------------------------
   * Card 3 — the release shelf at /downloads. Its own card because the default
   * one sells the person, and somebody pasting a download link into a
   * chat is not shopping for one.
   *
   * The words are the page's own, imported rather than retyped. Versions are
   * deliberately absent: this file is rasterised by `pnpm gen:images` and the
   * PNG is committed, so anything here that changes per release would be stale
   * the day after it was generated. The dynamic half of that page lives in its
   * title, description and JSON-LD, which are rebuilt on every deploy.
   * ------------------------------------------------------------------------ */

  /* The first sentence of the page's lead. Capped because a card has one line
     for it and an editor working in `data/ui` cannot see this canvas. */
  const downloadable = (content.projects ?? []).some((project) => project.repoUrl || project.releasesUrl);
  const shelfTitle = String(downloadable ? ui.downloads.title : ui.downloads.emptyTitle);
  const shelfLead = String(downloadable ? ui.downloads.lead : ui.downloads.empty).split('. ')[0].slice(0, 78);

  const ogDownloadsSvg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${defs}
    ${backdrop}
    ${gutter(1, 14)}
    ${markAt(112, 62, 52)}

    <g transform="translate(112 196)" fill="none" stroke="${C.amber}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
      <path d="M20 6v24"/>
      <path d="M9 20l11 11 11-11"/>
      <path d="M4 40h32"/>
    </g>

    <g font-family="${META}">
      <text x="180" y="97" fill="${C.inkFaint}" font-size="19">${esc(host)}</text>
      <text x="176" y="228" fill="${C.amber}" font-size="21">${downloadable ? `${COMMENT}no mirror · no sign-up` : ''}</text>
      <text x="112" y="330" font-family="${NAME}" fill="${C.ink}" font-size="62" font-weight="bold" letter-spacing="-2">${esc(shelfTitle)}</text>
    </g>

    ${accentRule(112, 366, 220)}

    <g font-family="${FONT}">
      <text x="112" y="424" fill="${C.inkDim}" font-size="26">${esc(shelfLead)}</text>
    </g>

    <g font-family="${META}" font-size="19" fill="${C.inkFaint}">
      <text x="112" y="490">${esc(host)}/downloads</text>
    </g>
  </svg>`;

  return { 'og.png': ogSvg, 'og-record.png': ogRecordSvg, 'og-downloads.png': ogDownloadsSvg };
}

/**
 * The free cover for a blog post, drawn in the browser by the post editor.
 *
 * Only system fonts: an SVG loaded as an image cannot fetch one.
 *
 * @param {{ title: string, category: string, tags: string[], author: string, host: string }} input
 * @returns {string} a 1200x630 SVG document
 */
export function postCard({ title, category, tags, author, host }) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const FONT = 'Helvetica Neue, Helvetica, Arial, sans-serif';
  const MONO = 'SF Mono, Menlo, Consolas, DejaVu Sans Mono, monospace';
  const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}\u2026` : s);

  /* Greedy wrap by character count; a smaller size once three lines are not enough. */
  const wrap = (size) => {
    const max = Math.floor(1010 / (size * 0.56));
    const lines = [''];
    for (const word of title.trim().split(/\s+/)) {
      const joined = `${lines.at(-1)} ${word}`.trim();
      if (joined.length <= max || !lines.at(-1)) lines[lines.length - 1] = joined;
      else lines.push(word);
    }
    return lines.map((line) => clip(line, max));
  };
  const size = wrap(76).length > 3 ? 56 : 76;
  const all = wrap(size);
  const lines = all.length > 4 ? [...all.slice(0, 3), `${all[3]}\u2026`] : all;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
    <rect width="1200" height="630" fill="${C.void}"/>
    <rect width="12" height="630" fill="${C.amber}"/>
    <g transform="translate(96 72) scale(0.8)">${markPaths.replaceAll('currentColor', C.amber)}</g>
    <text x="164" y="104" font-family="${MONO}" font-size="22" fill="${C.inkFaint}">${esc(host)}</text>
    <text x="96" y="196" font-family="${MONO}" font-size="24" fill="${C.amber}">${esc(clip(category, 60))}</text>
    <g font-family="${FONT}" font-size="${size}" font-weight="bold" fill="${C.ink}">
      ${lines.map((line, i) => `<text x="96" y="${210 + size + i * size * 1.12}">${esc(line)}</text>`).join('')}
    </g>
    <g font-family="${MONO}" font-size="22">
      <text x="96" y="566" fill="${C.ink}">${esc(author)}</text>
      <text x="1104" y="566" text-anchor="end" fill="${C.inkFaint}">${esc(clip(tags.map((t) => `#${t}`).join('  '), 55))}</text>
    </g>
  </svg>`;
}

/** The manifest and `theme-color` values. Read from the same palette. */
export const palette = {
  background: tokens.void,
  theme: tokens.void,
};
