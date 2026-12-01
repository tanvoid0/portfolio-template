/**
 * Renders the toolbar icons from one SVG.
 *
 * Chrome will not take an SVG for `action.default_icon`, so four PNGs have to
 * exist on disk. Keeping the source as markup here means the shape is editable
 * and diffable, and the binaries are a build output rather than something
 * nobody can change without a graphics editor.
 *
 * Run from the extension folder, after any edit to `MARK`:
 *
 *   node make-icons.mjs
 *
 * `sharp` is borrowed from `portfolio-core`, which already depends on it for
 * the site's own image generation. Resolution starts from that package rather
 * than from here because pnpm does not hoist, so there is nothing to install
 * and no `node_modules` of its own for this folder.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../portfolio-core/package.json', import.meta.url));
const sharp = require('sharp');

const SIZES = [16, 32, 48, 128];

/**
 * The mark: a page with an arrow leaving it. Drawn on a 128 grid.
 *
 * Stroke-only on a transparent ground, in a mid grey that stays legible on both
 * a light and a dark toolbar — Chrome does not tell an extension which one it
 * is on, so a single icon has to work against either.
 */
const MARK = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <g fill="none" stroke="#8a8f98" stroke-width="9" stroke-linecap="round" stroke-linejoin="round">
    <path d="M28 20h44l24 24v28" />
    <path d="M72 20v24h24" />
    <path d="M28 20v88h30" />
    <path d="M84 62v40M68 86l16 16 16-16" />
  </g>
</svg>`.trim();

await mkdir('icons', { recursive: true });

for (const size of SIZES) {
  const png = await sharp(Buffer.from(MARK)).resize(size, size).png({ compressionLevel: 9 }).toBuffer();
  await writeFile(`icons/${size}.png`, png);
  console.log(`icons/${size}.png`);
}
