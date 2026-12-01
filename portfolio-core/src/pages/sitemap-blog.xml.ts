/**
 * Posts are not known at build time, so they have a sitemap of their own, which
 * the built `sitemap-index.xml` points at.
 */
import type { APIRoute } from 'astro';
import { publicPosts } from '../lib/blog/store';
import { xml, xmlResponse } from '../lib/blog/seo';

export const prerender = false;

export const GET: APIRoute = async ({ site }) => {
  const entry = (path: string, modified?: string) =>
    `  <url><loc>${xml(new URL(path, site).href)}</loc>${modified ? `<lastmod>${xml(modified)}</lastmod>` : ''}</url>`;
  const posts = await publicPosts();
  return xmlResponse(
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[entry('/blog'), ...posts.map((post) => entry(`/blog/${post.slug}`, post.updatedAt))].join('\n')}
</urlset>`,
    'application/xml',
  );
};
