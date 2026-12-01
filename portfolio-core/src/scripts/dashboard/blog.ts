/** The blog list: read once, then narrowed in the browser. */

import { boot } from '../../components/dashboard/boot';
import { POST_STATES, postState } from '../../lib/blog/status';
import { badge } from '../../ui/badge';
import { empty } from '../../ui/empty';
import { $, ago, api, el } from '../shell';

interface Row {
  id: string;
  slug: string;
  title: string;
  category: string;
  tags: string[];
  updatedAt: string;
  live: boolean;
  pending: boolean;
  views: number;
}

export function initBlogList(): void {
  const search = $<HTMLInputElement>('[data-post-search]');
  const status = $<HTMLSelectElement>('[data-post-status]');
  const category = $<HTMLSelectElement>('[data-post-category]');
  let posts: Row[] = [];

  function item(post: Row): HTMLElement {
    const state = POST_STATES[postState(post.live, post.pending)];
    return el(
      'li',
      { class: 'bg-hull' },
      el(
        'a',
        { href: `/dashboard/blog/edit?id=${encodeURIComponent(post.id)}`, class: 'block p-4 hover:bg-hull-2' },
        el(
          'span',
          { class: 'flex flex-wrap items-center justify-between gap-2' },
          el('span', { class: 'min-w-0 font-600 text-ink wrap-anywhere' }, post.title || post.slug),
          el('span', { class: badge({ tone: state.tone }) }, state.label),
        ),
        el(
          'span',
          { class: 'mt-1 flex flex-wrap gap-x-4 text-sm tabular-nums text-ink-dim wrap-anywhere' },
          el('span', {}, `${post.views} view${post.views === 1 ? '' : 's'}`),
          el('span', {}, `Saved ${ago(post.updatedAt)}`),
          post.category && el('span', {}, post.category),
          post.tags.length > 0 && el('span', {}, post.tags.map((tag) => `#${tag}`).join(' ')),
        ),
      ),
    );
  }

  function draw(): void {
    const needle = search.value.trim().toLowerCase();
    const shown = posts.filter(
      (post) =>
        (!status.value || postState(post.live, post.pending) === status.value) &&
        (!category.value || post.category === category.value) &&
        `${post.title} ${post.slug} ${post.tags.join(' ')}`.toLowerCase().includes(needle),
    );
    const none = posts.length ? 'No post matches.' : 'No posts yet. Start one with New post.';
    $('[data-post-list]').replaceChildren(...(shown.length ? shown.map(item) : [el('li', { class: empty }, none)]));
  }

  for (const control of [search, status, category]) control.addEventListener('input', draw);

  boot(async () => {
    posts = (await api('/api/admin/blog')).posts;
    const names = [...new Set(posts.map((post) => post.category).filter(Boolean))].sort();
    category.replaceChildren(category.options[0]!, ...names.map((name) => el('option', { value: name }, name)));
    draw();
  });
}
