/**
 * The three model calls behind writing a post: `plan`, `draft` and `revise`.
 * None of them saves a draft or publishes. Each is one `callModel`, so each has
 * that call's ceiling to itself, and a failed one changes nothing.
 */

import * as theme from '@profile/theme';
import { baseLocale } from '@profile/data/locales';
import { getSiteContent } from '../content';
import { fetchPage } from '../fetch-page';
import { ts } from '../i18n';
import { callModel } from '../llm';
import { coerceDraft, coercePlan, coerceRevision, draftPrompt, kindOf, planPrompt, revisePrompt, type Context } from './prompts';
import { appendThread, getPost, listPosts } from './store';
import type { Post, Revisable } from './types';

const MAX_LINKS = 5;
const LINK_TEXT = 8_000;
const MAX_MATERIAL = 30_000;
const MAX_BODY = 60_000;

/** The caller's mistake rather than the model's, so the route answers 4xx. */
export class BadRequest extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const input = (value: unknown, cap: number): string => (typeof value === 'string' ? value.trim().slice(0, cap) : '');

/** Public content only: nothing of the private record reaches the writer. */
async function context(kind: unknown): Promise<Context & { posts: Post[] }> {
  const [content, posts] = await Promise.all([getSiteContent(), listPosts()]);
  const say = (value: unknown) => ts(value as never, baseLocale);
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
  const { projects = [] } = content as { projects?: { name: string; tagline?: unknown; stack?: string[] }[] };
  return {
    kind: kindOf(kind),
    record: {
      name: say(content.profile.name),
      ...theme.prompts.evidence(content),
      projects: projects.map((p) => ({ name: p.name, summary: say(p.tagline), stack: p.stack })),
    },
    categories: unique(posts.map((post) => post.draft.category)),
    tags: unique(posts.flatMap((post) => post.draft.tags)),
    posts,
  };
}

/** The suggested slug, numbered when another post already has it. */
export function free(slug: string, posts: Pick<Post, 'slug'>[]): string {
  const taken = new Set(posts.map((post) => post.slug));
  let next = slug;
  for (let n = 2; taken.has(next); n++) next = `${slug.slice(0, 76).replace(/-$/, '')}-${n}`;
  return next;
}

export async function plan(request: { topic?: unknown; kind?: unknown }) {
  const topic = input(request.topic, 2_000);
  if (!topic) throw new BadRequest('Give a topic.');
  const known = await context(request.kind);
  const made = coercePlan(await callModel(planPrompt(known, topic), 4_096));
  return { plan: { ...made, slug: free(made.slug, known.posts) } };
}

export async function draft(request: { topic?: unknown; kind?: unknown; material?: unknown; links?: unknown; plan?: unknown }) {
  const topic = input(request.topic, 2_000);
  const material = input(request.material, MAX_MATERIAL);
  const agreed = request.plan ? coercePlan(request.plan) : undefined;
  const links = [...new Set(input(request.links, 4_000).split(/\s+/).filter(Boolean))];
  if (links.length > MAX_LINKS) throw new BadRequest(`At most ${MAX_LINKS} links at a time.`);
  if (!topic && !material && !agreed && !links.length) throw new BadRequest('Give a topic, notes or a link.');

  const pages: { source: string; text: string }[] = [];
  const failed: { url: string; error: string }[] = [];
  await Promise.all(
    links.map((url) =>
      fetchPage(url, LINK_TEXT).then(
        (page) => (page.text ? pages.push(page) : failed.push({ url, error: 'The page had no text.' })),
        (error: Error) => failed.push({ url, error: error.message }),
      ),
    ),
  );
  if (!topic && !material && !agreed && !pages.length) {
    throw new BadRequest(`No link could be read. ${failed.map((f) => f.error).join(' ')}`, 422);
  }

  const known = await context(request.kind);
  const prompt = draftPrompt(known, { topic, plan: agreed, material, pages });
  // Thinking is off: a whole post has to land inside one call's ceiling.
  const written = coerceDraft(await callModel(prompt, 8_192, false), agreed);
  const mode: Post['source']['mode'] = material || links.length ? 'material' : 'topic';
  return {
    draft: { ...written, slug: free(written.slug, known.posts) },
    failed,
    source: { mode, input: [topic, material, links.join('\n')].filter(Boolean).join('\n\n').slice(0, MAX_MATERIAL) },
  };
}

export async function revise(request: { id?: unknown; kind?: unknown; draft?: unknown; instruction?: unknown }) {
  const instruction = input(request.instruction, 4_000);
  const given = (request.draft ?? {}) as Partial<Revisable>;
  const before: Revisable = {
    title: input(given.title, 300),
    description: input(given.description, 1_000),
    category: input(given.category, 100),
    seoTitle: input(given.seoTitle, 300),
    tags: (Array.isArray(given.tags) ? given.tags : []).map((tag) => input(tag, 60)).filter(Boolean),
    markdown: typeof given.markdown === 'string' ? given.markdown : '',
  };
  if (!instruction) throw new BadRequest('Say what to change.');
  if (!before.markdown.trim()) throw new BadRequest('There is no body to change yet.');
  if (before.markdown.length > MAX_BODY) throw new BadRequest('This post is too long to revise in one call.');

  const id = input(request.id, 100);
  const post = id ? await getPost(id) : null;
  if (id && !post) throw new BadRequest('No such post.', 404);

  const asked = (post?.thread ?? []).filter((entry) => entry.role === 'owner').slice(-5);
  const prompt = revisePrompt(await context(request.kind), before, instruction, asked.map((entry) => entry.text));
  const revised = coerceRevision(await callModel(prompt, 8_192, false), before);

  const at = new Date().toISOString();
  const entries = [
    { role: 'owner', text: instruction, at },
    { role: 'ai', text: revised.reply.slice(0, 1_000), at },
  ];
  // Only the exchange is stored. The revision waits for the owner to accept and save it.
  if (post) await appendThread(post.id, entries);
  return { ...revised, entries };
}
