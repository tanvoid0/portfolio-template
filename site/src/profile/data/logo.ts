/**
 * The mark, in one place.
 *
 * Rendered inline by <Logo />, and rasterised into favicon.svg, the touch
 * icons and the social cards by `scripts/gen-images.mjs`, so the browser tab,
 * the home screen and a LinkedIn preview all show the same shape.
 *
 * Geometry sits on a 64x64 grid: a prompt chevron and a block cursor. Two
 * shapes, nothing finer — anything with more detail silts up into a smudge at
 * a 16px favicon.
 */

import content from '@instance/content.json' with { type: 'json' };
import settings from '@instance/settings.json' with { type: 'json' };
import { lookOf } from '../looks.mjs';
import { palette } from '../palette';

/** `❯` — drawn as a stroke so it keeps its weight when the mark is scaled. */
const CHEVRON =
  '<path d="M14 20 L30 32 L14 44" fill="none" stroke="currentColor" stroke-width="7.4" stroke-linecap="round" stroke-linejoin="round"/>';

/** The block cursor sitting where the typed text would start. */
const CURSOR = '<rect x="36" y="37" width="16" height="7" rx="1" fill="currentColor"/>';

const chosen = settings as { look?: string; mark?: 'initials' | 'prompt' };

const initials = content.profile.name
  .trim()
  .split(/\s+/)
  .slice(0, 2)
  .map((word) => word[0])
  .join('')
  .toUpperCase()
  .replace(/[^\p{L}\p{N}]/gu, '');
const INITIALS = `<text x="32" y="43" text-anchor="middle" font-family="Georgia, serif" font-size="30" font-weight="600" fill="currentColor">${initials}</text>`;

/** Mark paths on a `0 0 64 64` viewBox, inheriting `currentColor`. */
export const markPaths = (chosen.mark ?? lookOf(chosen).mark) === 'prompt' ? CHEVRON + CURSOR : INITIALS;

export interface MarkOptions {
  /** Rendered pixel size. The viewBox stays 64x64 regardless. */
  size?: number;
  color?: string;
  /** `null` leaves the background transparent. */
  background?: string | null;
  /** Padding inside the 64-unit box — Apple crops touch icons to a squircle. */
  inset?: number;
}

/** A standalone SVG document for the mark. */
export function markSvg({
  size = 64,
  color = palette.amber,
  background = palette.void,
  inset = 0,
}: MarkOptions = {}): string {
  const scale = (64 - inset * 2) / 64;
  // Substituted rather than inherited: librsvg resolves `currentColor` against
  // a CSS cascade that a headless rasteriser does not have.
  const paths = markPaths.replaceAll('currentColor', color);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">`,
    background ? `<rect width="64" height="64" fill="${background}"/>` : '',
    `<g transform="translate(${inset} ${inset}) scale(${scale})">${paths}</g>`,
    '</svg>',
  ].join('');
}
