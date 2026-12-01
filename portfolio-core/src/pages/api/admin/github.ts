import type { APIRoute } from 'astro';
import { fail, ok, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { getSiteContent } from '../../../lib/content';
import { kebab } from '../../../lib/format';
import {
  fetchCommitCount,
  fetchReadme,
  fetchRepoLanguages,
  hasGithubToken,
  listOwnedRepos,
  parseRepoUrl,
  type LanguageBytes,
  type RepoSummary,
} from '../../../lib/github';

export const prerender = false;

/**
 * Reads the signed-in owner's repositories so the projects section can be built
 * from what actually exists rather than from memory.
 *
 * Two actions, and the split between them is deliberate:
 *
 *  - `list` is cheap and reads only the repository index. It is what the panel
 *    opens with.
 *  - `draft` is one extra pair of requests per repository (languages, README)
 *    and runs only for the handful somebody has ticked.
 *
 * **This route proposes; it never writes.** The drafts come back as JSON for a
 * human to edit and save through the existing content route. Nothing here
 * touches the store, the public content or GitHub itself — a wrong guess costs
 * a discarded draft, not a corrupted record or a bad commit pushed to a repo.
 */

/** What a repository has to clear to be worth listing at all. */
export interface Filter {
  /** ISO yyyy-mm. Repositories first pushed before this are dropped. */
  since: string;
  /** KB. Below this is a stub, a placeholder or an empty initial commit. */
  minSizeKb: number;
  includeArchived: boolean;
  includePrivate: boolean;
}

const DEFAULT_FILTER: Filter = {
  since: '2024-01',
  minSizeKb: 50,
  includeArchived: true,
  includePrivate: true,
};

interface GithubBody {
  action?: 'list' | 'draft';
  filter?: Partial<Filter>;
  /** For `draft`: `owner/name` for each repository to draft. */
  repos?: string[];
}

/** A proposed `Project`, in the shape the content editor already renders. */
interface ProjectDraft {
  id: string;
  slug: string;
  name: string;
  kind: 'product' | 'open-source' | 'internal' | 'side';
  status: 'live' | 'in-progress' | 'archived';
  period: string;
  role: string;
  tagline: string;
  problem: string;
  approach: string;
  outcome: string[];
  stack: string[];
  repoUrl: string;
  liveUrl: string;
  metrics: { label: string; value: string }[];
  /** Fields the reader must supply. Rendered as a warning beside the draft. */
  needsWriting: string[];
  /** README opening, verbatim, so prose can be written from the source. */
  readmeExcerpt: string;

  /* Everything below this line is evidence for the person deciding, not content.
     `stack` is the languages a reader would see; these are how the machine
     answered "is this a real project", and the append step strips them. */

  /** Every detected language with its share, largest first. */
  languages: LanguageBytes[];
  /** Commits on the default branch. `-1` when GitHub did not say. */
  commits: number;
  /** SPDX id, or '' — an unlicensed public repository is worth knowing about. */
  license: string;
  /** GitHub's topics, which are often a better stack summary than the languages. */
  topics: string[];
  stars: number;
  sizeKb: number;
}

export const slugify = kebab;

/** Inline markdown, removed. `tagline` is rendered as text, so `**x**` shows as `**x**`. */
function unmark(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/`([^`]*)`/g, '$1')
    .trim();
}

/**
 * The first paragraph of a README that is actually a sentence: not the H1, not
 * a badge row, not a table of contents entry, and not a command.
 */
export function firstProse(readme: string): string {
  for (const block of readme.split(/\n\s*\n/)) {
    const line = block.trim();
    if (!line || line.startsWith('#') || line.startsWith('```') || line.startsWith('|') || line.startsWith('<')) continue;
    // A line that is only link/image markup is a badge row, not a description.
    if (/^[\s>*-]*(\[!\[|!\[)/.test(line)) continue;
    /* A whole line wrapped in backticks is a command, not a description. A
       README can open with one, long enough to pass every other test. */
    if (/^`[^`]+`$/.test(line)) continue;
    /* Nor is a bare URL, which in a list of reference links is long enough to
       qualify and is not a tagline. */
    if (/^<?https?:\/\/\S+>?$/.test(line)) continue;
    /* A list item is not a sentence about the project: it may well be an entry
       in a bug list. */
    if (/^([-*+]|\d+\.)\s/.test(line)) continue;

    const flat = unmark(line.replace(/\s+/g, ' ')).trim();
    if (flat.length >= 40) return flat.slice(0, 400);
  }
  return '';
}

export function passesFilter(repo: RepoSummary, filter: Filter): boolean {
  if (repo.private && !filter.includePrivate) return false;
  if (repo.archived && !filter.includeArchived) return false;
  if (repo.sizeKb < filter.minSizeKb) return false;
  // A blank createdAt means GitHub did not say; keep it rather than guess.
  if (repo.createdAt && filter.since && repo.createdAt < filter.since) return false;
  return true;
}

export function toDraft(repo: RepoSummary, languages: LanguageBytes[], readme: string, commits = -1): ProjectDraft {
  /* `firstProse` strips markup from what it returns; a GitHub description has
     had nothing done to it, so it goes through the same filter here. */
  const tagline = repo.description ? unmark(repo.description) : firstProse(readme);
  const needsWriting: string[] = [];
  if (!tagline) needsWriting.push('tagline');
  needsWriting.push('problem', 'approach', 'outcome');

  /* A private repository gets no repoUrl. `Projects.astro` resolves repoUrl at
     BUILD time and bakes the result into public HTML, so a private URL here
     would put a private repository's name and description on the open web the
     next time somebody published. Public repositories keep their link. */
  const repoUrl = repo.private ? '' : repo.url;
  if (repo.private) needsWriting.push('repoUrl (private repository, left blank on purpose)');

  const period =
    repo.createdAt && repo.pushedAt
      ? repo.createdAt.slice(0, 4) === repo.pushedAt.slice(0, 4)
        ? repo.createdAt.slice(0, 4)
        : `${repo.createdAt.slice(0, 4)} — ${repo.pushedAt.slice(0, 4)}`
      : '';

  return {
    id: slugify(repo.name),
    slug: slugify(repo.name),
    name: repo.name,
    kind: repo.private ? 'side' : 'open-source',
    status: repo.archived ? 'archived' : 'in-progress',
    period,
    role: 'Author',
    tagline,
    problem: '',
    approach: '',
    outcome: [],
    /* Languages by byte count, not the single `language` field — a Go service
       with a TypeScript front end is both, and the stack line should say so.

       Anything under 5% is dropped from the stack: a repository is not a "CSS
       project" because one stylesheet came along with it, and a stack line that
       says so is the kind of padding a reader discounts the rest of the page
       for. The full breakdown still travels on `languages` for the panel. */
    stack: languages.filter((entry) => entry.percent >= 5).slice(0, 8).map((entry) => entry.name),
    repoUrl,
    liveUrl: '',
    metrics: [],
    needsWriting,
    readmeExcerpt: readme.slice(0, 1200),
    languages,
    commits,
    license: repo.license,
    topics: repo.topics,
    stars: repo.stars,
    sizeKb: repo.sizeKb,
  };
}

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('github', clientId(request), LIMITS.github);
  if (!limit.allowed) {
    return fail(429, `Too many GitHub requests. Try again in ${limit.retryAfter} seconds.`);
  }

  if (!hasGithubToken()) {
    return fail(400, 'No GITHUB_TOKEN configured. Add one with read access to repository contents and metadata.');
  }

  const body = await readJsonBody<GithubBody>(request, 64 * 1024);
  const action = body?.action === 'draft' ? 'draft' : 'list';
  const filter: Filter = { ...DEFAULT_FILTER, ...(body?.filter ?? {}) };

  const { repos, truncated } = await listOwnedRepos();
  if (repos.length === 0) {
    return fail(502, 'GitHub returned no repositories. Check the token has not expired and can read metadata.');
  }

  /* Which repositories the site already lists, so the panel can say "already
     added" instead of offering a duplicate. Matched on the parsed owner/name
     rather than the raw string: the same repository can be written with or
     without a trailing slash or `.git`.

     `projects` is read through a structural cast, not off `SiteContent`: a
     record may have no projects section, and this route serves it all the same.
     A record without projects gets an empty set and every repository reads as
     new, which is the correct answer for it. */
  const content = await getSiteContent();
  const rawProjects = (content as { projects?: unknown }).projects;
  const projects: { name?: unknown; repoUrl?: unknown }[] = Array.isArray(rawProjects) ? rawProjects : [];

  const existing = new Set(
    projects
      .map((project) => parseRepoUrl(typeof project.repoUrl === 'string' ? project.repoUrl : ''))
      .filter((ref): ref is NonNullable<typeof ref> => ref !== null)
      .map((ref) => `${ref.owner}/${ref.repo}`.toLowerCase()),
  );
  const existingNames = new Set(
    projects
      .map((project) => (typeof project.name === 'string' ? project.name.toLowerCase() : ''))
      .filter(Boolean),
  );

  const decorate = (repo: RepoSummary) => ({
    ...repo,
    alreadyListed:
      existing.has(`${repo.owner}/${repo.name}`.toLowerCase()) || existingNames.has(repo.name.toLowerCase()),
  });

  if (action === 'list') {
    const kept = repos.filter((repo) => passesFilter(repo, filter));
    return ok({
      repos: kept.map(decorate),
      total: repos.length,
      shown: kept.length,
      truncated,
      filter,
    });
  }

  /* draft ------------------------------------------------------------------ */

  const wanted = new Set((body?.repos ?? []).map((name) => name.toLowerCase()));
  if (wanted.size === 0) return fail(400, 'Select at least one repository to draft.');
  // Three extra requests each, and the panel is the only caller. A slip that
  // ticks everything should be refused, not spent.
  if (wanted.size > 20) return fail(400, 'Draft at most 20 repositories at a time.');

  const chosen = repos.filter((repo) => wanted.has(`${repo.owner}/${repo.name}`.toLowerCase()));
  if (chosen.length === 0) return fail(400, 'None of those repositories were found on the account.');

  const drafts = await Promise.all(
    chosen.map(async (repo) => {
      const [languages, readme, commits] = await Promise.all([
        fetchRepoLanguages(repo.owner, repo.name),
        fetchReadme(repo.owner, repo.name),
        fetchCommitCount(repo.owner, repo.name),
      ]);
      const detected =
        languages.length > 0
          ? languages
          : repo.language
            ? [{ name: repo.language, bytes: 0, percent: 100 }]
            : [];
      return toDraft(repo, detected, readme, commits);
    }),
  );

  return ok({ drafts });
};
