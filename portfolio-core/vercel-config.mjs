/**
 * Canonical `vercel.json` for every profile.
 *
 * Vercel has no include/extends mechanism, so each site keeps its own literal
 * `vercel.json` — but the files are identical by construction (same security
 * headers, same cron, same cache rules for every profile). This is the one
 * source of truth; `check-vercel-config.mjs` fails a site whose file drifted
 * from it, the same way `check-palette.mjs` guards the palette duplication.
 *
 * The one sanctioned way a site may differ is analytics. A profile that sets
 * `analytics: true` in its `profile.config.mjs` loads Google Analytics on
 * consent, which needs Google's hosts in the CSP. `buildVercelConfig` adds
 * exactly those hosts and nothing else; every other site calls it with no
 * argument and gets byte-for-byte the config it has always had, so the default
 * is unchanged and the drift check stays strict per variant.
 */

/* The only hosts analytics adds, isolated so the diff a reader audits is this
   list and nothing more. Google Tag Manager serves gtag.js; GA4 beacons go to
   the regional *.google-analytics.com collectors and to *.analytics.google.com. */
const ANALYTICS_SCRIPT_SRC = ' https://www.googletagmanager.com';
const ANALYTICS_IMG_SRC = ' https://www.googletagmanager.com https://*.google-analytics.com';
const ANALYTICS_CONNECT_SRC =
  ' https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com';

/** The Content-Security-Policy value, with Google's hosts only when analytics is on. */
function csp(analytics) {
  const ga = (base, extra) => `${base}${analytics ? extra : ''}`;
  return [
    "default-src 'self'",
    ga("script-src 'self'", ANALYTICS_SCRIPT_SRC),
    "style-src 'self' 'unsafe-inline'",
    "style-src-attr 'unsafe-inline'",
    ga("img-src 'self' data:", ANALYTICS_IMG_SRC),
    "font-src 'self'",
    ga("connect-src 'self'", ANALYTICS_CONNECT_SRC),
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "manifest-src 'self'",
    'upgrade-insecure-requests',
  ].join('; ');
}

/** Builds the canonical config. `analytics` opts a single site into GA's CSP hosts. */
export function buildVercelConfig({ analytics = false } = {}) {
  return {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    crons: [{ path: '/api/cron/backup', schedule: '0 3 * * 1' }],
    rewrites: [{ source: '/.well-known/security.txt', destination: '/security.txt' }],
    headers: [
    {
      source: '/(.*)',
      headers: [
        {
          key: 'Content-Security-Policy',
          value: csp(analytics),
        },
        { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        {
          key: 'Permissions-Policy',
          value:
            'accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(self), geolocation=(), gyroscope=(), interest-cohort=(), magnetometer=(), microphone=(), midi=(), payment=(), usb=()',
        },
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
        { key: 'X-DNS-Prefetch-Control', value: 'off' },
      ],
    },
    {
      source: '/(access|dashboard)',
      headers: [
        { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive, nosnippet' },
        { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, private' },
      ],
    },
    {
      source: '/api/(.*)',
      headers: [
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, private' },
        { key: 'Vary', value: 'Cookie' },
      ],
    },
    {
      source: '/_astro/(.*)',
      headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
    },
    ],
  };
}

/** The default every non-analytics site matches, byte for byte as before. */
export const sharedVercelConfig = buildVercelConfig();
