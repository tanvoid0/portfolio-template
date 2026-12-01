/**
 * Repository facts, read at build time.
 *
 * A portfolio that lists repositories and says nothing about them is asking the
 * reader to open each one. Stars, the primary language and the date of the last
 * push are three facts that answer "is this alive and is it real" without a
 * click, and they are the three GitHub gives away in one request.
 *
 * Three rules, and they are the whole design:
 *
 *  1. **Build time only.** The pages that use this are static; the numbers are
 *     baked into the HTML. Nothing here runs on a visitor's request, so a
 *     GitHub outage can never slow down or break the site as served.
 *  2. **Failure is silence.** Every function returns `null` rather than
 *     throwing. A missing token, a private repository, a rate limit, a network
 *     that is not there during a local build — all produce a page without the
 *     badge, never a failed build.
 *  3. **No dependency.** `fetch` and a timeout. The GitHub SDK is 300 KB to do
 *     the same GET.
 *
 * Unauthenticated requests are limited to 60 an hour per IP, which is plenty
 * for a handful of repositories but shared with every other build on the same
 * cloud address. Set `GITHUB_TOKEN` and the limit is 5,000.
 *
 * The three rules above describe the BUILD-TIME half of this file. The
 * dashboard half at the bottom is different in every one of them — on request,
 * signed in, and able to see whatever the token can see. Read its own note
 * before giving that token more authority than public metadata needs.
 */

import { GITHUB_TOKEN } from 'astro:env/server';

export interface RepoRef {
  owner: string;
  repo: string;
}

export interface RepoStats extends RepoRef {
  /** GitHub's own one-liner. Often better than nothing, never better than yours. */
  description: string;
  stars: number;
  forks: number;
  /** Primary language as GitHub detects it, e.g. `TypeScript`. */
  language: string;
  /** ISO date of the last push, or '' when the API did not say. */
  pushedAt: string;
  /** `false` for a fork — worth knowing before it is presented as authored work. */
  isSource: boolean;
  url: string;
}

/** One repository as the dashboard's import panel lists it. */
export interface RepoSummary {
  name: string;
  owner: string;
  /** GitHub's own one-liner, often empty. */
  description: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  language: string;
  /** Detected languages by byte count, largest first. Empty when not fetched. */
  languages: string[];
  topics: string[];
  stars: number;
  /** ISO yyyy-mm. */
  createdAt: string;
  pushedAt: string;
  /** KB, as GitHub reports it — a rough proxy for "is this more than a stub". */
  sizeKb: number;
  url: string;
  /** SPDX id of the licence, e.g. `MIT`, or '' when there is none. */
  license: string;
  /** The repository's own website, when it has one. Often the live demo. */
  homepage: string;
  openIssues: number;
  /** GitHub's own default branch name — worth seeing before a link is built. */
  defaultBranch: string;
}

/** How long a build is willing to wait for GitHub before giving up on it. */
const TIMEOUT_MS = 4000;

/**
 * How long the dashboard is willing to wait. Longer than a build: listing every
 * repository is several sequential pages, and a signed-in human watching a
 * spinner is a different tolerance from a build that must not hang.
 */
const ADMIN_TIMEOUT_MS = 15_000;

/** `https://github.com/owner/repo(.git)` → `{ owner, repo }`. */
export function parseRepoUrl(url: string): RepoRef | null {
  const match = /github\.com\/([^/\s?#]+)\/([^/\s?#]+)/.exec(url ?? '');
  if (!match) return null;
  return { owner: match[1]!, repo: match[2]!.replace(/\.git$/, '') };
}

function headers(): Record<string, string> {
  const base: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'portfolio-core',
  };
  if (GITHUB_TOKEN) base.Authorization = `Bearer ${GITHUB_TOKEN}`;
  return base;
}

/**
 * One repository's public metadata, or `null` for anything that did not work:
 * an unparseable URL, a private or deleted repository, a rate limit, a timeout.
 */
export async function fetchRepoStats(url: string): Promise<RepoStats | null> {
  const ref = parseRepoUrl(url);
  if (!ref) return null;

  try {
    const response = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}`, {
      headers: headers(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;

    const data = (await response.json()) as Record<string, unknown>;
    return {
      ...ref,
      description: typeof data.description === 'string' ? data.description : '',
      stars: typeof data.stargazers_count === 'number' ? data.stargazers_count : 0,
      forks: typeof data.forks_count === 'number' ? data.forks_count : 0,
      language: typeof data.language === 'string' ? data.language : '',
      pushedAt: typeof data.pushed_at === 'string' ? data.pushed_at.slice(0, 10) : '',
      isSource: data.fork !== true,
      url: typeof data.html_url === 'string' ? data.html_url : url,
    };
  } catch {
    // Timeout, DNS failure, offline build. The page renders without the badge.
    return null;
  }
}

/**
 * Several repositories at once, keyed by the URL that was asked for so a caller
 * can look each one up beside the project it belongs to. Blank and duplicate
 * URLs are dropped before any request is made — a build should not spend its
 * rate limit on an empty string.
 */
export async function fetchRepoStatsMap(urls: readonly string[]): Promise<Map<string, RepoStats>> {
  const wanted = [...new Set(urls.filter((url) => parseRepoUrl(url)))];
  const results = await Promise.all(wanted.map((url) => fetchRepoStats(url)));

  const map = new Map<string, RepoStats>();
  wanted.forEach((url, index) => {
    const stats = results[index];
    if (stats) map.set(url, stats);
  });
  return map;
}

/* -------------------------------------------------------------------------- */
/* releases: what there is to download                                        */
/* -------------------------------------------------------------------------- */

/**
 * The three rules at the top of this file hold here too: build time, silence on
 * failure, no dependency. One extra decision is worth writing down.
 *
 * The download links are the **tag-pinned** `browser_download_url`, not
 * GitHub's moving `/releases/latest/download/<name>` alias. The alias is only
 * correct while the newest release still contains a file of that exact name,
 * and installer names carry their version — so the day 1.3.0 ships, every
 * `…-1.2.0.exe` alias on a page built yesterday is a 404. A pinned URL is at
 * worst one release behind, which the page says out loud by printing the tag it
 * was built from, and is never a broken download.
 */

export type Platform = 'windows' | 'macos' | 'linux' | 'android' | '';

export type Arch = 'arm64' | 'x86-64' | 'x86' | 'universal' | '';

export interface ReleaseAsset {
  name: string;
  /** Bytes, as GitHub reports them. */
  size: number;
  /** Tag-pinned. See the note above. */
  url: string;
  /** Guessed from the file name, or '' when the name does not say. */
  platform: Platform;
  /** Same, for the instruction set: `arm64`, `x86-64`, `x86`, `universal`. */
  arch: Arch;
  downloads: number;
}

export interface Release extends RepoRef {
  tag: string;
  /** The release's own title, or the tag when it was published without one. */
  name: string;
  /** ISO date, or '' when the API did not say. */
  publishedAt: string;
  /** The release page, for whoever wants the notes. */
  url: string;
  /** Uploaded files only — GitHub's auto-generated source archives are not assets. */
  assets: ReleaseAsset[];
  /** The release body, verbatim. Read by `installCommands`. */
  body: string;
  /** Across every asset. The one number that says whether anyone uses it. */
  downloads: number;
}

/**
 * Extension first, then a hint in the name — `.exe` is a fact, `-win-x64` is a
 * convention. Everything else stays `''`: a wrong platform label sends somebody
 * to a file that will not run, which is worse than no label at all.
 */
const PLATFORM_RULES: [RegExp, Platform][] = [
  [/\.(exe|msi)$/i, 'windows'],
  [/\.(dmg|pkg)$/i, 'macos'],
  [/\.(appimage|deb|rpm|flatpak|snap)$/i, 'linux'],
  [/\.apk$/i, 'android'],
  [/(^|[-._])(win|win32|win64|windows)([-._]|$)/i, 'windows'],
  [/(^|[-._])(mac|macos|osx|darwin)([-._]|$)/i, 'macos'],
  [/(^|[-._])(linux|ubuntu)([-._]|$)/i, 'linux'],
  [/(^|[-._])android([-._]|$)/i, 'android'],
];

export function assetPlatform(name: string): Platform {
  for (const [pattern, platform] of PLATFORM_RULES) {
    if (pattern.test(name)) return platform;
  }
  return '';
}

/**
 * A modern release pipeline uploads more than the program. `cargo-dist` alone
 * attaches a checksum beside every archive, a build manifest, an updater blob
 * and a copy of the source — which turns four downloads into twenty, and every
 * checksum inherits the platform label of the file it belongs to, so the page
 * offers `…windows-msvc.zip` and `…windows-msvc.zip.sha256` as if they were two
 * ways to get the same program.
 *
 * Tauri does the same in its own vocabulary: a `.sig` beside every bundle and a
 * `latest.json` that its updater reads. A release can list many more
 * files than there are programs.
 *
 * Signatures and checksums are not deleted from the release, only from the
 * shelf: whoever verifies one knows where the Releases tab is, and the page
 * links to it. What survives is what somebody can actually run — archives,
 * installers, packages, and the shell one-liners that fetch them.
 */
const SIDECAR = /(\.(sha\d+|sig|asc|pem|minisig|intoto\.jsonl)|sha\d+sums?(\.txt)?|[-.]sha\d+sum|sha\d+\.sum|dist-manifest\.json|\.sbom\.json)$/i;

/**
 * The self-updater helper, one per platform. It is not the program — somebody
 * who downloads it gets a binary that updates an install they do not have.
 */
const UPDATER = /[-.]updater?(\.exe)?$/i;

/** GitHub attaches its own source archives; a pipeline sometimes uploads another. */
const SOURCE_ARCHIVE = /^source(code)?\.(zip|tar\.(gz|xz|bz2))$/i;

/**
 * Tauri's update manifest, and the `.app.tar.gz` bundles that exist only for the
 * updater to unpack. A reader who downloads either gets no program: the manifest
 * is JSON, and the bundle is what the `.dmg` beside it installs.
 */
const UPDATE_MANIFEST = /^(latest|updates?)\.json$/i;
const UPDATER_BUNDLE = /\.app\.tar\.gz$/i;

export function isDownloadable(name: string): boolean {
  return (
    !SIDECAR.test(name) &&
    !UPDATER.test(name) &&
    !UPDATE_MANIFEST.test(name) &&
    !UPDATER_BUNDLE.test(name) &&
    !SOURCE_ARCHIVE.test(name)
  );
}

/**
 * The instruction set, on the same terms as the platform above: read from the
 * name, blank when the name does not say.
 *
 * This is not decoration. A release built by `cargo-dist` ships
 * `…-aarch64-apple-darwin.tar.xz` beside `…-x86_64-apple-darwin.tar.xz`, and a
 * page that labels both "macOS" offers the reader two identical buttons, one of
 * which is wrong for their machine.
 */
const ARCH_RULES: [RegExp, Arch][] = [
  [/(^|[-._])(aarch64|arm64|armv8)([-._]|$)/i, 'arm64'],
  [/(^|[-._])(x86_64|amd64|x64|win64)([-._]|$)/i, 'x86-64'],
  [/(^|[-._])(i686|i386|x86|win32)([-._]|$)/i, 'x86'],
  [/(^|[-._])universal2?([-._]|$)/i, 'universal'],
];

export function assetArch(name: string): Arch {
  for (const [pattern, arch] of ARCH_RULES) {
    if (pattern.test(name)) return arch;
  }
  return '';
}

/**
 * The install one-liners out of a release body.
 *
 * Every release-notes generator worth using writes them — `cargo-dist` puts a
 * `curl … | sh` and an `irm … | iex` at the top of every set of notes — and for
 * a server they are the download: nobody wants a tarball they then have to put
 * on the PATH themselves. Lifting them onto the page saves opening the release
 * and scrolling past the checksum table to find them.
 *
 * Only fenced blocks are read, only ones that fetch over https, and only ones
 * whose first word is a known fetcher. That last rule is the safety one: a
 * release body is prose from a repository, and this puts a command in front of
 * somebody to paste into their shell. Nothing is executed here, and nothing
 * that is not recognisably an installer is shown.
 */
export interface InstallCommand {
  shell: 'sh' | 'powershell';
  command: string;
}

const FENCE = /```[a-z]*\n([\s\S]*?)```/g;
const FETCHER = /^(curl|wget|irm|iwr|powershell|brew|winget|scoop|npm|pnpm|pipx|uv|cargo|go)\b/;

export function installCommands(body: string, max = 2): InstallCommand[] {
  const found: InstallCommand[] = [];

  for (const match of (body ?? '').matchAll(FENCE)) {
    const command = (match[1] ?? '').trim();
    if (!command || command.length > 400 || command.includes('\n')) continue;
    if (!command.includes('https://')) continue;
    if (!FETCHER.test(command)) continue;

    const shell = /(^powershell|\birm\b|\biwr\b|\biex\b)/i.test(command) ? 'powershell' : 'sh';
    if (found.some((entry) => entry.command === command)) continue;
    found.push({ shell, command });
    if (found.length === max) break;
  }

  return found;
}

/** One release, or `null` when it carries nothing anybody can run. */
function toRelease(data: Record<string, unknown>, ref: RepoRef): Release | null {
  const tag = typeof data.tag_name === 'string' ? data.tag_name : '';
  if (!tag) return null;

  const raw = Array.isArray(data.assets) ? (data.assets as Record<string, unknown>[]) : [];
  const assets: ReleaseAsset[] = raw
    .filter(
      (asset) =>
        typeof asset.name === 'string' &&
        typeof asset.browser_download_url === 'string' &&
        isDownloadable(asset.name),
    )
    .map((asset) => ({
      name: asset.name as string,
      size: typeof asset.size === 'number' ? asset.size : 0,
      url: asset.browser_download_url as string,
      platform: assetPlatform(asset.name as string),
      arch: assetArch(asset.name as string),
      downloads: typeof asset.download_count === 'number' ? asset.download_count : 0,
    }));
  if (assets.length === 0) return null;

  const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : tag;
  return {
    ...ref,
    tag,
    name,
    publishedAt: typeof data.published_at === 'string' ? data.published_at.slice(0, 10) : '',
    url: typeof data.html_url === 'string' ? data.html_url : `https://github.com/${ref.owner}/${ref.repo}/releases`,
    assets,
    body: typeof data.body === 'string' ? data.body : '',
    downloads: assets.reduce((total, asset) => total + asset.downloads, 0),
  };
}

export interface ReleaseHistory {
  latest: Release;
  /** Older releases, newest first. Never includes `latest`. */
  previous: Release[];
  /**
   * Every published release with something to download, `latest` included,
   * however many `limit` trimmed from `previous`. The figure a page states as
   * "releases shipped", so it is counted under the same rule as `latest`: a
   * tag whose build attached no files shipped nothing.
   */
  total: number;
}

/**
 * The releases of one repository, newest first, or `null` for the usual case —
 * a repository that has never cut one, or a private one this token cannot see.
 *
 * One request, not two. `/releases/latest` answers the first half of this and
 * would need a second call for the history, and its idea of "latest" is exactly
 * what this filter reproduces: the newest release that is neither a draft nor a
 * pre-release. Drafts are invisible without a token and must stay invisible
 * with one — a draft is unpublished work, and a portfolio build holding a token
 * is the last thing that should publish it.
 */
export async function fetchReleaseHistory(url: string, limit = 5): Promise<ReleaseHistory | null> {
  const ref = parseRepoUrl(url);
  if (!ref) return null;

  try {
    /* A full page rather than `limit * 2`, so `total` is a count and not a
       floor, and a run of tags with no files cannot hide the newest one that
       has some. ponytail: one page caps `total` at 100; follow the `Link`
       header if a repository ever ships more. */
    const response = await fetch(
      `https://api.github.com/repos/${ref.owner}/${ref.repo}/releases?per_page=100`,
      { headers: headers(), signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!response.ok) return null;

    const data = await response.json();
    if (!Array.isArray(data)) return null;

    const releases = (data as Record<string, unknown>[])
      .filter((entry) => entry.draft !== true && entry.prerelease !== true)
      .map((entry) => toRelease(entry, ref))
      .filter((release): release is Release => release !== null);

    const [latest, ...previous] = releases;
    return latest ? { latest, previous: previous.slice(0, limit - 1), total: releases.length } : null;
  } catch {
    // Timeout, DNS failure, offline build. The page renders without the project.
    return null;
  }
}

/** Several repositories at once, keyed by the URL asked for. */
export async function fetchReleaseHistoryMap(
  urls: readonly string[],
  limit = 5,
): Promise<Map<string, ReleaseHistory>> {
  const wanted = [...new Set(urls.filter((url) => parseRepoUrl(url)))];
  const results = await Promise.all(wanted.map((url) => fetchReleaseHistory(url, limit)));

  const map = new Map<string, ReleaseHistory>();
  wanted.forEach((url, index) => {
    const history = results[index];
    if (history) map.set(url, history);
  });
  return map;
}

/* -------------------------------------------------------------------------- */
/* dashboard: listing and reading your own repositories                        */
/* -------------------------------------------------------------------------- */

/**
 * Everything below runs behind `requireAdmin`, on request, never at build time.
 * That separation is the whole security story of this half of the file.
 *
 * `fetchRepoStats` above reads PUBLIC metadata and its results are baked into
 * static HTML. These read whatever the token can see — which, if the token
 * carries repository scope, includes private repositories. Private repository
 * names, descriptions and README text must therefore never reach a build. They
 * are returned to a signed-in dashboard and go no further until a human copies
 * something out of them deliberately.
 *
 * Use the narrowest token that does the job: fine-grained, read-only, Contents
 * and Metadata, and only on the repositories you actually intend to list. A
 * classic `repo` token also grants **write** on every private repository you
 * own, which is far more authority than reading a description needs.
 */

/** `null` rather than a throw, for the same reason as the rest of this file. */
async function ghJson<T>(path: string, timeout = ADMIN_TIMEOUT_MS): Promise<T | null> {
  if (!GITHUB_TOKEN) return null;
  try {
    const response = await fetch(`https://api.github.com${path}`, {
      headers: headers(),
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

/** Whether a token is configured at all. The dashboard says so rather than showing an empty list. */
export function hasGithubToken(): boolean {
  return Boolean(GITHUB_TOKEN);
}

/**
 * Every repository the token's owner owns, newest push first.
 *
 * Forks are dropped here rather than in the caller: a fork is somebody else's
 * work and listing it as a candidate for a portfolio is an invitation to a
 * mistake. Archived repositories are kept but flagged, because an archived
 * project is still a real one.
 *
 * Caps at `maxPages` — a runaway pagination loop against a rate-limited API is
 * a worse failure than a truncated list, and the truncation is reported.
 */
export async function listOwnedRepos(maxPages = 4): Promise<{ repos: RepoSummary[]; truncated: boolean }> {
  const repos: RepoSummary[] = [];
  let truncated = false;

  for (let page = 1; page <= maxPages; page++) {
    const batch = await ghJson<Record<string, unknown>[]>(
      `/user/repos?per_page=100&affiliation=owner&sort=pushed&page=${page}`,
    );
    if (!batch || batch.length === 0) break;

    for (const raw of batch) {
      if (raw.fork === true) continue;
      const fullName = typeof raw.full_name === 'string' ? raw.full_name : '';
      const [owner = '', name = ''] = fullName.split('/');
      if (!owner || !name) continue;

      repos.push({
        name,
        owner,
        description: typeof raw.description === 'string' ? raw.description : '',
        private: raw.private === true,
        fork: false,
        archived: raw.archived === true,
        language: typeof raw.language === 'string' ? raw.language : '',
        languages: [],
        topics: Array.isArray(raw.topics) ? raw.topics.filter((t): t is string => typeof t === 'string') : [],
        stars: typeof raw.stargazers_count === 'number' ? raw.stargazers_count : 0,
        createdAt: typeof raw.created_at === 'string' ? raw.created_at.slice(0, 7) : '',
        pushedAt: typeof raw.pushed_at === 'string' ? raw.pushed_at.slice(0, 7) : '',
        sizeKb: typeof raw.size === 'number' ? raw.size : 0,
        url: typeof raw.html_url === 'string' ? raw.html_url : `https://github.com/${fullName}`,
        license:
          raw.license && typeof (raw.license as Record<string, unknown>).spdx_id === 'string'
            ? ((raw.license as Record<string, unknown>).spdx_id as string)
            : '',
        homepage: typeof raw.homepage === 'string' ? raw.homepage : '',
        openIssues: typeof raw.open_issues_count === 'number' ? raw.open_issues_count : 0,
        defaultBranch: typeof raw.default_branch === 'string' ? raw.default_branch : '',
      });
    }

    if (batch.length < 100) break;
    if (page === maxPages) truncated = true;
  }

  return { repos, truncated };
}

/** One detected language and how much of the codebase it is. */
export interface LanguageBytes {
  name: string;
  bytes: number;
  /** Share of the total, 0-100, rounded. */
  percent: number;
}

/**
 * Detected languages for one repository, largest by byte count first.
 *
 * Worth a separate request only for a repository somebody is actually about to
 * import: `language` alone says "Go" for a codebase that is also a third
 * TypeScript, which is exactly the kind of half-truth a portfolio should not carry.
 *
 * The byte counts come back with the names because the ordering alone hides the
 * difference that matters. `['Java', 'HTML']` reads the same whether the HTML is
 * a third of the repository or a single error page, and only one of those two is
 * a Java project worth showing as one.
 */
export async function fetchRepoLanguages(owner: string, repo: string): Promise<LanguageBytes[]> {
  const data = await ghJson<Record<string, number>>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/languages`,
  );
  if (!data) return [];

  const entries = Object.entries(data).filter(([, bytes]) => typeof bytes === 'number' && bytes > 0);
  const total = entries.reduce((sum, [, bytes]) => sum + bytes, 0);
  if (total === 0) return [];

  return entries
    .sort(([, a], [, b]) => b - a)
    .map(([name, bytes]) => ({ name, bytes, percent: Math.round((bytes / total) * 100) }));
}

/**
 * How many commits the default branch carries.
 *
 * Size in KB is the wrong proxy for "is this real" and it is the only one the
 * repository index gives: a repository that is one commit of generated
 * scaffolding plus a 40 MB asset folder outweighs a year of work on a service.
 * Commit count separates the two, and it costs one request that reads no
 * content — `per_page=1`, and the answer is the page number in the `last` link.
 *
 * `0` for a repository with no commits, and `-1` when GitHub did not say, so a
 * caller can tell "empty" from "unknown" rather than printing a confident zero.
 */
export async function fetchCommitCount(owner: string, repo: string): Promise<number> {
  if (!GITHUB_TOKEN) return -1;
  try {
    const response = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?per_page=1`,
      { headers: headers(), signal: AbortSignal.timeout(ADMIN_TIMEOUT_MS) },
    );
    // 409 is GitHub's answer for an empty repository, which is a real zero.
    if (response.status === 409) return 0;
    if (!response.ok) return -1;

    const link = response.headers.get('link') ?? '';
    const last = /[?&]page=(\d+)>;\s*rel="last"/.exec(link);
    if (last) return Number(last[1]);

    // No `last` link means a single page: count what came back.
    const data = await response.json();
    return Array.isArray(data) ? data.length : -1;
  } catch {
    return -1;
  }
}

/**
 * A repository's README as text, truncated.
 *
 * The cap is not politeness — this text is fed to a person and, on the CV
 * routes, to a model. An unbounded README is an unbounded prompt.
 */
export async function fetchReadme(owner: string, repo: string, maxChars = 8000): Promise<string> {
  const data = await ghJson<{ content?: unknown; encoding?: unknown }>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`,
  );
  if (!data || typeof data.content !== 'string' || data.encoding !== 'base64') return '';

  try {
    const bytes = Uint8Array.from(atob(data.content.replace(/\n/g, '')), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes).slice(0, maxChars);
  } catch {
    return '';
  }
}
