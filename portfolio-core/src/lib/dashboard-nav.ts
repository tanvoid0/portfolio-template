/**
 * The dashboard's own navigation, in one list.
 *
 * The dashboard used to be a single page whose tabs were panels hidden with
 * `hidden`. It is not one any more: every entry here is a route of its own, and
 * `/dashboard` is the overview rather than a container for the rest.
 *
 * Every dashboard screen renders this same list, so a section's address is
 * changed here and nowhere else.
 */
export interface NavItem {
  /** Which entry a screen marks as current, through `DashboardShell`'s `active`. */
  id: string;
  label: string;
  /** A `NavIcon.astro` name: its own glyphs first, then the profile's `Icon.astro`. */
  icon: string;
  href: string;
}

/** The vite define in `config.mjs`: whether this site has a blog. */
declare const __BLOG__: boolean;

export const DASHBOARD_NAV = [
  { id: 'overview', label: 'Overview', icon: 'gauge', href: '/dashboard' },
  /* First after the overview because it is the fastest way in: everything the
     other screens do one form at a time can be asked for here in a sentence. */
  { id: 'assistant', label: 'Assistant', icon: 'chat', href: '/dashboard/assistant' },
  { id: 'browsers', label: 'Browsers', icon: 'window', href: '/dashboard/browsers' },
  { id: 'tokens', label: 'Access links', icon: 'key', href: '/dashboard/tokens' },
  { id: 'agents', label: 'Agent tokens', icon: 'robot', href: '/dashboard/agents' },
  { id: 'record', label: 'Private record', icon: 'lock', href: '/dashboard/record' },
  { id: 'jobs', label: 'Jobs', icon: 'briefcase', href: '/dashboard/jobs' },
  /* The list rather than `/dashboard/cv`, which starts a NEW application — one
     wrong click there is how you end up with three empty ones. The CV and the
     cover letter are two views of an application, so the application is what
     the section list offers. */
  { id: 'cv', label: 'Applications', icon: 'send', href: '/dashboard/applications' },
  { id: 'content', label: 'Public content', icon: 'globe', href: '/dashboard/content' },
  { id: 'github', label: 'GitHub', icon: 'branch', href: '/dashboard/github' },
  /* `typeof` so a script that loads this outside vite is not a ReferenceError. */
  ...(typeof __BLOG__ !== 'undefined' && __BLOG__
    ? [{ id: 'blog', label: 'Blog', icon: 'pen', href: '/dashboard/blog' } as const]
    : []),
  { id: 'testimonials', label: 'Testimonials', icon: 'quote', href: '/dashboard/testimonials' },
  { id: 'log', label: 'Access log', icon: 'clock', href: '/dashboard/log' },
  { id: 'backup', label: 'Backup', icon: 'archive', href: '/dashboard/backup' },
] as const satisfies readonly NavItem[];
