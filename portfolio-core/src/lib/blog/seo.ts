/**
 * Head values and JSON-LD for the blog, in the shape the site's layout takes:
 * `title`, `description`, `ogType`, `schema`.
 */

import type { PublicPost } from './types';

export interface SeoSite {
  /** The canonical origin, `Astro.site`. */
  siteUrl: string;
  /** The person's name, from the record. */
  author: string;
}

const url = (path: string, { siteUrl }: SeoSite): string => new URL(path, siteUrl).href;

/** Text for the feeds: markup characters escaped, control characters XML refuses dropped. */
export const xml = (value: string): string =>
  value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const xmlResponse = (body: string, type: string): Response =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${body}\n`, {
    headers: { 'Content-Type': `${type}; charset=utf-8` },
  });

const person = (site: SeoSite) => ({ '@type': 'Person', name: site.author, url: url('/', site) });

const crumbs = (trail: [name: string, path: string][], site: SeoSite) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: trail.map(([name, path], i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name,
    item: url(path, site),
  })),
});

/** `image` is the cover's address, once the caller can resolve a `mediaId` to one. */
export function postSeo(post: PublicPost, site: SeoSite, image?: string) {
  const page = url(`/blog/${post.slug}`, site);
  return {
    title: post.seoTitle || `${post.title} | ${site.author}`,
    description: post.description,
    ogType: 'article',
    schema: [
      {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: post.title,
        description: post.description,
        url: page,
        mainEntityOfPage: page,
        datePublished: post.publishedAt,
        dateModified: post.updatedAt,
        author: person(site),
        wordCount: post.wordCount,
        ...(post.category ? { articleSection: post.category } : {}),
        ...(post.tags.length ? { keywords: post.tags.join(', ') } : {}),
        ...(image ? { image: url(image, site) } : {}),
      },
      crumbs(
        [
          ['Home', '/'],
          ['Blog', '/blog'],
          [post.title, `/blog/${post.slug}`],
        ],
        site,
      ),
    ],
  };
}

/** The index. Its title and description are page copy, so the caller supplies them. */
export function blogSeo(posts: PublicPost[], site: SeoSite, copy: { title: string; description: string }) {
  return {
    ...copy,
    ogType: 'website',
    schema: [
      {
        '@context': 'https://schema.org',
        '@type': 'Blog',
        name: copy.title,
        url: url('/blog', site),
        author: person(site),
      },
      {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        itemListElement: posts.map((post, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: post.title,
          url: url(`/blog/${post.slug}`, site),
        })),
      },
    ],
  };
}
