/** What the dashboard's list and editor both have to say the same way. Pure: both bundle it. */

/** The address a title suggests, in the shape `freeSlug` in `./store.ts` accepts. */
export const slugify = (title: string): string =>
  title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 80)
    .replace(/-+$/, '');

export const POST_STATES = {
  draft: { label: 'Draft', tone: 'idle' },
  published: { label: 'Published', tone: 'ok' },
  changes: { label: 'Unpublished changes', tone: 'active' },
} as const;

export const postState = (live: boolean, pending: boolean): keyof typeof POST_STATES =>
  !live ? 'draft' : pending ? 'changes' : 'published';
