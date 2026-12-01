import type { L10n } from '@lib/i18n';
import { hasData, layout } from './layout';
import type { SiteContent } from './types';

/**
 * Section and page index.
 *
 * One page holding everything is a long scroll with no way to skip any of it.
 * The site is several pages, and this file
 * is what keeps them agreeing: `SECTIONS` is the one place a section's name is
 * written, and `navPages` is what the header and footer show.
 */

interface NavSection {
  id: string;
  label: L10n;
}

/** Every section on the site. */
const SECTIONS = {
  overview: { id: 'overview', label: 'Overview' },
  stack: { id: 'stack', label: 'Stack' },
  projects: { id: 'projects', label: 'Projects' },
  downloads: { id: 'downloads', label: 'Downloads' },
  systems: { id: 'systems', label: 'Systems' },
  contact: { id: 'contact', label: 'Contact' },

  work: { id: 'work', label: 'Work' },
  practice: { id: 'practice', label: 'Practice' },
  certs: { id: 'certs', label: 'Education' },
  testimonials: { id: 'testimonials', label: 'References' },
} as const satisfies Record<string, NavSection>;

/**
 * The header and footer navigation. Six destinations, five of them pages.
 *
 * `spy` is optional. It is the section id whose presence in the viewport lights
 * this link up — the shared scroll script's `data-rail-link` contract. Page
 * links must not spy a homepage section: lighting "Projects" while the teaser
 * is on screen, then sending the reader to `/projects`, is a tab that lies.
 * Hash links spy. Page links use `isCurrentPage` and stay quiet while you
 * scroll a different page's chapters.
 */
export const navPages: { spy?: string; href: string; label: L10n }[] = [
  { href: '/', label: 'Work' },
  { href: '/projects', label: SECTIONS.projects.label },
  { href: '/downloads', label: SECTIONS.downloads.label },
  { href: '/experience', label: 'Experience' },
  { href: '/blog', label: 'Blog' },
  { spy: 'contact', href: '/#contact', label: SECTIONS.contact.label },
];

/** `/experience/` and `/experience` are the same page. `/` stays `/`. */
/** A page with nothing to show yet is left out of the bar until it has. */
export function shownPages(record: SiteContent, posts: number) {
  const shown: Record<string, boolean> = {
    '/projects': record.projects.some((project) => project.status === 'live'),
    '/downloads': record.projects.some((project) => project.repoUrl || project.releasesUrl),
    '/experience': layout.experience.some((section) => hasData(section, record)),
    '/blog': posts > 0,
  };
  return navPages.filter((page) => shown[page.href] ?? true);
}

export const normalisePath = (pathname: string): string => pathname.replace(/(.)\/$/, '$1');

/**
 * Whether a nav entry is the page being rendered, before any JavaScript runs.
 *
 * A prefix match rather than an equality one, so `/projects/shelf-finder`
 * lights "Projects" — a reader inside a case study is still inside the
 * projects, and a tab bar with nothing lit reads as a page that belongs to no
 * section. `/` is matched exactly, or it would be the ancestor of everything.
 */
export function isCurrentPage(href: string, pathname: string): boolean {
  const target = normalisePath(href.split('#')[0] || '/');
  const here = normalisePath(pathname);
  if (target === '/') return here === '/';
  return here === target || here.startsWith(`${target}/`);
}

/**
 * Where a nav entry points from the page currently being rendered.
 *
 * A link to a section of the page you are already on stays a bare hash, so the
 * smooth scroll and the scroll spy keep working; from anywhere else it is
 * absolute, or the reader clicks it and the page sits still.
 */
export function navHref(href: string, pathname: string): string {
  if (!href.startsWith('/#')) return href;
  return normalisePath(pathname) === '/' ? href.slice(1) : href;
}
