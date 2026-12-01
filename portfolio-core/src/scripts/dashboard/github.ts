/**
 * The GitHub screen: read the repositories, draft project entries from the
 * ones worth showing, and append them to the public content.
 *
 * Appending saves a draft of the content and hands over to the content screen.
 * Saving is not publishing, so nothing reaches the site until it has been read
 * there and published — which is the same contract as before, now that the
 * content editor is a page of its own rather than a tab away.
 *
 * ## Why the drafts carry so much more than they save
 *
 * The question this screen exists to answer is not "what is in the account", it
 * is "which of these is worth showing a recruiter". A name, a size in KB and a
 * language name cannot answer that: a repository that is one commit of
 * generated scaffolding beside a 40 MB asset folder outranks a year of work on
 * a service, and `Java` reads the same whether the repository is 96% Java or
 * 6%. So the draft step brings back the evidence, the README, every language
 * with its share, the commit count, the licence, the topics, and this file
 * renders it. None of that is content: `appendDrafts` strips it before saving.
 */

import { $, $$, api, el, initShell, renderMarkdown, run, toast } from '../shell';
import { badge } from '../../ui/badge';

interface GhRepo {
  name: string;
  owner: string;
  description: string;
  private: boolean;
  archived: boolean;
  language: string;
  topics: string[];
  stars: number;
  createdAt: string;
  pushedAt: string;
  sizeKb: number;
  url: string;
  license: string;
  homepage: string;
  openIssues: number;
  alreadyListed: boolean;
}

interface GhLanguage {
  name: string;
  bytes: number;
  percent: number;
}

interface GhDraft {
  id: string;
  name: string;
  tagline: string;
  stack: string[];
  period: string;
  repoUrl: string;
  needsWriting: string[];
  readmeExcerpt: string;
  languages: GhLanguage[];
  commits: number;
  license: string;
  topics: string[];
  stars: number;
  sizeKb: number;
  [key: string]: unknown;
}

let ghDrafts: GhDraft[] = [];

function ghFilter() {
  return {
    since: $<HTMLInputElement>('[data-gh-since]').value,
    minSizeKb: Number($<HTMLInputElement>('[data-gh-size]').value) || 0,
    includePrivate: $<HTMLInputElement>('[data-gh-private]').checked,
    includeArchived: $<HTMLInputElement>('[data-gh-archived]').checked,
  };
}

/** MB once KB stops being readable. A portfolio repository is often both. */
function size(kb: number): string {
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
}

function chip(text: string): HTMLElement {
  return el(
    'span',
    { class: 'border border-line px-1.5 py-0.5 text-[0.6rem] tracking-wide text-ink-faint' },
    text,
  );
}

/** `value label` in the readout face, for a row of facts that should scan. */
function fact(label: string, value: string): HTMLElement {
  return el(
    'span',
    { class: 'readout text-[0.68rem] text-ink-faint' },
    el('span', { class: 'text-ink-dim' }, value),
    label ? ` ${label}` : null,
  );
}

/**
 * The language split as a bar.
 *
 * Percentages in a list are read as a list; a bar is read as a proportion,
 * which is the actual question: is this a Java project, or a project with some
 * Java in it. Colour carries no meaning beyond ordering, so it is one hue at
 * falling strength rather than a palette somebody has to decode.
 */
function languageBar(languages: GhLanguage[]): HTMLElement | null {
  if (languages.length === 0) return null;

  const shown = languages.slice(0, 6);
  return el(
    'div',
    { class: 'mt-3' },
    el(
      'div',
      { class: 'flex h-1.5 w-full overflow-hidden bg-hull-2', role: 'presentation' },
      ...shown.map((entry, index) =>
        el('span', {
          style: `width:${Math.max(entry.percent, 1)}%;background:color-mix(in srgb, var(--color-amber) ${Math.max(
            90 - index * 15,
            20,
          )}%, transparent)`,
          title: `${entry.name} ${entry.percent}%`,
        }),
      ),
    ),
    el(
      'p',
      { class: 'readout mt-1.5 text-[0.68rem] text-ink-faint' },
      shown.map((entry) => `${entry.name} ${entry.percent}%`).join('  ·  '),
    ),
  );
}

function drawRepoRows(repos: GhRepo[]): void {
  const rows = $('[data-gh-rows]');
  rows.replaceChildren(
    ...repos.map((repo) => {
      const box = el('input', { type: 'checkbox', class: 'mt-1 accent-amber' }) as HTMLInputElement;
      box.dataset.ghPick = `${repo.owner}/${repo.name}`;
      // Something already on the site is the most common wrong pick, so it
      // starts unticked and says why rather than being hidden.
      box.disabled = repo.alreadyListed;

      const tags = [
        repo.private ? 'private' : 'public',
        repo.archived ? 'archived' : '',
        repo.language,
        size(repo.sizeKb),
        repo.license || 'no licence',
        repo.stars > 0 ? `★ ${repo.stars}` : '',
        repo.openIssues > 0 ? `${repo.openIssues} open` : '',
      ].filter(Boolean);

      return el(
        'label',
        { class: 'flex items-start gap-3 bg-hull p-4' },
        box,
        el(
          'span',
          { class: 'min-w-0 flex-1' },
          el(
            'span',
            { class: 'flex flex-wrap items-center gap-2' },
            el('span', { class: 'font-display text-base text-ink' }, repo.name),
            repo.alreadyListed ? el('span', { class: badge({ tone: 'idle' }) }, 'already listed') : null,
          ),
          repo.description
            ? el('span', { class: 'mt-1 block text-sm text-ink-dim' }, repo.description)
            : el('span', { class: 'mt-1 block text-sm italic text-ink-faint' }, 'No description on GitHub.'),
          repo.topics.length
            ? el('span', { class: 'mt-2 flex flex-wrap gap-1' }, ...repo.topics.slice(0, 8).map(chip))
            : null,
          el(
            'span',
            { class: 'readout mt-2 block text-[0.68rem] text-ink-faint' },
            `${repo.createdAt} → ${repo.pushedAt} · ${tags.join(' · ')}`,
          ),
        ),
      );
    }),
  );
}

async function loadRepos(): Promise<void> {
  const payload = await api('/api/admin/github', {
    method: 'POST',
    body: JSON.stringify({ action: 'list', filter: ghFilter() }),
  });

  const repos = payload.repos as GhRepo[];
  drawRepoRows(repos);
  $('[data-gh-results]').hidden = repos.length === 0;
  $('[data-gh-count]').textContent = `${payload.shown} of ${payload.total}`;
  $('[data-gh-status]').textContent = repos.length
    ? `${payload.shown} repositories match${payload.truncated ? ' (list truncated; narrow the filter)' : ''}.`
    : 'No repositories matched. Loosen the filter.';
}

/**
 * One drafted repository, with everything that was read about it.
 *
 * The tick is the point: drafting is how you inspect a repository, and
 * inspecting ten to keep four should not mean drafting the four again. Every
 * draft arrives ticked, and `appendDrafts` saves the ones still ticked.
 */
function draftRow(draft: GhDraft): HTMLElement {
  const box = el('input', { type: 'checkbox', class: 'mt-1.5 accent-amber' }) as HTMLInputElement;
  box.dataset.ghKeep = draft.id;
  box.checked = true;

  const facts = [
    draft.commits >= 0 ? fact(draft.commits === 1 ? 'commit' : 'commits', String(draft.commits)) : null,
    fact('on disk', size(draft.sizeKb)),
    draft.stars > 0 ? fact('stars', String(draft.stars)) : null,
    draft.license ? fact('licence', draft.license) : null,
    draft.period ? fact('', `active ${draft.period}`) : null,
  ].filter(Boolean) as HTMLElement[];

  return el(
    'div',
    { class: 'flex items-start gap-3 bg-hull p-4' },
    box,
    el(
      'div',
      { class: 'min-w-0 flex-1' },
      el(
        'div',
        { class: 'flex flex-wrap items-center gap-2' },
        el('p', { class: 'font-display text-base text-ink' }, draft.name),
        draft.repoUrl
          ? el(
              'a',
              {
                href: draft.repoUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
                class: 'readout text-[0.68rem] text-amber underline underline-offset-4 hover:text-ink',
              },
              'open on GitHub',
            )
          : el('span', { class: badge({ tone: 'idle' }) }, 'private, no public link'),
      ),
      el('p', { class: 'mt-1 text-sm text-ink-dim' }, draft.tagline || 'No tagline could be read. Write one.'),
      draft.topics.length
        ? el('div', { class: 'mt-2 flex flex-wrap gap-1' }, ...draft.topics.slice(0, 10).map(chip))
        : null,
      languageBar(draft.languages),
      facts.length ? el('div', { class: 'mt-2 flex flex-wrap gap-x-4 gap-y-1' }, ...facts) : null,
      /* The README is the only thing here that says what the repository does in
         its author's words, which is what the prose fields have to be written
         from. Collapsed, because ten open READMEs is not a list any more. */
      draft.readmeExcerpt
        ? el(
            'details',
            { class: 'mt-3 border border-line bg-hull-2' },
            el(
              'summary',
              { class: 'placard cursor-pointer px-3 py-2 text-[0.56rem] text-ink-faint hover:text-ink' },
              'README',
            ),
            el(
              'div',
              { class: 'max-h-72 overflow-y-auto border-t border-line px-3 py-3 text-sm text-ink-dim' },
              renderMarkdown(draft.readmeExcerpt),
            ),
          )
        : el('p', { class: 'mt-3 text-xs italic text-ink-faint' }, 'No README on GitHub.'),
      el('p', { class: 'mt-2 text-xs text-caution' }, `You still have to write: ${draft.needsWriting.join(', ')}.`),
    ),
  );
}

function drawDrafts(): void {
  $('[data-gh-drafts]').hidden = ghDrafts.length === 0;
  $('[data-gh-draft-count]').textContent = String(ghDrafts.length);
  $('[data-gh-draft-rows]').replaceChildren(...ghDrafts.map(draftRow));
}

async function draftRepos(): Promise<void> {
  const picked = $$<HTMLInputElement>('[data-gh-pick]')
    .filter((box) => box.checked)
    .map((box) => box.dataset.ghPick!);

  if (picked.length === 0) {
    toast('Tick at least one repository.', 'error');
    return;
  }

  const payload = await api('/api/admin/github', {
    method: 'POST',
    body: JSON.stringify({ action: 'draft', repos: picked }),
  });

  ghDrafts = payload.drafts as GhDraft[];
  drawDrafts();
  toast(`${ghDrafts.length} draft${ghDrafts.length === 1 ? '' : 's'} ready. Review, untick, then append.`);
}

/**
 * Appends the ticked drafts to `projects` in the public content.
 *
 * Saved as a draft, not published: the content screen is where they get read
 * and sent live, and that is where this leaves you.
 */
async function appendDrafts(): Promise<void> {
  const keep = new Set(
    $$<HTMLInputElement>('[data-gh-keep]')
      .filter((box) => box.checked)
      .map((box) => box.dataset.ghKeep!),
  );
  if (keep.size === 0) {
    toast('Every draft is unticked, so there is nothing to append.', 'error');
    return;
  }

  const { content } = await api('/api/admin/content');

  if (!Array.isArray(content?.projects)) {
    toast('This profile has no projects array, so there is nowhere to append to.', 'error');
    return;
  }

  const existing = new Set(content.projects.map((p: any) => String(p?.id ?? '')));
  /* Everything the panel read to help you decide is evidence, not content: the
     README text, the language split, the commit count, the licence, the topics
     and the star count all stop here rather than being saved as a project. */
  const additions = ghDrafts
    .filter((draft) => keep.has(draft.id) && !existing.has(String(draft.id)))
    .map(
      ({
        needsWriting: _n,
        readmeExcerpt: _r,
        languages: _l,
        commits: _c,
        license: _li,
        topics: _t,
        stars: _s,
        sizeKb: _z,
        ...project
      }) => project,
    );

  if (additions.length === 0) {
    toast('Every ticked draft is already in the content.', 'error');
    return;
  }

  content.projects.push(...additions);
  await api('/api/admin/content', { method: 'PUT', body: JSON.stringify({ content }) });

  location.href = '/dashboard/content';
}

export function initGithub(): void {
  $('[data-gh-load]').addEventListener('click', (event) => run(event.currentTarget as HTMLButtonElement, loadRepos));
  $('[data-gh-draft]').addEventListener('click', (event) => run(event.currentTarget as HTMLButtonElement, draftRepos));
  $('[data-gh-none]').addEventListener('click', () =>
    $$<HTMLInputElement>('[data-gh-pick]').forEach((box) => (box.checked = false)),
  );
  $('[data-gh-append]').addEventListener('click', (event) =>
    run(event.currentTarget as HTMLButtonElement, appendDrafts),
  );

  initShell();
}
