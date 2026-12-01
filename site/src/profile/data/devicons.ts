import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * The one place a technology name becomes a logo. Stack, project chips, work
 * history, system diagrams and the featured slides all call `techLogo`, so a
 * name has the same mark wherever it appears.
 *
 * Logos come from the installed `devicon` package at build and are inlined, so
 * a page carries only the logos it names and nothing loads from a CDN. The file
 * is found from the label as written in the record: `ALIASES` first for names
 * devicon files under another word ("macOS" is `apple`), then the whole label,
 * then each word, so "Django REST" finds `django` and "Sass / SCSS" finds
 * `sass`. The first variant carrying a brand colour wins. Black and dark
 * grey take the text colour so Rust, Next.js and Apple survive the dark theme.
 * No match, no logo: the text is still there.
 *
 * A mark devicon does not carry can be added to `LOCAL`. Check its licence first.
 */
const ALIASES: [RegExp, string][] = [
  [/^windows/i, 'windows11'],
  [/^(macos|apple|ios)/i, 'apple'],
  [/^tailwind/i, 'tailwindcss'],
  [/^jetpack compose/i, 'jetpackcompose'],
  [/^postgres/i, 'postgresql'],
  [/^mongo/i, 'mongodb'],
  [/^google cloud/i, 'googlecloud'],
  [/^\.net/i, 'dotnetcore'],
  [/^next/i, 'nextjs'],
  [/^nest/i, 'nestjs'],
  [/^sveltekit/i, 'svelte'],
  [/^jpa$/i, 'hibernate'],
  [/^(opus|sonnet|haiku)/i, 'claude'],
];

/** `[name pattern, inline svg or img]` for marks you bring yourself. */
const LOCAL: [RegExp, string][] = [];

const deviconDir = join(dirname(createRequire(import.meta.url).resolve('devicon/package.json')), 'icons');
const slug = (text: string) =>
  text.toLowerCase().replace(/^\./, 'dot').replace(/\+/g, 'plus').replace(/#/g, 'sharp').replace(/[^a-z0-9]/g, '');
/** Devicon's folder names, by slug: `dot-net` answers to ".NET". */
const deviconDirs = new Map(readdirSync(deviconDir).map((dir) => [slug(dir), dir]));
const hex = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi;
const rgb = (colour: string) => {
  const h = colour.length === 4 ? colour.replace(/\w/g, '$&$&') : colour;
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
};
/** Saturated enough to be a brand colour rather than black, grey or white. */
const isBrand = (colour: string) => Math.max(...rgb(colour)) - Math.min(...rgb(colour)) >= 0x40;
const isDark = (colour: string) => Math.max(...rgb(colour)) < 0x80;
/** Counts every logo drawn, so two copies of one logo never share gradient ids. */
let drawn = 0;

export function techLogo(label: string): string | undefined {
  const name = label.trim();
  const local = LOCAL.find(([pattern]) => pattern.test(name))?.[1];
  if (local) return local;
  const alias = ALIASES.find(([pattern]) => pattern.test(name))?.[1];
  let files: string[] = [];
  for (const key of new Set([alias ?? name, ...name.split(/[\s/]+/)].map(slug))) {
    const dir = deviconDirs.get(key);
    files = dir ? ['plain', 'original', 'line'].map((v) => join(deviconDir, dir, `${dir}-${v}.svg`)).filter(existsSync) : [];
    if (files.length) break;
  }
  if (!files.length) return undefined;
  const svgs = files.map((file) => readFileSync(file, 'utf8'));
  const colours = (s: string) =>
    s.match(/(?:fill|stop-color)[=:]\s*"?#[0-9a-f]+/gi)?.map((m) => m.match(hex)?.[0] ?? '#000') ?? [];
  // Black and dark grey follow the text colour, the black an unfilled path defaults to included.
  let svg = (svgs.find((s) => colours(s).some(isBrand)) ?? svgs[0]).replace(hex, (c) =>
    isDark(c) && !isBrand(c) ? 'currentColor' : c,
  );
  if (!/<svg[^>]*\sfill=/.test(svg)) svg = svg.replace('<svg', '<svg fill="currentColor"');
  return svg
    .replace(/(\sid="|url\(#|href="#)/g, `$1dv${++drawn}-`)
    .replace('<svg', '<svg aria-hidden="true" focusable="false"');
}
