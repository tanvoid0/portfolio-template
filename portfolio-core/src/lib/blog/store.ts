/**
 * Reading and writing blog posts: Mongo documents, or one key on the dev file
 * store, the same two arms as `../records.ts`.
 *
 * A post has two faces. `draft` is what is being edited; `published` is the
 * rendered copy `publishPost` took of it, and the public reads see only that.
 *
 * View counts are not kept here: `../count.ts` already counts per path.
 *
 * ponytail: every call reads every post and every save replaces a whole one, so
 * two simultaneous saves lose one. There is one author and tens of posts; query
 * by id and add a version check if either stops being true.
 */

import { PV_COUNT } from '../count';
import { mongoConfigured } from '../mongo';
import { getStore, isMissingStoreOnVercel, KEYS } from '../store';
import { renderMarkdown } from './render';
import type { Post, PostDraft, PublicPost } from './types';

const THREAD_CAP = 40;

const model = () => import('../../models/post');

export async function listPosts(): Promise<Post[]> {
  if (mongoConfigured()) return await (await model()).readPosts();
  return (await getStore().get<Post[]>(KEYS.posts)) ?? [];
}

export async function getPost(id: string): Promise<Post | null> {
  return (await listPosts()).find((post) => post.id === id) ?? null;
}

async function put(post: Post): Promise<Post> {
  if (mongoConfigured()) await (await model()).writePost(post);
  else await getStore().set(KEYS.posts, [...(await listPosts()).filter((p) => p.id !== post.id), post]);
  return post;
}

/** Writes a post back exactly as it was exported. */
export const restorePost = put;

export async function deletePost(id: string): Promise<void> {
  if (mongoConfigured()) return await (await model()).deletePost(id);
  const rest = (await listPosts()).filter((post) => post.id !== id);
  await getStore().set(KEYS.posts, rest);
}

/** Short enough for `/blog/<slug>` to pass `publicPath`, or its views are never counted. */
async function freeSlug(slug: string, id: string): Promise<string> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 80) {
    throw new Error('A slug is lowercase letters, digits and single hyphens, 80 characters at most.');
  }
  if ((await listPosts()).some((post) => post.slug === slug && post.id !== id)) {
    throw new Error(`The slug "${slug}" is already taken.`);
  }
  return slug;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A draft arrives from a client or a model, so it is rebuilt field by field. */
function cleanDraft(input: Partial<PostDraft>): PostDraft {
  const { cover, part } = input;
  return {
    title: text(input.title),
    description: text(input.description),
    markdown: typeof input.markdown === 'string' ? input.markdown : '',
    category: text(input.category),
    tags: [...new Set((Array.isArray(input.tags) ? input.tags : []).map(text).filter(Boolean))],
    ...(text(input.series) ? { series: text(input.series) } : {}),
    ...(Number.isInteger(part) ? { part } : {}),
    ...(text(cover?.mediaId) ? { cover: { mediaId: text(cover?.mediaId), alt: text(cover?.alt) } } : {}),
    ...(text(input.seoTitle) ? { seoTitle: text(input.seoTitle) } : {}),
  };
}

export interface PostInput {
  slug?: string;
  /** Merged over the stored draft, so a caller sends only what changed. */
  draft?: Partial<PostDraft>;
  source?: Post['source'];
  thread?: Post['thread'];
}

export async function createPost(input: PostInput & { slug: string }): Promise<Post> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  return await put({
    id,
    slug: await freeSlug(input.slug, id),
    createdAt: now,
    updatedAt: now,
    draft: cleanDraft(input.draft ?? {}),
    source: input.source ?? { mode: 'manual', input: '' },
    thread: (input.thread ?? []).slice(-THREAD_CAP),
  });
}

async function existing(id: string): Promise<Post> {
  const post = await getPost(id);
  if (!post) throw new Error('No such post.');
  return post;
}

/** Saves the editing side only. What the public reads does not move. */
export async function savePost(id: string, input: PostInput): Promise<Post> {
  const post = await existing(id);
  let { slug } = post;
  if (input.slug !== undefined && input.slug !== slug) {
    if (post.firstPublishedAt) throw new Error('The slug cannot change once a post has been published.');
    slug = await freeSlug(input.slug, id);
  }
  return await put({
    ...post,
    slug,
    updatedAt: new Date().toISOString(),
    draft: cleanDraft({ ...post.draft, ...input.draft }),
    source: input.source ?? post.source,
    thread: (input.thread ?? post.thread).slice(-THREAD_CAP),
  });
}

/** Records a follow-up exchange without counting as an edit: the draft and `updatedAt` stay put. */
export async function appendThread(id: string, entries: Post['thread']): Promise<Post> {
  const post = await existing(id);
  return await put({ ...post, thread: [...post.thread, ...entries].slice(-THREAD_CAP) });
}

export async function publishPost(id: string): Promise<Post> {
  const post = await existing(id);
  const { draft } = post;
  if (!draft.title || !draft.description || !draft.markdown.trim()) {
    throw new Error('A title, a description and a body are needed to publish.');
  }
  const now = new Date().toISOString();
  const firstPublishedAt = post.firstPublishedAt ?? now;
  return await put({
    ...post,
    updatedAt: now,
    firstPublishedAt,
    published: { ...draft, ...(await renderMarkdown(draft.markdown)), publishedAt: firstPublishedAt, updatedAt: now },
  });
}

export async function unpublishPost(id: string): Promise<Post> {
  const { published, ...post } = await existing(id);
  return await put({ ...post, updatedAt: new Date().toISOString() });
}

export const viewCount = async (slug: string): Promise<number> =>
  (await getStore().get<number>(`${PV_COUNT}/blog/${slug}`)) ?? 0;

/** Every published post, newest first. */
export async function publicPosts(): Promise<PublicPost[]> {
  /* A site put online without a database has no posts. Every page asks (the
     menu does), so throwing here failed the whole build. */
  if (isMissingStoreOnVercel()) return [];
  const live = (await listPosts()).flatMap(({ id, slug, published }) => (published ? [{ id, slug, ...published }] : []));
  const counted = await Promise.all(live.map(async (post) => ({ ...post, views: await viewCount(post.slug) })));
  return counted.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

export async function publicPost(slug: string): Promise<PublicPost | null> {
  return (await publicPosts()).find((post) => post.slug === slug) ?? null;
}
