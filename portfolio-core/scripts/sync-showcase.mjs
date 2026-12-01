#!/usr/bin/env node
/**
 * Pulls each project's logo, screenshots and product description out of its
 * own repository.
 *
 *   pnpm sync:showcase          # every project in the record
 *   pnpm sync:showcase shelf-finder rota-board
 *
 * ## Why a script and not a build step
 *
 * The images could be read at build time, like the release list is. They are
 * not, for two reasons. A build that downloads a megabyte of PNG per project is
 * a build that fails when GitHub is slow, and every deploy would re-download
 * files that have not changed since March. And an image is not a fact about a
 * release — it is an asset, and an asset the site serves should be a file in
 * this repository, fingerprinted, cached forever and reviewable in a diff.
 *
 * So: this runs when somebody decides it should, writes `public/projects/…` and
 * `data/showcase.json`, and both are committed. The site itself does no network
 * I/O for pictures at all.
 *
 * ## Where the pictures come from
 *
 * Two tiers, in order. The first is a manifest the project repository owns —
 * see `docs/project-showcase.md` for the file and its fields. The second is the
 * conventional layout many repositories already follow, so a project
 * that has never heard of the manifest still gets a logo and its screenshots.
 *
 * The record always wins over both: an `icon` or `screenshots` written into the
 * project's own entry is a deliberate choice and is never overwritten here.
 */

import { register } from 'node:module';
import { existsSync, readFileSync, mkdirSync, writeFileSync, readdirSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { instanceDir } from '../instance.mjs';
import { repoPath } from './lib/repo-path.mjs';
import sharp from 'sharp';

register('./ts-resolve.mjs', import.meta.url);

/* The profile's own `.env`, so a token in it lifts the rate limit and a
   DATABASE_URI in it means this reads the same projects the site renders. */
if (existsSync('.env')) process.loadEnvFile('.env');

const { getSiteContent } = await import('../src/lib/content.ts');
const { parseRepoUrl } = await import('../src/lib/github.ts');

const PUBLIC_DIR = join(instanceDir(), 'public', 'projects');
const MANIFEST_OUT = join(instanceDir(), 'showcase.json');
const MANIFEST_PATH = '.portfolio/showcase.json';

/** Wide enough for a full-width figure on a 1200px measure at 2×, and no wider. */
const SHOT_WIDTH = 1600;
const LOGO_WIDTH = 256;

const only = new Set(process.argv.slice(2).filter((arg) => !arg.startsWith('-')));

/* A project whose record carries no `repoUrl`, because the repository is private
   and the site must not link to it, names its source here instead:
   `instance/showcase-sources.json`, `{ "<slug>": "<repository url>" }`. Not in
   settings.json, which reaches the browser. */
const sourcesFile = join(instanceDir(), 'showcase-sources.json');
const sources = existsSync(sourcesFile) ? JSON.parse(readFileSync(sourcesFile, 'utf8')) : {};

const token = process.env.GITHUB_TOKEN;
const gh = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'portfolio-core',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
};

async function json(url) {
  try {
    const response = await fetch(url, { headers: gh, signal: AbortSignal.timeout(15_000) });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** The repository's default branch, so a raw URL never guesses `main`. */
async function defaultBranch(owner, repo) {
  const data = await json(`https://api.github.com/repos/${owner}/${repo}`);
  return typeof data?.default_branch === 'string' ? data.default_branch : 'main';
}

const rawUrl = (owner, repo, ref, path) => {
  const safe = repoPath(path);
  if (!safe) throw new Error(`${path} is not a file inside ${owner}/${repo}`);
  return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${safe}`;
};

/**
 * Tier one: the manifest. `undefined` when the repository has none, `null` when
 * it could not be read. The two used to be the same `null`, which was harmless
 * while the manifest only named pictures: a timeout fell through to the scan.
 * Now it also carries the product's own words, and a timeout read as "no
 * manifest" would wipe them from the committed entry.
 */
async function readManifest(owner, repo, ref) {
  try {
    const response = await fetch(rawUrl(owner, repo, ref, MANIFEST_PATH), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return undefined;
    if (!response.ok) return null;
    const data = JSON.parse(await response.text());
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

const IMAGE = /\.(png|jpe?g|webp|svg)$/i;

/** Where repositories commonly keep their pictures. */
const SHOT_DIRS = [/^docs\/screenshots\//i, /^docs\/images\//i, /^docs\/media\//i, /^screenshots\//i];
const LOGO_PATHS = [
  /^docs\/brand\/(app-)?icon\.svg$/i,
  /^\.portfolio\/logo\.(png|svg|webp)$/i,
  /^src-tauri\/icons\/128x128@2x\.png$/i,
  /^src-tauri\/icons\/icon\.png$/i,
  /^(assets|docs)\/logo\.(png|svg|webp)$/i,
];

/** Tier two: the conventional layout, read off the repository tree. */
async function scanTree(owner, repo, ref) {
  const tree = await json(`https://api.github.com/repos/${owner}/${repo}/git/trees/${ref}?recursive=1`);
  if (!tree) return null;
  const paths = (tree.tree ?? []).map((node) => node.path).filter((path) => IMAGE.test(path));

  const logo = LOGO_PATHS.map((pattern) => paths.find((path) => pattern.test(path))).find(Boolean) ?? '';
  const screenshots = paths.filter((path) => SHOT_DIRS.some((dir) => dir.test(path))).sort();

  return { logo, screenshots: screenshots.map((path) => ({ src: path })) };
}

/**
 * Where an app keeps its face inside its own directory. The first three are for
 * an app that says so deliberately; the last is the launcher icon every Flutter
 * and Android app already ships, which is the picture a person knows it by.
 */
const APP_LOGOS = [
  /^\.portfolio\/logo\.(png|svg|webp)$/i,
  /^docs\/brand\/(app-)?icon\.svg$/i,
  /^assets\/logo\.(png|svg|webp)$/i,
  /^(android\/)?app\/src\/main\/res\/mipmap-xxxhdpi\/ic_launcher\.png$/i,
];

/**
 * A grouped project (`project.apps`) is several apps in one repository. Each
 * app is an entry of its own, keyed by the app's slug: its logo is read out of
 * `app.dir`, and its demo screenshots out of the repository's per-app showcase
 * manifest, `docs/showcase/showcase.json`, when it has one.
 *
 * The manifest is `{ width, apps: [{ app, name, shots: [{ file, caption, alt }] }] }`,
 * each `app` the record's `assetPrefix` (`example_app`) and each `shot.file` a
 * path under `docs/showcase/`. There is no blanket per-project scan for a group:
 * an app the manifest does not name keeps its logo and no demo, exactly as
 * before the manifest existed, so a capture added upstream appears on the next
 * sync and nothing is invented for one that has none. The record still wins: an
 * `app.screenshot` is applied over whatever is written here, by `assetsFor`.
 */
const APP_SHOWCASE_PATH = 'docs/showcase/showcase.json';

/** The per-app showcase manifest, or `null` when the repo has none or it could
    not be read; either way the apps fall back to logo-only. */
async function readAppShowcase(owner, repo, ref) {
  try {
    const response = await fetch(rawUrl(owner, repo, ref, APP_SHOWCASE_PATH), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const data = JSON.parse(await response.text());
    return data && typeof data === 'object' && Array.isArray(data.apps) ? data : null;
  } catch {
    return null;
  }
}

async function syncAppLogos(project, ref, branch) {
  const tree = await json(`https://api.github.com/repos/${ref.owner}/${ref.repo}/git/trees/${branch}?recursive=1`);
  if (!tree) {
    console.log(`${project.slug}: could not read the repository, leaving its apps alone`);
    return;
  }
  if (tree.truncated) console.log(`${project.slug}: the repository tree was truncated, some logos may be missed`);
  const paths = (tree.tree ?? []).map((node) => node.path).filter((path) => IMAGE.test(path));

  /* Shots keyed by the manifest's `app` field, which is the record's
     `assetPrefix`. A missing or unreadable manifest leaves the map empty and
     every app falls back to logo-only. */
  const showcase = await readAppShowcase(ref.owner, ref.repo, branch);
  const shotWidth = showcase && Number.isFinite(showcase.width) && showcase.width > 0 ? showcase.width : SHOT_WIDTH;
  const shotsByApp = new Map(
    (showcase?.apps ?? [])
      .filter((entry) => entry && typeof entry.app === 'string' && Array.isArray(entry.shots))
      .map((entry) => [entry.app, entry.shots]),
  );

  for (const app of project.apps) {
    if (!app.dir) continue;
    const prefix = `${app.dir.replace(/^\/+|\/+$/g, '')}/`;
    const inApp = paths.filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length));
    const logo = APP_LOGOS.map((pattern) => inApp.find((path) => pattern.test(path))).find(Boolean);
    const shots = (shotsByApp.get(app.assetPrefix) ?? shotsByApp.get(app.slug.replace(/-/g, '_')) ?? []).slice(0, 6);

    if (!logo && shots.length === 0) {
      console.log(`${app.slug}: no logo under ${app.dir}`);
      continue;
    }

    const dir = join(PUBLIC_DIR, app.slug);
    mkdirSync(dir, { recursive: true });
    const entry = { source: shots.length ? 'manifest' : 'convention', screenshots: [] };

    if (logo) {
      const name = logo.toLowerCase().endsWith('.svg') ? 'icon.svg' : 'icon.webp';
      const size = await writeImage(await download(rawUrl(ref.owner, ref.repo, branch, prefix + logo)), logo, join(dir, name), LOGO_WIDTH);
      entry.icon = `/projects/${app.slug}/${name}`;
      console.log(`${app.slug}: logo ${prefix}${logo} → ${name} (${(size / 1024).toFixed(0)}KB)`);
    } else {
      console.log(`${app.slug}: no logo under ${app.dir}, demo only`);
    }

    for (const shot of shots) {
      if (!repoPath(shot.file) || !IMAGE.test(shot.file) || shot.file.toLowerCase().endsWith('.svg')) {
        console.log(`  ${app.slug}: skipped ${shot.file ?? '(no file)'} — not a raster image`);
        continue;
      }
      const name = `${shot.file.split('/').pop().replace(IMAGE, '')}.webp`;
      const size = await writeImage(await download(rawUrl(ref.owner, ref.repo, branch, `docs/showcase/${shot.file}`)), shot.file, join(dir, name), shotWidth);
      const caption = shot.caption ?? captionFrom(shot.file);
      entry.screenshots.push({
        src: `/projects/${app.slug}/${name}`,
        alt: shot.alt ? `${app.name}: ${shot.alt}` : `${app.name}: ${caption.toLowerCase()}`,
        caption,
      });
      console.log(`  ${app.slug}: ${shot.file} → ${name} (${(size / 1024).toFixed(0)}KB)`);
    }

    generated[app.slug] = entry;
    touched++;
  }
}

/** `01-main-view.png` → `Main view`. A caption, not a file name. */
function captionFrom(path) {
  const base = path.split('/').pop().replace(IMAGE, '').replace(/^\d+[-_]/, '').replace(/[-_]+/g, ' ');
  return base.charAt(0).toUpperCase() + base.slice(1);
}

async function download(url) {
  const response = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Write a file without ever opening the destination for writing.
 *
 * On Windows a file the dev server, Chrome or an antivirus scan has open cannot
 * be overwritten in place (`UNKNOWN`/`EBUSY`/`EPERM` from `open`), and a sync
 * that dies halfway leaves the images and `showcase.json` out of step. So:
 * identical bytes are skipped (a re-run of an unchanged project touches
 * nothing, and sharp's output is deterministic), and anything else goes to a
 * temp file that is renamed over the target, retried briefly in case the lock
 * is transient.
 */
function put(to, bytes) {
  if (existsSync(to) && readFileSync(to).equals(Buffer.from(bytes))) return;
  const tmp = `${to}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes);
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, to);
      return;
    } catch (err) {
      if (attempt >= 10) {
        rmSync(tmp, { force: true });
        throw new Error(`${to} is held open by another program (stop the dev server and retry): ${err.code}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}

/**
 * SVG is left alone — it is already small, already sharp at any size, and
 * rasterising a logo to put it in a 36px box is the one conversion that makes
 * the picture worse.
 */
async function writeImage(bytes, from, to, width) {
  if (from.toLowerCase().endsWith('.svg')) {
    put(to, bytes);
    return bytes.length;
  }
  const out = await sharp(bytes).resize({ width, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  put(to, out);
  return out.length;
}

const content = await getSiteContent();

/* Seeded from what is already committed, so a filtered run
   (`pnpm sync:showcase shelf-finder`) or a run that hits a GitHub timeout
   touches only the projects it actually re-read — everyone else's entry
   survives untouched instead of the manifest collapsing to one project. */
const generated = existsSync(MANIFEST_OUT) ? JSON.parse(readFileSync(MANIFEST_OUT, 'utf8')) : {};
let touched = 0;

for (const project of content.projects) {
  if (only.size > 0 && !only.has(project.slug)) continue;
  const ref = parseRepoUrl(project.repoUrl || sources[project.slug] || '');
  if (!ref) continue;

  if (project.apps?.length) {
    await syncAppLogos(project, ref, await defaultBranch(ref.owner, ref.repo));
    continue;
  }

  const branch = await defaultBranch(ref.owner, ref.repo);
  const manifest = await readManifest(ref.owner, ref.repo, branch);
  if (manifest === null) {
    console.log(`${project.slug}: could not read ${MANIFEST_PATH}, leaving its existing entry alone`);
    continue;
  }

  /* A manifest that names no pictures is only describing the product, and
     leaves the pictures to the conventional scan rather than switching it off. */
  const namesPictures = Boolean(manifest) && ('logo' in manifest || 'screenshots' in manifest);
  const found = namesPictures
    ? { logo: manifest.logo ?? '', screenshots: manifest.screenshots ?? [] }
    : await scanTree(ref.owner, ref.repo, branch);

  /* Copied through as written. `data/showcase.ts` is what validates it, because
     that is the one reader every page goes through and the committed JSON can
     be hand-edited after this runs. */
  const product = manifest?.product && typeof manifest.product === 'object' ? manifest.product : undefined;

  /* `null` means the tree fetch itself failed — GitHub down or rate-limited —
     not that the repository genuinely has no pictures. Leave the existing
     entry alone rather than reading that as "delete everything". */
  if (found === null) {
    console.log(`${project.slug}: could not read the repository — leaving its existing entry alone`);
    continue;
  }

  if (found.logo && !(repoPath(found.logo) && IMAGE.test(found.logo))) {
    console.log(`${project.slug}: skipped ${found.logo}, not an image inside the repository`);
    found.logo = '';
  }

  if (!found.logo && found.screenshots.length === 0 && !product) {
    console.log(`${project.slug}: nothing found`);
    delete generated[project.slug];
    continue;
  }

  const dir = join(PUBLIC_DIR, project.slug);
  mkdirSync(dir, { recursive: true });
  const written = new Set();
  const entry = { source: namesPictures ? 'manifest' : 'convention' };
  if (product) {
    entry.product = product;
    console.log(`${project.slug}: product text (${Array.isArray(product.features) ? product.features.length : 0} features)`);
  }

  if (found.logo) {
    const name = found.logo.toLowerCase().endsWith('.svg') ? 'icon.svg' : 'icon.webp';
    const size = await writeImage(await download(rawUrl(ref.owner, ref.repo, branch, found.logo)), found.logo, join(dir, name), LOGO_WIDTH);
    entry.icon = `/projects/${project.slug}/${name}`;
    written.add(name);
    console.log(`${project.slug}: logo ${found.logo} → ${name} (${(size / 1024).toFixed(0)}KB)`);
  }

  entry.screenshots = [];
  for (const shot of found.screenshots.slice(0, 6)) {
    if (!repoPath(shot.src) || !IMAGE.test(shot.src)) {
      console.log(`  skipped ${shot.src ?? '(no src)'} — not an image path`);
      continue;
    }
    if (shot.src.toLowerCase().endsWith('.svg')) {
      console.log(`  skipped ${shot.src} — a screenshot has to be raster, not SVG`);
      continue;
    }
    const name = `${shot.src.split('/').pop().replace(IMAGE, '')}.webp`;
    const size = await writeImage(await download(rawUrl(ref.owner, ref.repo, branch, shot.src)), shot.src, join(dir, name), SHOT_WIDTH);
    const caption = shot.caption ?? captionFrom(shot.src);
    entry.screenshots.push({
      src: `/projects/${project.slug}/${name}`,
      alt: shot.alt ?? `${project.name}: ${caption.toLowerCase()}`,
      caption,
    });
    written.add(name);
    console.log(`  ${shot.src} → ${name} (${(size / 1024).toFixed(0)}KB)`);
  }

  /* A screenshot deleted upstream should leave the site, not linger as a file
     nothing links to and nobody remembers is there — but a file the record
     itself names directly (project.icon / project.screenshots, the "record
     wins" case in showcase.ts) is not this sync's to remove, however the
     upstream repository reorganises its own screenshots. */
  const recordOwns = new Set(
    [project.icon, ...(project.screenshots ?? []).map((shot) => shot.src)]
      .filter((src) => typeof src === 'string' && src.startsWith(`/projects/${project.slug}/`))
      .map((src) => src.split('/').pop()),
  );
  for (const file of readdirSync(dir)) {
    if (!written.has(file) && !recordOwns.has(file)) {
      rmSync(join(dir, file));
      console.log(`  removed ${file} — gone from the repository`);
    }
  }

  generated[project.slug] = entry;
  touched++;
}

/* A full run knows the complete project list, so a slug the record no longer
   carries can be dropped for good. A filtered run does not, and must not
   guess at what the rest of the record still contains. */
if (only.size === 0) {
  const slugs = new Set(content.projects.flatMap((project) => [project.slug, ...(project.apps ?? []).map((app) => app.slug)]));
  for (const slug of Object.keys(generated)) {
    if (!slugs.has(slug)) delete generated[slug];
  }
}

put(MANIFEST_OUT, `${JSON.stringify(generated, null, 2)}\n`);
console.log(`\n${touched} project(s) written to ${MANIFEST_OUT}. Commit that and instance/public/projects/.`);

/* The store may hold an open Mongo connection; nothing here needs to wait for
   it to time out on its own. */
process.exit(0);
