# @portfolio/core

The shared half of the site: authentication, the MongoDB store, access links,
email, backups, CV generation and scoring, the job-hunt tooling, the dashboard,
the API and the build configuration.

It is a source-only package: unbuilt `.astro` and `.ts`, compiled by the site's
Astro build.

## Three places, three owners

| Where | Holds | Reached as |
|---|---|---|
| `portfolio-core/` | Behaviour that is the same for anyone | `@lib`, `@core` |
| `site/src/profile/` | Pages, components, look and the shape of the data | `@profile` |
| `instance/` | One person's content, settings and pictures | `@instance` |

Replacing `instance/` gives a different person's site with no code change.

## What the site must provide

| File | What it is |
| --- | --- |
| `profile.config.mjs` | `fonts(dir)`, optional `routes`, `blog`, `analytics`. Plain ESM, read before Astro exists |
| `images.mjs` | `cards({ profile, content, host })`, `palette`, optional `postCard` |
| `data/schema.ts` | The one definition of the public content: `contentProblems`, `assertContent` |
| `data/types.ts`, `data/site.ts` | Types derived from the schema; the checked `instance/content.json` |
| `data/layout.ts`, `blocks/` | `instance/layout.json` and the blocks that draw it |
| `looks.mjs` | The looks; `profile.config.mjs` exports `look(settings)` and the build writes it to `styles/look.css` |
| `data/private-default.ts` | Private record types, access scopes, seed from `instance/record-seed.json` |
| `data/model.ts` | What Mongo enforces on the private record, and the storage key |
| `data/locales.ts`, `data/logo.ts` | Languages shipped; the mark |
| `theme.ts` | Content guards, CV scoring, prompts, dashboard counts, summary variants |
| `cv.ts`, `record-fields.ts`, `render-record.ts`, `mail-template.ts`, `palette.ts` | CV builder, dashboard form, record page, email, colours |
| `layouts/Base.astro`, `pages/Home.astro`, `components/{Icon,Logo,Header,Footer}.astro` | The frame the shared pages sit in |
| `fonts/`, `styles/global.css` | Self-hosted type and the CSS contract below |

## What `instance/` provides

`content.json`, `layout.json`, `settings.json`, `record-seed.json`,
`showcase.json`, `showcase-sources.json`, `public/` and optionally `blocks/`. See `instance/README.md`.

## The blog (optional)

| Where | What |
| --- | --- |
| `profile.config.mjs` | `blog = true` turns on the shared blog routes, ISR (one hour) and the blog sitemap |
| `profile.config.mjs` `routes` | The site's own `/blog` and `/blog/[slug]` pages, both `prerender: false`, reading `publicPosts()` / `publicPost(slug)` from `@lib/blog/store` |
| `images.mjs` | Optional `postCard`, returning a 1200 by 630 SVG string |
| `theme.ts` | Optional `prompts.blog`, house rules appended to what the blog writer is told |

It adds `/dashboard/blog`, `/dashboard/blog/edit`, `/api/admin/blog`,
`/api/admin/blog-media`, `/media/[file]`, `/rss.xml` and `/sitemap-blog.xml`.
Optional environment: `BLOG_REVALIDATE_TOKEN` (32 characters or more),
`GEMINI_IMAGE_MODEL`, or `IMAGE_BASE_URL` and `IMAGE_MODEL`.

## The CSS contract

The dashboard, access and error pages use one fixed set of names, and the site
decides what they mean.

**Colour is owned by `src/profile/palette.ts`.** The `@theme` block in
`global.css` mirrors it, because Tailwind compiles utilities from literal CSS;
`pnpm test:palette` fails if the two disagree.

Colour tokens: `--color-void`, `--color-hull`, `--color-hull-2`,
`--color-hull-3`, `--color-line`, `--color-line-bright`, `--color-ink`,
`--color-ink-dim`, `--color-ink-faint`, `--color-amber`, `--color-amber-dim`,
`--color-signal`, `--color-signal-dim`, `--color-caution`, `--color-data`.

Fonts: `--font-display`, `--font-body`, `--font-mono`.

Classes: `.panel`, `.field`, `.btn`, `.btn-primary`, `.placard`, `.readout`,
`.display-xl`, `.display-lg`, `.rivets`, `.lamp`, `.annunciator` (with `-ok`,
`-active`, `-idle`), `.gauge`, `.gauge-tick`, `.brackets`, `.caution-tape`,
`.grid-bg`, `.hatch-bg`, `.flight-path`, `.system-map`, `.reveal`,
`.reveal-left`, `.reveal-line`, `.is-visible`, `.no-print`.

Some names read oddly (`void` can be the lightest colour). Renaming them would
mean editing thousands of lines of shared markup for a cosmetic gain.

The stylesheet must open with:

```css
@source '../..';
@source '../../../node_modules/@portfolio/core/src';
```

Without the second line the dashboard loses its styling and nothing fails.

## Checking a change

From the site folder: `pnpm check`, `pnpm build`, `pnpm test`. The self-checks
run against `portfolio-core/fixtures/instance`, never your `instance/`, so your
own data cannot fail them. A change to the schema usually means updating that
fixture too.
