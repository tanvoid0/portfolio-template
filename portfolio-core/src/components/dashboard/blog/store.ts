/**
 * The post editor's state, as signals. `form` is what is on screen, `saved` what
 * the server last took: the difference between them is what leaving would lose.
 */

import { computed, signal } from '@preact/signals';
import type { Post, PostDraft, PostKind, PostPlan, Revisable, WrittenDraft } from '@lib/blog/types';
import type { ImageSource } from '@lib/blog/images';
import { slugify } from '@lib/blog/status';
import { api, ask, toast } from '@core/scripts/shell';

export interface Form {
  slug: string;
  title: string;
  description: string;
  markdown: string;
  category: string;
  /** As typed, comma separated. */
  tags: string;
  series: string;
  part: string;
  seoTitle: string;
  cover: { mediaId: string; alt: string; url: string } | null;
}

const blank: Form = {
  slug: '',
  title: '',
  description: '',
  markdown: '',
  category: '',
  tags: '',
  series: '',
  part: '',
  seoTitle: '',
  cover: null,
};

const API = '/api/admin/blog';

export const post = signal<Post | null>(null);
export const views = signal(0);
export const form = signal<Form>(blank);
export const loaded = signal(false);
const saved = signal(JSON.stringify(blank));
export const dirty = computed(() => JSON.stringify(form.value) !== saved.value);

/** What the writer produced that the next save has to carry. A saved post's thread is stored as it happens. */
const pending = signal<Partial<Pick<Post, 'source' | 'thread'>>>({});
export const thread = computed(() => pending.value.thread ?? post.value?.thread ?? []);

export const edit = (change: Partial<Form>): void => {
  form.value = { ...form.value, ...change };
};

/** The slug follows the title until somebody types their own, or the post has been published. */
export function retitle(title: string): void {
  const follows = !post.value?.firstPublishedAt && form.value.slug === slugify(form.value.title);
  edit({ title, ...(follows ? { slug: slugify(title) } : {}) });
}

/** Every key is sent, empty ones too: the server merges, so a key left out would keep its old value. */
const draftOf = ({ title, description, markdown, category, tags, series, part, seoTitle, cover }: Form) => ({
  title,
  description,
  markdown,
  category,
  tags: tags.split(','),
  series,
  part: part.trim() ? Number(part) : null,
  seoTitle,
  cover: cover && { mediaId: cover.mediaId, alt: cover.alt },
});

/** Reads `?id=` once. A sign-in after an expired session runs this again, and must not undo what is typed. */
export async function load(): Promise<void> {
  if (loaded.value) return;
  const id = new URLSearchParams(location.search).get('id');
  if (id) {
    const reply = await api(`${API}?id=${encodeURIComponent(id)}`);
    const draft: PostDraft = reply.post.draft;
    form.value = {
      ...blank,
      ...draft,
      slug: reply.post.slug,
      tags: draft.tags.join(', '),
      series: draft.series ?? '',
      part: draft.part?.toString() ?? '',
      seoTitle: draft.seoTitle ?? '',
      cover: draft.cover ? { ...draft.cover, url: reply.coverUrl ?? '' } : null,
    };
    saved.value = JSON.stringify(form.value);
    post.value = reply.post;
    views.value = reply.views;
  }
  loaded.value = true;
}

/* One save at a time: a second one before the first has an id would create a second post. */
let saving: Promise<unknown> = Promise.resolve();
export function save(): Promise<Post> {
  const next = saving.then(put, put);
  saving = next.catch(() => {});
  return next;
}

async function put(): Promise<Post> {
  const sent = form.value;
  const current = post.value;
  const authored = pending.value;
  const reply = await api(API, {
    method: 'PUT',
    body: JSON.stringify({
      ...(current ? { id: current.id } : {}),
      ...(current?.firstPublishedAt ? {} : { slug: sent.slug }),
      draft: draftOf(sent),
      ...authored,
    }),
  });
  post.value = reply.post;
  pending.value = {};
  saved.value = JSON.stringify(sent);
  if (!current) history.replaceState(null, '', `?id=${reply.post.id}`);
  return reply.post;
}

/** What to say about the cached pages after a change to what is public. */
const refreshed = (reply: { revalidated?: boolean; failed?: string[] }): string => {
  if (reply.revalidated) return 'The public pages are refreshed.';
  const which = reply.failed?.length ? ` (${reply.failed.join(', ')} did not refresh)` : '';
  return `Cached pages catch up within the hour${which}.`;
};

export async function publish(): Promise<void> {
  // Saved on its own first, so a refused publish still leaves the work stored.
  const { id } = await save();
  const reply = await api(`${API}?publish=1`, { method: 'PUT', body: JSON.stringify({ id }) });
  post.value = reply.post;
  toast(`Published. ${refreshed(reply)}`);
}

export async function unpublish(): Promise<void> {
  if (!(await ask('Take this post off the public blog? The draft is kept.', 'Unpublish'))) return;
  const reply = await api(`${API}?publish=1`, {
    method: 'PUT',
    body: JSON.stringify({ id: post.value!.id, unpublish: true }),
  });
  post.value = reply.post;
  toast(`Unpublished. ${refreshed(reply)}`);
}

export async function remove(): Promise<void> {
  if (!(await ask('Delete this post for good? This cannot be undone.', 'Delete'))) return;
  await api(`${API}?id=${encodeURIComponent(post.value!.id)}`, { method: 'DELETE' });
  // Nothing left to lose, so leaving must not ask.
  saved.value = JSON.stringify(form.value);
  location.href = '/dashboard/blog';
}

export const preview = async (markdown: string): Promise<string> =>
  (await api(`${API}?preview=1`, { method: 'PUT', body: JSON.stringify({ markdown }) })).html;

/* The writer. What it returns lands in the form, unsaved: saving and publishing stay the owner's. */

const model = (body: Record<string, unknown>): Promise<any> => api(API, { method: 'POST', body: JSON.stringify(body) });

export const makePlan = async (topic: string, kind: PostKind): Promise<PostPlan> =>
  (await model({ action: 'plan', topic, kind })).plan;

/** Fills the body, and whatever the owner has left empty. Answers with the links that could not be read. */
export async function writeDraft(request: {
  kind: PostKind;
  topic: string;
  material?: string;
  links?: string;
  plan?: PostPlan;
}): Promise<{ url: string; error: string }[]> {
  const reply = await model({ action: 'draft', ...request });
  const made: WrittenDraft = reply.draft;
  const now = form.value;
  edit({
    markdown: made.markdown,
    title: now.title || made.title,
    slug: now.slug || made.slug,
    description: now.description || made.description,
    category: now.category || made.category,
    tags: now.tags || made.tags.join(', '),
    seoTitle: now.seoTitle || made.seoTitle,
  });
  pending.value = { ...pending.value, source: reply.source };
  return reply.failed;
}

export const revisable = ({ title, description, markdown, category, tags, seoTitle }: Form): Revisable => ({
  title,
  description,
  markdown,
  category,
  tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
  seoTitle,
});

export async function revise(instruction: string): Promise<{ draft: Revisable; reply: string }> {
  const current = post.value;
  const reply = await model({
    action: 'revise',
    ...(current ? { id: current.id } : {}),
    draft: revisable(form.value),
    instruction,
  });
  const next = [...thread.value, ...reply.entries];
  // A save may have landed while the model was writing, so the post is read again.
  if (current) post.value = { ...post.value!, thread: next };
  else pending.value = { ...pending.value, thread: next };
  return reply;
}

export const imageSources = async (): Promise<ImageSource[]> => (await api(`${API}?images=1`)).sources;

export const generateImage = async (source: string, prompt: string): Promise<string> =>
  (await model({ action: 'image', source, prompt })).dataUrl;
