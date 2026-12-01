import type { PublicPost } from '@lib/blog/types';

/** A series' published posts in reading order: by part number, then by date. */
export const seriesParts = (posts: PublicPost[], series: string): PublicPost[] =>
  posts
    .filter((post) => post.series === series)
    .sort((a, b) => (a.part ?? Infinity) - (b.part ?? Infinity) || a.publishedAt.localeCompare(b.publishedAt));
