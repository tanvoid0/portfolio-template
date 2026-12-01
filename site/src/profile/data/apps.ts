/**
 * Grouped projects, one download card per app.
 *
 * One project can ship many installers from one release repository. The
 * shelf wants a card per app, each with the newest release that actually holds
 * that app: a release that only rebuilt one app must not make the others vanish.
 */
import { fetchReleaseHistoryMap, type Release, type ReleaseHistory } from '@lib/github';
import type { Project } from './types';

/** A grouped project becomes one project per app; anything else passes through. */
export function expandApps(projects: readonly Project[]): Project[] {
  return projects.flatMap((project) =>
    project.apps?.length
      ? project.apps.map((app) => ({
          ...project,
          id: app.slug,
          slug: app.slug,
          name: app.name,
          tagline: app.tagline,
          assetPrefix: app.assetPrefix,
          apps: undefined,
          icon: undefined,
          metrics: [],
          detail: undefined,
          screenshots: app.screenshot ? [{ src: app.screenshot, alt: app.name, caption: app.name }] : undefined,
        }))
      : [project],
  );
}

/** One app's view of a repository's releases, newest release that holds it first. Installers only: a screenshot in the release is not a download. */
function forApp(history: ReleaseHistory, prefix: string): ReleaseHistory | null {
  const mine = new RegExp(`^${prefix.replace(/[.*+?^${}()|[]\]/g, '\$&')}[._-]`);
  const releases = [history.latest, ...history.previous]
    .map((release): Release => {
      const assets = release.assets.filter((asset) => asset.platform && mine.test(asset.name));
      return { ...release, assets, downloads: assets.reduce((sum, asset) => sum + asset.downloads, 0) };
    })
    .filter((release) => release.assets.length > 0);
  const [latest, ...previous] = releases;
  return latest ? { latest, previous: previous.slice(0, 4), total: releases.length } : null;
}

/**
 * Release history by project slug. A grouped project has none of its own: its
 * apps do. Reads GitHub at build time, once per repository.
 */
export async function releaseHistories(projects: readonly Project[]): Promise<Map<string, ReleaseHistory>> {
  const source = (project: Project) => project.releasesUrl || project.repoUrl;
  const raw = await fetchReleaseHistoryMap(
    projects.filter((project) => !project.apps?.length).map(source),
    30,
  );
  const out = new Map<string, ReleaseHistory>();
  for (const project of projects) {
    if (project.apps?.length) continue;
    const history = raw.get(source(project));
    const mine = history && (project.assetPrefix ? forApp(history, project.assetPrefix) : history);
    if (mine) out.set(project.slug, mine);
  }
  return out;
}
