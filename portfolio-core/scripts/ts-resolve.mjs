/**
 * Module hooks so plain `node` can run the TypeScript under `src/`.
 *
 * Node strips types on its own but, unlike Vite, will not guess the extension,
 * and the source uses extensionless relative imports throughout.
 *
 * It also refuses to strip types from anything under `node_modules`, which is
 * where this package sits once a site installs it. The `load` hook below does
 * that step explicitly with `stripTypeScriptTypes`, Node's own stripper — the
 * same one, called by us rather than by the loader that declines to.
 *
 * It also points `astro:env/server` at a process.env-backed stand-in, since
 * Astro's virtual modules only exist inside its own build, and resolves the
 * `@profile` / `@lib` aliases that `config.mjs` gives Vite — the shared
 * backend under `src/lib` reaches its content types through them, so the
 * self-checks cannot load a single module without this.
 */

import { existsSync } from 'node:fs';
import { instanceDir } from '../instance.mjs';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ASTRO_ENV_SHIM = new URL('./astro-env-shim.mjs', import.meta.url).href;

// `@profile` is the site's, `@lib` is this package's. The site's is resolved
// from the working directory rather than from this file: pnpm links the
// package in as a symlink, so `import.meta.url` is somewhere under `.pnpm`
// and cannot be walked back up to the site. Every self-check is run through
// `pnpm run` from the site root, which makes cwd exactly that.
//
// The trailing slash is load-bearing — without it `new URL('data/site', base)`
// would resolve a sibling of the profile directory rather than a file in it.
const ALIASES = {
  // The owner's data. Self-checks set INSTANCE_DIR first, see `use-fixture.mjs`.
  '@instance': pathToFileURL(`${instanceDir()}/`),
  '@profile': pathToFileURL(`${resolvePath(process.cwd(), 'src/profile')}/`),
  '@lib': new URL('../src/lib/', import.meta.url),
  // The rest of this package. A profile's `data/model.ts` reaches the shared
  // field vocabulary through it, so anything that loads a model needs it.
  '@core': new URL('../src/', import.meta.url),
};

export function resolve(specifier, context, next) {
  if (specifier === 'astro:env/server') {
    return { url: ASTRO_ENV_SHIM, shortCircuit: true };
  }

  for (const [alias, base] of Object.entries(ALIASES)) {
    if (specifier === alias || specifier.startsWith(`${alias}/`)) {
      const rest = specifier.slice(alias.length + 1);
      return resolve(new URL(rest, base).href, { ...context, parentURL: base.href }, next);
    }
  }

  if (/^(\.|file:)/.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
    const candidate = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(fileURLToPath(candidate))) return next(candidate.href, context);
  }

  return next(specifier, context);
}

export async function load(url, context, next) {
  if (url.endsWith('.ts')) {
    const source = await readFile(fileURLToPath(url), 'utf8');
    // `strip` rather than `transform`: it blanks the types instead of emitting
    // new code, so line numbers in a stack trace still point at the source.
    // It is also what Node does by itself outside node_modules, which keeps
    // the self-checks running against the same JavaScript either way.
    return { format: 'module', source: stripTypeScriptTypes(source, { mode: 'strip' }), shortCircuit: true };
  }
  return next(url, context);
}
