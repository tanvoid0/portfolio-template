/**
 * This profile's palette, once.
 *
 * Every colour the site is allowed to use is here. Four consumers cannot read
 * a CSS custom property and used to keep their own copy of these hexes: the
 * social cards, the outbound email, the favicon and the browser theme colour,
 * so all four import this file instead.
 *
 * The one place the values are repeated is the `@theme` block at the top of
 * `styles/global.css`, because Tailwind builds its `bg-…` / `text-…` utilities
 * at compile time from literal CSS and cannot import TypeScript. That copy is
 * not trusted: `pnpm test:palette` parses it and fails if any `--color-*`
 * disagrees with the key below. The dark values live in `global.css` under a
 * `[data-theme="dark"]` block, which that check deliberately ignores: this file
 * holds the light theme, the one the social card and the favicon render in.
 *
 * ── What the names mean here ──────────────────────────────────────────────
 *
 * The fifteen contract names are fixed by the shared pages in @portfolio/core.
 * What they *hold* is this profile's decision.
 *
 * The default is a drawing office: stone-grey paper, near-black ink, and one
 * blueprint blue. Drawings were printed in blue for a century, so
 * the accent has a history behind it.
 *
 *   void…lineBright   the stone ground, the lighter sheet a panel sits on, the
 *                     darker stone a band or a secondary button is filled with,
 *                     and the quiet lines the dashboard's tables still use.
 *   amber             THE accent, blueprint blue: the primary action, a link,
 *                     the one field of colour at the foot of the page. Nothing
 *                     else. The name is the contract's, not the colour's.
 *   amberDim          the same blue, deeper: pressed, hovered.
 *   data              figures are set in the ink. On a page whose argument is
 *                     its numbers, a number in a colour reads as a link.
 *   signal            green: passing, published, healthy.
 *   caution           red: failing, expiring, destructive.
 *
 * Green and red are *states*. They belong on a badge, never in the hero and
 * never in body prose.
 */

import settings from '@instance/settings.json' with { type: 'json' };
import { lookOf } from './looks.mjs';

const base = {
  /* --- Surfaces: stone paper, a lighter sheet, darker stone -------------- */
  void: '#dfdedb', //        the page ground
  hull: '#e9e8e5', //        a sheet lifted off the ground, one step lighter
  hull2: '#d4d3cf', //       a band, a secondary button, one step darker
  hull3: '#c9c8c3', //       a deeper step, hover

  /* --- Lines: tables and form fields only -------------------------------- */
  line: '#cbcac5',
  lineBright: '#b3b2ac',

  /* --- Ink ---------------------------------------------------------------- */
  ink: '#26251e', //         body text, about 12:1 on the ground
  inkDim: '#45433c', //      secondary text, about 7:1
  inkFaint: '#5a5850', //    labels and captions, still 5:1 so they can be read

  /* --- Accents ------------------------------------------------------------ */
  amber: '#2456d6', //       blueprint blue: the action, links, the closing field
  amberDim: '#1a40a8', //    pressed and hovered
  signal: '#2f6b45', //      passing / published / healthy
  signalDim: '#24543a',
  caution: '#b3261e', //     failing, expiring, destructive
  data: '#26251e', //        figures, in the ink
} as const;

export type PaletteToken = keyof typeof base;

/** The light colours the record's look gives, for what cannot read CSS: cards, email, favicon. */
export const palette: Record<PaletteToken, string> = {
  ...base,
  ...lookOf(settings as { look?: string }).light,
  ...(settings as { colors?: { light?: Record<string, string> } }).colors?.light,
};

export default palette;
