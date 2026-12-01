# Project showcase manifests

A portfolio should not be the place that knows what a project looks like. The
project knows: its logo is already in `assets/`, its screenshots are
already in `docs/`, and both change when the product changes, not when somebody
remembers to update a CV site. Every image that got hand-placed here went stale
the next time the UI moved.

`.portfolio/showcase.json` is the seam. It lives at the root of a **project**
repository — each project of yours — never in this
one, and it names the pictures that repository is willing to have shown. This
repository only pulls.

- Manifest, in each project repo: `.portfolio/showcase.json`
- Puller: `portfolio-core/scripts/sync-showcase.mjs` (`pnpm sync:showcase`)
- Written here: `instance/public/projects/<slug>/` and
  `instance/showcase.json`

None of this happens at build time. The site does no network I/O for pictures:
the sync runs when a person decides it should, and what it produces is committed
like any other asset.

## The manifest

```jsonc
{
  // Repo-relative, no leading slash. Optional — omit it and the project has no
  // icon rather than a placeholder one.
  "logo": "assets/logo.png",

  // Optional. Order is respected exactly as written; only the first six are
  // taken. Omit the key entirely if there is nothing worth showing.
  "screenshots": [
    {
      // Required, repo-relative. Everything else can be left out.
      "src": "docs/screenshots/01-week.png",

      // Optional. Missing → derived from the file name: a leading "01-" is
      // stripped, dashes and underscores become spaces, the first letter is
      // capitalised. "01-week.png" → "Week".
      "caption": "The week",

      // Optional. Missing → "<Project name>: <caption lowercased>".
      "alt": "Five days of shifts with two empty ones highlighted"
    }
  ]
}
```

Plus one optional block, `product`, described in the next section. Any other
key is ignored: the puller reads `logo`, `screenshots` and `product` and nothing
else. The example above is annotated for reading; the
real file is plain JSON and takes no comments. A copy-pasteable starting point
is in [`showcase.example.json`](showcase.example.json).

Two rules the puller does not enforce and will not survive:

- **Keep `caption` and `alt` plain strings here.** They become `L10n` fields in
  the record, where either may later hold a locale map — but the puller derives
  the missing one from the other by lowercasing it, and an object has no
  `toLowerCase`. Translate in the record, not in the manifest.
- **Screenshots must be raster** — PNG, JPEG or WebP. An SVG in `screenshots` is
  skipped with a warning rather than written, because the output name is always
  `.webp` and nobody wants a browser trying to decode SVG bytes out of one. SVG
  is fine for `logo`, which is handled properly.

Basenames must also be unique across the list: `docs/a/main.png` and
`docs/b/main.png` both write `main.webp`, and the second silently wins.

## The product block: what it does, in the repository's words

The record describes a project as a case study: the problem, the approach, the
outcome, written for an engineer reading a portfolio. Nothing in it says what
the product does for the person about to install it. That belongs with the
product, next to the code that changes it, so it is a block in this same file:

```json
{
  "product": {
    "tagline": "A volunteer rota that shows the gaps a week early.",
    "summary": "Rota Board keeps one shared week of shifts and colours the ones nobody has taken.",
    "features": [
      { "title": "One shared week", "detail": "Everybody sees the same board." },
      { "title": "Gaps in colour", "detail": "An empty shift stands out until somebody takes it." }
    ],
    "platforms": ["Any web browser"]
  }
}
```

| Field | Shown | Limit |
| --- | --- | --- |
| `tagline` | Every surface that shows a one-liner: cards, the slideshow, the case header, `/downloads`, page titles, the CV | 160 chars |
| `summary` | The case page's "What it does", and its meta description | 600 chars |
| `features` | Three titles on the homepage slide; all of them, with `detail`, on the case page | 8 items; title 70, detail 240 |
| `platforms` | Chips on the slide (in place of the stack) and on the case page | 6 items, 40 chars |

Every field is optional and plain English. Write it for someone deciding whether
to install the thing, not for a reviewer: what it does, on what, and what they
get. No dash as punctuation, the same rule as the rest of the site.

`data/showcase.ts` checks the block on every build (`cleanProduct`): a field
of the wrong type is dropped, an untitled feature is dropped, every string is
clamped to the limit above. A bad file renders less, never a broken page.

A manifest with **only** a `product` block, no `logo` and no `screenshots` key,
still gets its pictures from the conventional layout below. Naming either
picture key is what switches the scan off.

### Private repositories

The puller reads `.portfolio/showcase.json` and nothing else from a repository,
with the `GITHUB_TOKEN` in the site's `.env`. It never reads a README. That is
the privacy line: a private repository's code and documentation stay private,
and the one file it publishes is the one its owner wrote to be published. The
token needs read access to Contents on those repositories.

A private repository the site should not link to has no `repoUrl` in the
record, which on its own makes the sync skip the project. Name it in
`instance/showcase-sources.json` instead:

```json
{ "shelf-finder": "https://github.com/your-name/shelf-finder" }
```

The record's `repoUrl` wins when both are set.

### When it cannot be read

Four layers, each the fallback for the one above:

1. The repository's block, as of the last `pnpm sync:showcase`.
2. If that run could not read the file (timeout, rate limit, no token for a
   private repository), the entry already committed is left untouched. A failed
   read never erases text, it only fails to refresh it.
3. A project with no block at all renders the record's tagline, metrics and
   stack, exactly as before the block existed.
4. The build never asks GitHub for any of it, so GitHub being down cannot fail
   or blank a deploy.

## What the sync does to an image

Read off `sync-showcase.mjs`, not off intent:

| | Logo | Screenshots |
| --- | --- | --- |
| Converted to | WebP, quality 80 | WebP, quality 80 |
| Resized to | 256px wide | 1600px wide |
| Enlarged when smaller | Never (`withoutEnlargement`) | Never |
| SVG source | Copied through untouched, saved as `icon.svg` | Don't — see above |
| Output name | `icon.webp`, or `icon.svg` | source basename + `.webp` |
| How many | One | The first six, in order |

1600px is a full-width figure on a 1200px measure at 2×, and no wider. 256px is
a logo that still looks right in a 36px box on a retina screen. Rasterising an
SVG to sit in that box is the one conversion that makes the picture worse, so it
is the one conversion that does not happen.

**Files are deleted.** After writing, anything left in
`instance/public/projects/<slug>/` that this run did not write is removed — a
screenshot dropped upstream should leave the site rather than linger as a file
nothing links to and nobody remembers is there. Two exceptions: a project the
sync found nothing for is skipped whole and its directory left alone, and a
file the record names directly — `project.icon` or `project.screenshots` in the
record, the "record wins" case below — is never removed by this loop, however
the upstream repository reorganises its own screenshots.

## Without a manifest: the conventional layout

Many repositories already keep their pictures somewhere sensible, so a
project that has never heard of the manifest still gets a showcase. When
`.portfolio/showcase.json` is absent, the repository tree is scanned instead.

Screenshots — every image under one of these, sorted by path, which is why the
`01-`, `02-` prefix convention is worth keeping:

```
docs/screenshots/**    docs/images/**    docs/media/**    screenshots/**
```

Logo — the first of these that exists, in this order:

```
docs/brand/app-icon.svg   or   docs/brand/icon.svg
.portfolio/logo.{png,svg,webp}
src-tauri/icons/128x128@2x.png
src-tauri/icons/icon.png
assets/logo.{png,svg,webp}   or   docs/logo.{png,svg,webp}
```

Recognised extensions throughout are `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`.

The two tiers do not mix. **A manifest turns the scan off completely** — if the
file exists, what it lists is the whole answer, and a manifest with a typo in
`logo` and no `screenshots` key produces `nothing found` rather than a fallback.
That is deliberate: a repository that has taken the trouble to say what to show
is also saying what not to.

## Running it

From the site package directory — the paths are relative and `.env` is read from
there:

```bash
cd site
pnpm sync:showcase                    # every project in the record
pnpm sync:showcase rota-board   # one, or several
```

A project is reachable only if it is in the record with a `repoUrl` containing a
`github.com/<owner>/<repo>` path; anything else is skipped without a word. The
default branch is resolved through the API, so `master` repositories work
without special-casing. `GITHUB_TOKEN` in the package's `.env` lifts the rate
limit and is required at all for a private repository.

**A slug argument narrows the work, not the output file.** `showcase.json` is
seeded from whatever is already committed, so `pnpm sync:showcase shelf-finder`
rewrites only shelf-finder's entry and leaves every other project's alone. A
bare run (no slugs) additionally prunes any entry for a slug no longer in the
record — that pruning is the one thing a filtered run cannot do, since it has
no way to know what the rest of the record still contains.

Commit **both** of the things it writes: the images under
`instance/public/projects/` and `instance/showcase.json`. An asset
the site serves should be a file in this repository — fingerprinted, cached
forever, reviewable in a diff — and a build that downloads a megabyte of PNG per
project is a build that fails when GitHub is slow.

### Failure modes worth recognising

| Symptom | Cause |
| --- | --- |
| `<slug>: nothing found` | No manifest and nothing at the conventional paths — or a manifest with no `logo` and no non-empty `screenshots`. Nothing written, nothing deleted |
| The slug never appears in the log at all | Not in the record, or `repoUrl` is not a github.com URL |
| `Error: 404 for https://raw.githubusercontent.com/…` | A manifest path that is not on the default branch. Repo-relative, no leading `/`, and pushed |
| Every path 404s on a `master` repository | The branch lookup failed — usually rate limiting — and fell back to `main`. Set `GITHUB_TOKEN` |
| A project's entry did not update | Tree fetch failed (rate limit, GitHub outage) — the sync leaves the existing entry alone rather than guessing it means "delete" |

## Precedence: the record wins (for pictures)

`showcase.json` is a report of what was pulled, not what the site renders. What
renders is the project's own `icon` and `screenshots` in the record — the
document behind `/api/admin/content`, bundled as `instance/content.json` and edited in
the dashboard. The sync never writes there.

For **product text the order is reversed: the repository wins**, and the
record's tagline is the fallback. A picture in the record is a person overriding
a directory scan. A description in the repository is the product stating what
it is, and the point of keeping it there is that it is the one copy. So a
tagline edited in the dashboard does not show for a project whose repository
states one: change it in the repository and re-run the sync.

For pictures, the order is **record beats manifest beats convention**. An image chosen by
hand in the dashboard — a better hero shot, a crop that actually shows the
feature — is a deliberate decision, and a sync run is not allowed to undo it.
The price of that is one copy step, below.

## Adding a new project to the downloads page

End to end, assuming the project is not on the site yet.

1. **In the project repository.** Add `.portfolio/showcase.json`, or just put
   the screenshots in `docs/screenshots/` and let convention do it. Push to the
   default branch — the puller reads raw files from there, not from your working
   copy.

2. **In the record.** The project needs an entry in `projects` with a `slug` and
   a `repoUrl`. `/downloads` additionally lists a project once it has a
   published GitHub release with a file attached, and offers the newest such
   release: a later tag whose build attached nothing is skipped rather than
   shown empty. The same read supplies the "Releases shipped" metric on every
   card and case page, so release counts and versions are never typed into the
   record. All of it is read at build time and needs nothing here.

3. **Pull the images.**

   ```bash
   cd site
   pnpm sync:showcase <slug>
   ```

   The log names every file it wrote, with its size, and every file it removed.

4. **Copy the result into the record.** Open `instance/showcase.json`,
   take the `icon` and `screenshots` for that slug, and enter them onto the
   project's entry through the dashboard's content editor (or the admin API) —
   never by editing `instance/content.json` directly, which is a restore point, not the
   source of truth, and gets overwritten by the next merge from the database.
   The paths are already public-relative (`/projects/<slug>/…`), so nothing
   needs rewriting. Fix an `alt` that reads like a file name while it is in
   front of you.

5. **Look at it.** `pnpm build`, then `/downloads` and `/projects/<slug>`. The
   card takes the logo, the case study takes the gallery, and a screenshot the
   build cannot find is a 404 in the console rather than a failed build — so
   look, do not assume the exit code meant it worked.

6. **Commit** `instance/public/projects/<slug>/`,
   `instance/showcase.json` and the record change together. They are one
   change, and splitting them leaves a commit where the site points at files that
   are not there yet.

After that, keeping it current is step 3 with no arguments, and step 4 only for
the projects whose pictures actually moved.
