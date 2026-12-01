// @ts-check
import { execFileSync } from 'node:child_process';
import { relative, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defineConfig, envField, fontProviders, passthroughImageService } from 'astro/config';
import vercel from '@astrojs/vercel';
import sitemap from '@astrojs/sitemap';
import preact from '@astrojs/preact';
import tailwindcss from '@tailwindcss/vite';
import { instanceDir, instanceSettings, siteUrl } from './instance.mjs';
import { ISR_EXCLUDE, sharedRoutes } from './integration.mjs';

// Everything under `src/lib` and `src/pages` in this package is the same for
// anyone. What is somebody's own (content, components, palette, fonts) lives in
// the site's `src/profile/` and in `instance/`, reached through the `@profile`
// and `@instance` aliases.

const CORE_ROOT = fileURLToPath(new URL('.', import.meta.url));
const CORE_LIB = fileURLToPath(new URL('./src/lib', import.meta.url));
const CORE_SRC = fileURLToPath(new URL('./src', import.meta.url));

// The Preact renderer lives in @portfolio/core's dependencies, because the
// dashboard islands are shared code. Astro resolves a renderer's two
// entrypoints from each SITE's root, where pnpm's strict layout cannot see a
// dependency of a nested package. Resolving them here, from this file's own
// place in the tree, and aliasing the bare specifiers to the absolute paths is
// what lets every site build the islands without having to declare Preact
// itself. Everything else Preact needs resolves relative to these files.
const requireFromCore = createRequire(import.meta.url);
const PREACT_SERVER = requireFromCore.resolve('@astrojs/preact/server.js');
const PREACT_CLIENT = requireFromCore.resolve('@astrojs/preact/client.js');

/**
 * Bakes the public profile into a build, for the pages rendered on demand.
 * A child process, because reading the record takes the TypeScript loader.
 * Only server code names the constant, so no client bundle carries it.
 *
 * @see ./src/lib/content.ts `publishedProfile`
 */
const builtProfile = (/** @type {string} */ root) => ({
  name: 'portfolio-core-built-profile',
  hooks: {
    'astro:config:setup': (/** @type {any} */ { command, updateConfig }) => {
      if (command !== 'build') return;
      const script = fileURLToPath(new URL('./scripts/print-profile.mjs', import.meta.url));
      const json = execFileSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
      updateConfig({ vite: { define: { __BUILT_PROFILE__: json } } });
    },
  },
});

/**
 * The whole Astro configuration for a portfolio site.
 *
 * Returns a plain config object, so a site that needs something extra edits
 * it before exporting:
 *
 * ```js
 * const config = await definePortfolioConfig();
 * config.integrations.push(mdx());
 * export default config;
 * ```
 *
 * @param {{ root?: string, profileDir?: string }} [options]
 *   `root` is the site's project directory and `profileDir` its profile,
 *   relative to that root. Both defaults are what every site uses.
 */
export async function definePortfolioConfig({
  root = process.cwd(),
  profileDir = './src/profile',
} = {}) {
  const profilePath = resolve(root, profileDir);
  // The owner's own data: content, settings and pictures.
  const instancePath = instanceDir(root);

  // Plain ESM, no TypeScript: this is read before Astro exists.
  const profile = await import(pathToFileURL(resolve(profilePath, 'profile.config.mjs')).href);

  const site = siteUrl(root);

  // A profile with looks writes the chosen one beside its stylesheet.
  if (profile.look) writeFileSync(resolve(profilePath, 'styles/look.css'), profile.look(instanceSettings(root)));

  // Opt-in: `export const blog = true` in profile.config.mjs.
  const blog = Boolean(profile.blog);

  return defineConfig({
    site,
    // Nothing here is optimised by Astro. This keeps the public image endpoint from decoding anything.
    image: { service: passthroughImageService() },
    output: 'static',
    // Favicons, touch icons, social cards, the web manifest and project
    // pictures are all the owner's, so they live with the rest of their data.
    publicDir: relative(root, resolve(instancePath, 'public')),
    adapter: vercel({
      webAnalytics: { enabled: false },
      // The blog is rendered on demand and cached at the edge. `exclude` keeps
      // every other route on the uncached function; see ISR_EXCLUDE. The token
      // is read at build time, so changing it needs a redeploy.
      ...(blog && {
        isr: {
          expiration: 3600,
          bypassToken: process.env.BLOG_REVALIDATE_TOKEN || undefined,
          exclude: [ISR_EXCLUDE],
        },
      }),
    }),
    trailingSlash: 'never',
    build: {
      format: 'file',
      // Small stylesheets are inlined again now that `security.csp` hashes them.
      // The hash in the page's own policy is a tighter grant than `'self'` was:
      // it authorises exactly this stylesheet and nothing else inline.
      inlineStylesheets: 'auto',
    },

    // Astro hashes every script and style it emits and writes them into a
    // per-page `<meta http-equiv="content-security-policy">`.
    //
    // This does NOT replace the header policy in vercel.json. Both apply, and a
    // resource has to satisfy both, so the header stays the floor — it is the
    // only policy covering API responses, redirects and anything Vercel serves
    // without rendering. `frame-ancestors` and `base-uri` in particular are
    // ignored inside a meta policy and can only live in the header.
    //
    // `style-src-attr` has to be spelled out. Astro's generated hashes only ever
    // land on `style-src`, and a `style-src` carrying hashes makes the browser
    // ignore `'unsafe-inline'` — which would block every `style=` attribute in
    // the components (Hero, Record and the rest lean on them heavily).
    // Naming the directive keeps attributes governed by their own rule, exactly
    // as the header policy already does, while `<style>` elements stay pinned to
    // their hashes.
    security: {
      csp: {
        styleDirective: {
          resources: [{ resource: "'unsafe-inline'", kind: 'attribute' }],
        },
      },
    },

    // Self-hosted, latin-subset-only, straight from the files committed under
    // the profile's `fonts/`. The `local` provider is deliberate: a build that
    // can fail because a font CDN is unreachable is worse than one that reads
    // five files off disk. Refresh them from @fontsource-variable/inter,
    // @fontsource/barlow-condensed and @fontsource/ibm-plex-mono when the fonts
    // need updating.
    //
    // Astro fingerprints each file, emits the `@font-face` rules, and generates
    // metric-matched fallbacks from the real font metrics.
    //
    // The profile declares which files to load; `local` is the only provider we
    // allow, so it is filled in here rather than in a config file that must stay
    // free of Astro imports.
    fonts: profile
      .fonts(profileDir)
      .map((/** @type {object} */ font) => ({ ...font, provider: fontProviders.local() })),

    // One declaration for every environment variable the app reads. Astro
    // generates typed accessors from this, so a typo in a variable name is a
    // compile error rather than a silently-undefined value at 2am.
    //
    // Everything is `optional`. The app is built to degrade rather than refuse to
    // start: no database falls back to the dev file store, no admin hash means the
    // dashboard reports "not configured", no Gemini key means untailored
    // documents. A required field here would turn each of those into a build
    // failure. The loud checks stay where they belong — at the point of use.
    //
    // `access: 'secret'` is the load-bearing part: those values are read on the
    // server at runtime and Astro refuses to inline them into a client bundle.
    //
    // Keep in sync with `scripts/astro-env-shim.mjs`, which stands in for this
    // when the self-checks run outside Astro.
    env: {
      schema: {
        // Admin dashboard authentication.
        ADMIN_PASSWORD_HASH: envField.string({ context: 'server', access: 'secret', optional: true }),
        SESSION_SECRET: envField.string({ context: 'server', access: 'secret', optional: true }),

        // Storage. DATABASE_URI (MongoDB) holds everything: the content and
        // private records as Mongoose documents, and the key/value keys beside
        // them. Without it the app falls back to the dev file store, which
        // `getStore()` refuses on Vercel.
        DATABASE_URI: envField.string({ context: 'server', access: 'secret', optional: true }),
        /** Accepted as an alias for DATABASE_URI. */
        MONGODB_URI: envField.string({ context: 'server', access: 'secret', optional: true }),
        // Optional. Defaults to the profile's kind — the URI's own path is
        // never used as the database name.
        MONGODB_DB: envField.string({ context: 'server', access: 'secret', optional: true }),

        // CV and cover-letter tailoring, and the context-aware half of the
        // dashboard's translation panel.
        GEMINI_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
        GEMINI_MODEL: envField.string({ context: 'server', access: 'secret', optional: true }),

        // The local alternative to Gemini: any OpenAI-compatible
        // /v1/chat/completions, such as a local gateway in front of Ollama. Setting LLM_BASE_URL and LLM_MODEL takes precedence
        // over the Gemini pair above for every model call the app makes, so
        // development spends no cloud quota. Production leaves both unset and
        // is unchanged.
        LLM_BASE_URL: envField.string({ context: 'server', access: 'secret', optional: true }),
        LLM_MODEL: envField.string({ context: 'server', access: 'secret', optional: true }),
        // Optional: a local proxy with no master key set needs no bearer.
        LLM_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
        // Optional: some local gateways read this to pin which backend
        // serves the request, e.g. "ollama". Other servers ignore it.
        LLM_PROVIDER: envField.string({ context: 'server', access: 'secret', optional: true }),

        // The four-key screening tag, e.g. "my-screener". Its own variable
        // rather than LLM_MODEL, because that tag bakes a SYSTEM turn into its
        // Modelfile: point LLM_MODEL at it and every CV, cover letter, chat turn
        // and SEO call comes back as {"a":_,"l":_,"o":_,"s":_}.
        //
        // Set alongside LLM_BASE_URL, it puts the local model in SHADOW mode on
        // the fit assessment: same advert, both answers stored, and the
        // frontier's is still the one returned. The promotion gate is what
        // promotes it past that, and nothing here can. Unset, as production
        // leaves it, nothing runs.
        SCREEN_MODEL: envField.string({ context: 'server', access: 'secret', optional: true }),
        // Where that tag is served, when it is not where LLM_BASE_URL points.
        // Defaults to LLM_BASE_URL, and the reason it can differ is the whole
        // point of the shadow: the bar is agreement with the FRONTIER, and the
        // app is on the frontier exactly when LLM_BASE_URL is unset. Set this at
        // the local server and leave LLM_BASE_URL unset to compare Gemini's
        // assessment against the local screener, which is the pair the promotion gate compares.
        SCREEN_BASE_URL: envField.string({ context: 'server', access: 'secret', optional: true }),

        // Google Cloud Translation, the machine-translation alternative in the
        // translation panel. Optional: with only GEMINI_API_KEY set the panel
        // still works, and with neither it reports coverage and nothing else.
        GOOGLE_TRANSLATE_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),

        // Mail. Read through `getSecret()` rather than the generated bindings
        // because `mailConfigured()` is expected to change answer within a single
        // process — the mail self-check sets and clears these mid-run.
        GMAIL_USER: envField.string({ context: 'server', access: 'secret', optional: true }),
        GMAIL_APP_PASSWORD: envField.string({ context: 'server', access: 'secret', optional: true }),
        OWNER_EMAIL: envField.string({ context: 'server', access: 'secret', optional: true }),

        // Read by `src/lib/github.ts`, for two different jobs with two
        // different appetites for authority:
        //
        //  - Build time: repository badges on the projects section. Optional in
        //    every sense — without it the calls are unauthenticated (60 an hour,
        //    shared with every other build on the same address) and a rate limit
        //    just means the badges are absent. A fine-grained token with NO
        //    scopes is enough, because it only reads public metadata.
        //  - Dashboard: the GitHub import panel, which lists your repositories
        //    and reads their READMEs. To see PRIVATE repositories the token
        //    needs read access to Contents and Metadata.
        //
        // Grant the second only if you want the panel to see private work, and
        // grant it as a FINE-GRAINED, READ-ONLY token scoped to the
        // repositories you intend to list. A classic `repo` token also carries
        // write on every private repository you own, which is far more than
        // reading a description needs.
        GITHUB_TOKEN: envField.string({ context: 'server', access: 'secret', optional: true }),

        // Publishing.
        VERCEL_DEPLOY_HOOK_URL: envField.string({ context: 'server', access: 'secret', optional: true }),
        // Where the scheduler listens. See `src/lib/hooks.ts`.
        N8N_WEBHOOK_URL: envField.string({ context: 'server', access: 'secret', optional: true }),

        // Bearer token Vercel Cron presents when it calls /api/cron/backup.
        // Unset means that route refuses every request, which is the right
        // default for something that exports the entire store.
        CRON_SECRET: envField.string({ context: 'server', access: 'secret', optional: true }),

        // Bearer token the browser extension presents when it POSTs a capture
        // to /api/admin/ingest. That route cannot use the session cookie — the
        // extension is not on this origin — so this key is the whole guard, and
        // the route refuses anything shorter than 32 characters. Generate one
        // with `node scripts/gen-secret.mjs`. Unset means captures are refused,
        // which is the right default for a write endpoint with no cookie in
        // front of it.
        INGEST_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),

        // Bearer token the extension presents to poll /api/admin/commands and
        // report results. Separate from INGEST_API_KEY on purpose and NOT
        // interchangeable with it: the ingest key can only append a capture,
        // while this one makes a browser holding your logged-in sessions fetch
        // a page and hand back what it saw. Sharing one value would mean the
        // cheap credential silently carried the expensive capability.
        //
        // Filling the queue needs the dashboard password; this key only takes
        // work off it. Unset means the route refuses everything.
        COMMAND_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),

        // The blog, read only where the profile sets `blog`.
        // Lets a publish refresh the cached blog pages at once. 32 characters
        // or more; unset means they catch up within the hour.
        BLOG_REVALIDATE_TOKEN: envField.string({ context: 'server', access: 'secret', optional: true }),
        // Cover image generation: a Gemini image model, or a local
        // OpenAI-compatible image server and its model.
        GEMINI_IMAGE_MODEL: envField.string({ context: 'server', access: 'secret', optional: true }),
        IMAGE_BASE_URL: envField.string({ context: 'server', access: 'secret', optional: true }),
        IMAGE_MODEL: envField.string({ context: 'server', access: 'secret', optional: true }),

        // Not a secret — it is in every canonical tag on the site.
        PUBLIC_SITE_URL: envField.string({ context: 'server', access: 'public', optional: true }),
      },
    },

    integrations: [
      // The shared pages, plus whatever routes this profile adds on top.
      sharedRoutes(profile.routes ?? [], { blog }),
      ...(blog ? [builtProfile(root)] : []),
      // Preact powers exactly three dashboard screens — the document screen, the
      // jobs inbox and the applications board — where the vanilla DOM code had
      // outgrown itself. Everything else on every site stays plain Astro; this
      // integration only registers a renderer, so a site with no island pays
      // nothing for it and goes on building unchanged.
      preact(),
      sitemap({
        // Private surfaces must never enter the index.
        filter: (page) => !/\/(access|dashboard|r)\b/.test(page),
        changefreq: 'monthly',
        priority: 0.8,
        // Posts are not known at build time, so they have a sitemap of their own.
        ...(blog && { customSitemaps: [new URL('sitemap-blog.xml', site).href] }),
      }),
    ],

    vite: {
      plugins: [tailwindcss()],
      // So shared dashboard code can tell whether this site has a blog.
      define: { __BLOG__: JSON.stringify(blog) },
      resolve: {
        // Mirrored in each site's tsconfig.json so the editor and `astro check`
        // agree. The shared code reaches its content types through `@profile`
        // and never knows whose site it is on.
        alias: {
          '@profile': profilePath,
          '@instance': instancePath,
          '@lib': CORE_LIB,
          // Shared *components* and client scripts, as opposed to shared
          // server code. A profile reaches for these when the behaviour has to
          // be identical on every site — the language switch, for one.
          '@core': CORE_SRC,
          // Point the Preact renderer entrypoints at the copy in core's own
          // dependency tree. See PREACT_SERVER above.
          '@astrojs/preact/server.js': PREACT_SERVER,
          '@astrojs/preact/client.js': PREACT_CLIENT,
        },
      },
      // This package ships unbuilt `.astro` and `.ts`. Vite externalises
      // dependencies for SSR by default, which would hand those files to Node
      // as-is; `noExternal` keeps them in the pipeline that can compile them.
      ssr: { noExternal: ['@portfolio/core'] },
      server: {
        // `astro dev` refuses to serve files outside the project root. The core
        // package is outside it whenever it is linked rather than installed.
        // The deny list replaces Vite's own, so those come first. The rest sit under
        // the site root and would otherwise be served: the local record, the
        // documents and the session file the scripts write, and private files.
        fs: {
          allow: [root, CORE_ROOT, instancePath],
          deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.data/**', '**/JOB/**', '**/instance/private/**'],
        },
      },
      build: {
        // Astro inlines any script bundle smaller than this, and an inline
        // <script> is blocked outright by `script-src 'self'`. 0 keeps every
        // bundle an external file.
        assetsInlineLimit: 0,
      },
    },
  });
}

export default definePortfolioConfig;
