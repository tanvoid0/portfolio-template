/** Which posts to offer under one. Pure: hand it the published posts. */

import type { PublicPost } from './types';

type Candidate = Pick<PublicPost, 'id' | 'title' | 'description' | 'category' | 'tags' | 'series' | 'publishedAt'> & {
  views?: number;
};

const words = (post: Candidate): Set<string> =>
  new Set(`${post.title} ${post.description}`.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

/**
 * Shared tags weighted by rarity, `ln(N / df)`, then 1.5 for the same category,
 * then the overlap of title and description words.
 *
 * A post that shares nothing scores 0 and falls through to recency, which is
 * the backfill: any post in the category already scores above those.
 */
export function relatedPosts<T extends Candidate>(post: Candidate, all: T[], n = 3): T[] {
  const df = new Map<string, number>();
  for (const other of all) for (const tag of other.tags) df.set(tag, (df.get(tag) ?? 0) + 1);

  const mine = words(post);
  const score = (other: T): number => {
    const tags = other.tags.filter((tag) => post.tags.includes(tag));
    const theirs = words(other);
    const shared = [...theirs].filter((word) => mine.has(word)).length;
    return (
      tags.reduce((sum, tag) => sum + Math.log(all.length / df.get(tag)!), 0) +
      (post.category && other.category === post.category ? 1.5 : 0) +
      shared / (mine.size + theirs.size - shared || 1)
    );
  };

  return all
    .filter((other) => other.id !== post.id && !(post.series && other.series === post.series))
    .map((other) => ({ other, score: score(other) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.other.publishedAt.localeCompare(a.other.publishedAt) ||
        (b.other.views ?? 0) - (a.other.views ?? 0),
    )
    .slice(0, n)
    .map(({ other }) => other);
}
