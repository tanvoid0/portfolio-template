/**
 * This profile's content, typed as this profile's content.
 *
 * `@lib/content` in @portfolio/core reads its `SiteContent` through the
 * `@profile` alias, so the type it returns is only as specific as whichever
 * profile the alias points at. Re-exporting it here, typed against this
 * profile's own `data/types`, pins it — and gives the pages one import to
 * change if the shared reader ever moves.
 *
 * Every site should have this file and its pages should use it.
 */

import { getSiteContent as read } from '@lib/content';
import { fetchReleaseHistory, type ReleaseHistory } from '@lib/github';
import { ts } from '@lib/i18n';
import { baseLocale } from './data/locales';
import { productFor } from './data/showcase';
import { fill, ui } from './data/ui';
import type { Project, SiteContent } from './data/types';

/* Every page loads content, so without this a build asks GitHub once per page
   per repository. ponytail: held for the life of the process, so `astro dev`
   shows a new release after a restart, not a reload. */
const releaseCache = new Map<string, Promise<ReleaseHistory | null>>();
const releasesOf = (url: string) => {
  if (!releaseCache.has(url)) releaseCache.set(url, fetchReleaseHistory(url));
  return releaseCache.get(url)!;
};

/** The record's own copy of the figure, if somebody typed one in. */
const RELEASE_LABEL = /^releases shipped\b/i;

/* How many releases a project has shipped is a fact about its repository, so
   it is read from GitHub at build time rather than typed into the record and
   left to go stale. Replaces a hand-entered "Releases shipped" metric, which
   keeps the figure in the same place on the page. */
function withReleases(project: Project, history: ReleaseHistory | null): Project['metrics'] {
  if (!history) return project.metrics;
  const kept = project.metrics.filter((metric) => !RELEASE_LABEL.test(ts(metric.label, baseLocale)));
  return [...kept, { label: fill(ui.projects.releases, { tag: history.latest.tag }), value: String(history.total) }];
}

export const getSiteContent = async (): Promise<SiteContent> => {
  const content = (await read()) as unknown as SiteContent;
  const histories = await Promise.all(content.projects.map((project) => releasesOf(project.repoUrl)));
  /* A project's one-liner comes from its own repository when the repository
     states one (see `productFor`), and from the record otherwise. Swapped here
     because every page loads through this function, so the card, the case
     study, the download shelf, the CV and the structured data cannot disagree
     about what a project is. */
  return {
    ...content,
    projects: content.projects.map((project, index) => ({
      ...project,
      tagline: productFor(project).tagline || project.tagline,
      metrics: withReleases(project, histories[index]),
    })),
  };
};
