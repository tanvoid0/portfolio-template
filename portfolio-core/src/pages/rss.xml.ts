/** The blog's RSS 2.0 feed. A blog route: injected only where the profile sets `blog`. */
import type { APIRoute } from 'astro';
import { publicPosts } from '../lib/blog/store';
import { xml, xmlResponse } from '../lib/blog/seo';
import { publishedProfile } from '../lib/content';

export const prerender = false;

export const GET: APIRoute = async ({ site }) => {
  const [profile, posts] = await Promise.all([publishedProfile(), publicPosts()]);
  const url = (path: string) => xml(new URL(path, site).href);
  const items = posts.map(
    (post) => `    <item>
      <title>${xml(post.title)}</title>
      <link>${url(`/blog/${post.slug}`)}</link>
      <guid>${url(`/blog/${post.slug}`)}</guid>
      <pubDate>${new Date(post.publishedAt).toUTCString()}</pubDate>
      <description>${xml(post.description)}</description>
${[post.category, ...post.tags]
  .filter(Boolean)
  .map((term) => `      <category>${xml(term)}</category>\n`)
  .join('')}    </item>`,
  );

  return xmlResponse(
    `<rss version="2.0">
  <channel>
    <title>${xml(`${profile.name}, blog`)}</title>
    <link>${url('/blog')}</link>
    <description>${xml(`Posts by ${profile.name}`)}</description>
${items.join('\n')}
  </channel>
</rss>`,
    'application/rss+xml',
  );
};
