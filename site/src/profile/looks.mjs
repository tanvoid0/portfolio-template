/**
 * The looks a record can wear: colours for both themes, which type is used, the
 * mark, and whether the share cards have a code-editor gutter.
 * `instance/settings.json` picks one with `look` and may override colours.
 *
 * Plain ESM: the build config reads it before Astro exists.
 *
 * Token names are the palette's: `amber` is the accent, whatever its colour.
 */

const SERIF = 'var(--font-display-family)';
const SANS = 'var(--font-sans-family)';
const MONO = 'var(--font-mono-family)';

/** @typedef {Record<string, string>} Colors */
/** `glyph` is the display face's average letter width in ems, so a long name still fits. */
/** @typedef {{ label: string, fonts: { display: string, body: string }, glyph: number, mark: 'initials' | 'prompt', gutter: boolean, light: Colors, dark: Colors }} Look */

/** @type {Record<'editorial' | 'clean' | 'technical', Look>} */
export const looks = {
  /* The stylesheet's own colours, so there is nothing to override. */
  editorial: {
    label: 'Editorial: stone paper, blue, serif',
    fonts: { display: SERIF, body: SERIF },
    glyph: 0.5,
    mark: 'initials',
    gutter: false,
    light: {},
    dark: {},
  },
  clean: {
    label: 'Clean: white, teal, sans-serif',
    fonts: { display: SANS, body: SANS },
    glyph: 0.58,
    mark: 'initials',
    gutter: false,
    light: {
      void: '#ffffff', hull: '#f5f7f8', hull2: '#e9edef', hull3: '#dde3e6', line: '#e2e7ea', lineBright: '#c5cdd2',
      ink: '#111c1f', inkDim: '#33454a', inkFaint: '#4a5d63',
      amber: '#0f766e', amberDim: '#0b5750', signal: '#166534', signalDim: '#14532d', caution: '#b91c1c', data: '#111c1f',
    },
    dark: {
      void: '#0e1315', hull: '#161d20', hull2: '#1f282c', hull3: '#293438', line: '#293438', lineBright: '#3b4a50',
      ink: '#e4ecee', inkDim: '#bfcdd1', inkFaint: '#97a8ad',
      amber: '#2dd4bf', amberDim: '#5eead4', signal: '#4ade80', signalDim: '#15803d', caution: '#f87171', data: '#e4ecee',
    },
  },
  technical: {
    label: 'Technical: slate, green, monospace headings',
    fonts: { display: MONO, body: SANS },
    glyph: 0.63,
    mark: 'prompt',
    gutter: true,
    light: {
      void: '#eef1f4', hull: '#f8fafb', hull2: '#e0e6ec', hull3: '#d3dbe3', line: '#d3dbe3', lineBright: '#b6c2ce',
      ink: '#0f172a', inkDim: '#334155', inkFaint: '#475569',
      amber: '#146c34', amberDim: '#0f5127', signal: '#0369a1', signalDim: '#075985', caution: '#b91c1c', data: '#0f172a',
    },
    dark: {
      void: '#0b0f14', hull: '#121821', hull2: '#1a222d', hull3: '#232d3a', line: '#232d3a', lineBright: '#344152',
      ink: '#e2e8f0', inkDim: '#bcc6d3', inkFaint: '#93a0b1',
      amber: '#4ade80', amberDim: '#86efac', signal: '#38bdf8', signalDim: '#0369a1', caution: '#f87171', data: '#e2e8f0',
    },
  },
};

/** @param {{ look?: string }} [settings] */
export const lookOf = (settings = {}) => looks[/** @type {keyof typeof looks} */ (settings.look)] ?? looks.editorial;

/** `lineBright` is `--color-line-bright`, `hull2` is `--color-hull-2`. */
const cssName = (/** @type {string} */ token) =>
  token.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`).replace(/[0-9]$/, (digit) => `-${digit}`);

/**
 * The stylesheet that puts a record's look over the default one. Unlayered, so
 * it beats Tailwind's theme layer; the dark rule is one step more specific than
 * the stylesheet's own.
 *
 * @param {{ look?: string, colors?: { light?: Colors, dark?: Colors } }} settings
 */
export function lookCss(settings) {
  const look = lookOf(settings);
  const vars = (/** @type {Colors} */ colors) =>
    Object.entries(colors)
      .map(([token, value]) => `--color-${cssName(token)}:${value};`)
      .join('');
  return [
    '/* Written by the build from instance/settings.json. Do not edit. */',
    `:root{${vars({ ...look.light, ...settings.colors?.light })}--font-display:${look.fonts.display};--font-body:${look.fonts.body};--hero-glyph:${look.glyph};}`,
    `:root:root[data-theme='dark']{${vars({ ...look.dark, ...settings.colors?.dark })}}`,
    '',
  ].join('\n');
}
