import type { APIRoute } from 'astro';

/**
 * Generated rather than static so the sitemap line always points at the
 * canonical host — a custom domain would leave a hardcoded URL stale.
 */
export const GET: APIRoute = ({ site }) =>
  new Response(
    `# Public profile, crawl it freely.
User-agent: *
Allow: /

# Private surfaces. These are also served with \`X-Robots-Tag: noindex\` and a
# noindex meta tag, so this is defence in depth rather than the only control.
Disallow: /access
Disallow: /r/
Disallow: /dashboard
Disallow: /api/

Sitemap: ${new URL('sitemap-index.xml', site).href}
`,
    { headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
  );
