/**
 * Registers this package's pages as routes of the site importing it.
 *
 * Astro only scans the project's own `src/pages`, and every shared page —
 * the dashboard, the token-gated record, the API, the error pages — lives
 * here instead. `injectRoute` is the supported way in; the walk below just
 * saves writing the same twenty lines out by hand and going stale the first
 * time a route is added.
 *
 * The mapping is Astro's own file-based one, minus the parts we do not use:
 * drop the extension, and an `index` segment disappears. So
 * `api/admin/tokens.ts` becomes `/api/admin/tokens`, `robots.txt.ts` becomes
 * `/robots.txt`, `r/[code].astro` stays dynamic, and `index.astro` is `/`.
 *
 * Nothing is passed for `prerender`: each page already declares its own, and
 * getting that wrong turns an API route into a file rendered at build time.
 *
 * The blog's routes are opt-in: they are skipped unless the profile sets `blog`.
 */

import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGES = fileURLToPath(new URL('./src/pages', import.meta.url));

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** Shared routes that exist only where the profile sets `blog`. */
export const BLOG_ROUTES = /^(\/api\/admin|\/dashboard)?\/(blog(-media)?|media|rss\.xml|sitemap-blog\.xml)(\/|$)/;

/**
 * What the adapter's ISR must NOT cache, tested against route patterns. It is
 * an allowlist written as a negative lookahead: everything but the public blog
 * pages is excluded, so a route added later is never publicly cached by default.
 */
export const ISR_EXCLUDE = /^\/(?!blog(\/|$)|rss\.xml$|sitemap-blog\.xml$)/;

export function toPattern(relativePath) {
  const route = relativePath
    .split(sep)
    .join('/')
    .replace(/\.(astro|ts|js)$/, '')
    .replace(/(^|\/)index$/, '$1');
  return `/${route}`.replace(/\/$/, '') || '/';
}

/**
 * @param {Array<{ pattern: string, entrypoint: string }>} extraRoutes
 *   Pages the profile adds on top of the shared ones — an extra page of its own,
 *   say. Declared in the profile's `profile.config.mjs` so the route only
 *   exists for the site that wants it. Prerendered unless it says otherwise.
 * @param {{ blog?: boolean }} [options]
 */
export function sharedRoutes(extraRoutes = [], { blog = false } = {}) {
  return {
    name: 'portfolio-core-routes',
    hooks: {
      'astro:config:setup': ({ injectRoute }) => {
        for (const file of walk(PAGES)) {
          const pattern = toPattern(relative(PAGES, file));
          if (blog || !BLOG_ROUTES.test(pattern)) injectRoute({ pattern, entrypoint: file });
        }
        for (const route of extraRoutes) injectRoute({ ...route, prerender: route.prerender ?? true });
      },
    },
  };
}

export default sharedRoutes;

/* Self-check: `node integration.mjs` */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { strictEqual } = await import('node:assert/strict');
  strictEqual(toPattern('index.astro'), '/');
  strictEqual(toPattern('404.astro'), '/404');
  strictEqual(toPattern('robots.txt.ts'), '/robots.txt');
  strictEqual(toPattern(join('r', '[code].astro')), '/r/[code]');
  strictEqual(toPattern(join('api', 'admin', 'tokens.ts')), '/api/admin/tokens');
  const patterns = [...walk(PAGES)].map((f) => toPattern(relative(PAGES, f)));
  strictEqual(new Set(patterns).size, patterns.length, 'two pages claim the same route');
  const injected = (options) => {
    const routes = [];
    const extra = [{ pattern: '/a' }, { pattern: '/b', prerender: false }];
    sharedRoutes(extra, options).hooks['astro:config:setup']({ injectRoute: (route) => routes.push(route) });
    return routes;
  };
  const off = injected();
  const on = injected({ blog: true });
  strictEqual(off.some((r) => BLOG_ROUTES.test(r.pattern)), false, 'a blog route without opting in');
  strictEqual(on.length, patterns.length + 2);
  strictEqual(off.find((r) => r.pattern === '/a').prerender, true);
  strictEqual(off.find((r) => r.pattern === '/b').prerender, false);
  for (const route of ['/dashboard/blog', '/dashboard/blog/edit']) {
    strictEqual(on.some((r) => r.pattern === route) && BLOG_ROUTES.test(route), true, route);
  }
  console.log(`ok — ${patterns.length} shared routes, ${on.length - off.length} of them blog only`);
}
