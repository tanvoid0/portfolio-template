import settings from '@instance/settings.json' with { type: 'json' };
import type { APIRoute } from 'astro';
import {
  GEMINI_API_KEY,
  GOOGLE_TRANSLATE_API_KEY,
  PUBLIC_SITE_URL,
  VERCEL_DEPLOY_HOOK_URL,
} from 'astro:env/server';
import { json } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { listTokens, readAccessLog, type AccessToken, type AccessLogEntry } from '../../../lib/tokens';
import { readApplications, readPrivateRecord, readPublicContent } from '../../../lib/records';
import { LLM_HINT, upstream, upstreamReachable } from '../../../lib/llm';
import { getStore, hasPersistentStore, isMissingStoreOnVercel } from '../../../lib/store';
import { DL_COUNT } from '../../../lib/downloads';
import { PV_COUNT } from '../../../lib/count';
import { mailConfigured } from '../../../lib/mail';
import { isLocalised } from '../../../lib/i18n';
import type { PrivateData } from '@profile/data/private-default';
import type { SiteContent } from '@profile/data/types';
import * as theme from '@profile/theme';
import { APPLICATION_STATUSES, GHOSTED_DAYS, WEEKLY_SEND_TARGET, type Application } from '../../../lib/documents';

export const prerender = false;

/**
 * Read-only situational awareness for the owner.
 *
 * Everything here is DERIVED from data the app already stores, plus one live
 * fetch of the published homepage. Nothing new is tracked and no visitor is
 * profiled — the numbers come from the same access log the log tab shows.
 *
 * The SEO section deliberately checks the *published* site rather than the
 * source, because the published HTML is the only thing a crawler ever sees.
 */

const DAY = 86_400_000;
const SPARK_DAYS = 30;
/** Enough lead time to re-sit an exam or renew a certificate. */
const EXPIRY_HORIZON_DAYS = 90;
/** A link nobody has opened after this long is probably dead in an inbox. */
const STALE_LINK_DAYS = 14;

type Level = 'ok' | 'warn' | 'fail';

interface Check {
  id: string;
  label: string;
  status: Level;
  detail: string;
  /** What to do about it, when there is no safe way to do it automatically. */
  hint?: string;
  /** The page the hint sends you to, when it is one click away. */
  hintUrl?: string;
  /** Present only when `/api/admin/fix` can put this right on its own. */
  fix?: { action: string; label: string };
}

const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Descending count, capped. Used for the country and client breakdowns. */
function topCounts(values: string[], limit = 6): { name: string; count: number }[] {
  const tally = new Map<string, number>();
  for (const value of values) {
    const key = value?.trim() || 'unknown';
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  return [...tally]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Counters under one prefix, largest first: downloads per file, views per page. */
async function readCounts(prefix: string, label: (rest: string) => string): Promise<{ name: string; count: number }[]> {
  const store = getStore();
  const keys = await store.keys(prefix);
  const rows = await Promise.all(
    keys.map(async (key) => {
      const name = label(key.slice(prefix.length));
      return { name, count: Number(await store.get<number>(key)) || 0 };
    }),
  );
  return rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/* -------------------------------------------------------------------------- */
/* access links                                                                */
/* -------------------------------------------------------------------------- */

type TokenState = 'active' | 'revoked' | 'expired' | 'exhausted';

function tokenState(token: AccessToken, now: number): TokenState {
  if (token.revokedAt) return 'revoked';
  if (token.expiresAt && new Date(token.expiresAt).getTime() < now) return 'expired';
  if (token.maxViews !== null && token.views >= token.maxViews) return 'exhausted';
  return 'active';
}

export function summariseTokens(tokens: AccessToken[], now: number) {
  const states = tokens.map((t) => tokenState(t, now));
  const active = tokens.filter((_, i) => states[i] === 'active');

  const expiringSoon = active
    .filter((t) => t.expiresAt && new Date(t.expiresAt).getTime() - now < 7 * DAY)
    .map((t) => ({ id: t.id, label: t.label, expiresAt: t.expiresAt }));

  // Issued a while ago, still valid, never opened — worth chasing or revoking.
  const neverOpened = active
    .filter((t) => t.views === 0 && now - new Date(t.createdAt).getTime() > STALE_LINK_DAYS * DAY)
    .map((t) => ({ id: t.id, label: t.label, createdAt: t.createdAt }));

  return {
    total: tokens.length,
    active: states.filter((s) => s === 'active').length,
    revoked: states.filter((s) => s === 'revoked').length,
    expired: states.filter((s) => s === 'expired').length,
    exhausted: states.filter((s) => s === 'exhausted').length,
    totalViews: tokens.reduce((sum, t) => sum + t.views, 0),
    opened: tokens.filter((t) => t.views > 0).length,
    emailVerified: tokens.filter((t) => t.requireEmail).length,
    lastIssuedAt: tokens[0]?.createdAt ?? null,
    lastOpenedAt:
      tokens
        .map((t) => t.lastSeenAt)
        .filter((v): v is string => Boolean(v))
        .sort()
        .pop() ?? null,
    expiringSoon,
    neverOpened,
    /** Which parts of the record are actually being released, across all links. */
    scopeUsage: topCounts(tokens.flatMap((t) => t.scopes), 10),
  };
}

/* -------------------------------------------------------------------------- */
/* access log                                                                  */
/* -------------------------------------------------------------------------- */

export function summariseLog(entries: AccessLogEntry[], now: number) {
  const since = (days: number) => entries.filter((e) => now - new Date(e.at).getTime() < days * DAY);

  const last7 = since(7);
  const last30 = since(30);

  // One bucket per day so the client can draw a bar strip without any date maths.
  const buckets = new Map<string, { granted: number; denied: number }>();
  for (let i = SPARK_DAYS - 1; i >= 0; i--) {
    buckets.set(dayKey(now - i * DAY), { granted: 0, denied: 0 });
  }
  for (const entry of last30) {
    const bucket = buckets.get(dayKey(new Date(entry.at).getTime()));
    if (!bucket) continue;
    if (entry.outcome === 'granted') bucket.granted += 1;
    else bucket.denied += 1;
  }

  const granted = entries.filter((e) => e.outcome === 'granted');

  return {
    total: entries.length,
    granted7: last7.filter((e) => e.outcome === 'granted').length,
    granted30: last30.filter((e) => e.outcome === 'granted').length,
    denied7: last7.filter((e) => e.outcome !== 'granted').length,
    /** An unknown code is someone trying a link that was never issued. */
    unknown7: last7.filter((e) => e.outcome === 'unknown').length,
    outcomes: topCounts(entries.map((e) => e.outcome), 8),
    countries: topCounts(granted.map((e) => e.country), 6),
    clients: topCounts(granted.map((e) => e.agent), 6),
    /** Distinct agencies that have actually opened something. */
    distinctOpeners: new Set(granted.map((e) => e.tokenId)).size,
    daily: [...buckets].map(([date, counts]) => ({ date, ...counts })),
    oldestAt: entries.at(-1)?.at ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/* the record itself                                                           */
/* -------------------------------------------------------------------------- */

/**
 * A seed file marks every value you must replace with a placeholder. Both
 * styles in use count: `[enter this in the dashboard]` and the em-dash form
 * `— enter this in the dashboard —`. Missing the second would have the
 * completeness meter report an untouched field as filled in.
 */
const isPlaceholder = (value: unknown): boolean =>
  typeof value !== 'string' || value.trim() === '' || /^[[—]/.test(value.trim());

/**
 * How many were sent this week against the target, and how many sent
 * applications have gone quiet. The week starts Monday 00:00 UTC. Ghosted is
 * derived: still `applied` and `appliedAt` at least GHOSTED_DAYS old.
 */
export function pace(apps: Application[], now: number) {
  const d = new Date(now);
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const sentAt = (a: Application) => (a.appliedAt ? Date.parse(a.appliedAt) : NaN);
  return {
    // appliedAt survives an undo back to draft or hold, so those are not sent.
    sentThisWeek: apps.filter((a) => sentAt(a) >= monday && !['draft', 'hold'].includes(a.status ?? 'draft')).length,
    target: WEEKLY_SEND_TARGET,
    /* Rows marked applied before `appliedAt` existed fall back to `updatedAt`,
       which is never earlier than the send, so it can only ghost them later. */
    ghosted: apps.filter(
      (a) => a.status === 'applied' && now - (sentAt(a) || Date.parse(a.updatedAt ?? '')) >= GHOSTED_DAYS * 86_400_000,
    ).length,
  };
}

export function summariseRecord(priv: PrivateData | null, now: number) {
  if (!priv) {
    return { present: false, fields: 0, filled: 0, missing: [], stats: [], expiring: [], updatedAt: null };
  }

  const contact = priv.contact ?? ({} as PrivateData['contact']);
  const entries = Object.entries(contact);
  const missing = entries.filter(([, v]) => isPlaceholder(v)).map(([k]) => k);

  const expiring = (priv.documents ?? [])
    .filter((d) => d.expires && new Date(d.expires).getTime() - now < EXPIRY_HORIZON_DAYS * DAY)
    .map((d) => ({
      title: d.title,
      expires: d.expires,
      expired: new Date(d.expires!).getTime() < now,
    }))
    .sort((a, b) => String(a.expires).localeCompare(String(b.expires)));

  return {
    present: true,
    fields: entries.length,
    filled: entries.length - missing.length,
    missing,
    // What is worth counting is the profile's business, so it comes from the
    // profile, the same way the content counts below do.
    stats: theme.overview.recordStats(priv),
    expiring,
    updatedAt: priv.updatedAt ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/* published site — the only thing a crawler sees                              */
/* -------------------------------------------------------------------------- */

/** Bounded fetch: a slow or unreachable site must not hang the dashboard. */
async function probe(url: string, method: 'GET' | 'HEAD' = 'GET'): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    return await fetch(url, { method, signal: controller.signal, cache: 'no-store', redirect: 'follow' });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Attribute order is not guaranteed, so match the tag first and the value second. */
export function metaContent(html: string, attr: 'name' | 'property', key: string): string {
  const tag = new RegExp(`<meta[^>]*${attr}=["']${key}["'][^>]*>`, 'i').exec(html)?.[0];
  if (!tag) return '';
  return /content=["']([^"']*)["']/i.exec(tag)?.[1] ?? '';
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * Search engines display and count the *decoded* text. Measuring the raw markup
 * would score `&amp;` as five characters, which both overstates the length and
 * makes a title containing an ampersand impossible to ever get under the limit.
 */
export function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[String(name).toLowerCase()] ?? match);
}

export function visibleWordCount(html: string): number {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ');
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Checks the live homepage plus the two files crawlers fetch before anything
 * else. Every check states the threshold it applied, so a warning is actionable
 * rather than a mystery.
 */
async function auditSeo(siteUrl: string, content: SiteContent, aiReady: boolean) {
  const checks: Check[] = [];
  const add = (id: string, label: string, status: Level, detail: string, hint?: string) =>
    checks.push({ id, label, status, detail, hint });

  /**
   * The title and the description are the only two SEO fields that live in the
   * editable content, so they are the only two a rewrite can put right. Adding
   * the button is conditional on the key: an action that always fails is worse
   * than no action at all.
   */
  const rewrite = (status: Level): Pick<Check, 'fix' | 'hint'> =>
    status === 'ok'
      ? {}
      : aiReady
        ? { fix: { action: 'seo-meta', label: 'Rewrite with AI' } }
        : {
            hint: `${LLM_HINT} Or edit profile.seoTitle and profile.seoDescription on the Public content tab.`,
          };

  const base = siteUrl.replace(/\/$/, '');
  const [home, robots, sitemap, og] = await Promise.all([
    probe(base),
    probe(`${base}/robots.txt`),
    probe(`${base}/sitemap-index.xml`, 'HEAD'),
    probe(`${base}/og.png`, 'HEAD'),
  ]);

  if (!home || !home.ok) {
    add(
      'reachable',
      'Homepage reachable',
      'fail',
      home ? `The homepage answered ${home.status}.` : 'No response. The site may not be deployed yet.',
    );
    return { url: base, reachable: false, checks, title: '', description: '', words: 0 };
  }

  add('reachable', 'Homepage reachable', 'ok', `Answered ${home.status} in one request.`);

  const html = await home.text();
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '');
  const description = decodeEntities(metaContent(html, 'name', 'description'));
  const words = visibleWordCount(html);

  // Google truncates around 60 characters; far shorter wastes the slot.
  const titleStatus: Level = title.length >= 30 && title.length <= 65 ? 'ok' : title ? 'warn' : 'fail';
  checks.push({
    id: 'title',
    label: 'Page title length',
    status: titleStatus,
    detail: title
      ? `${title.length} characters. Aim for 30–65 so it is not truncated in results.`
      : 'No <title> was found.',
    ...rewrite(titleStatus),
  });

  const descStatus: Level =
    description.length >= 70 && description.length <= 160 ? 'ok' : description ? 'warn' : 'fail';
  checks.push({
    id: 'description',
    label: 'Meta description length',
    status: descStatus,
    detail: description
      ? `${description.length} characters. Aim for 70–160.`
      : 'No meta description was found. Google will invent one from the page text.',
    ...rewrite(descStatus),
  });

  const canonical = /<link[^>]*rel=["']canonical["'][^>]*>/i.exec(html)?.[0] ?? '';
  const canonicalHref = /href=["']([^"']*)["']/i.exec(canonical)?.[1] ?? '';
  add(
    'canonical',
    'Canonical URL',
    canonicalHref.startsWith(base) ? 'ok' : canonicalHref ? 'warn' : 'fail',
    canonicalHref ? canonicalHref : 'No canonical link. Duplicate URLs can split your ranking.',
    canonicalHref.startsWith(base) ? undefined : 'Set siteUrl in instance/settings.json to the domain you want indexed, then publish.',
  );

  const robotsMeta = metaContent(html, 'name', 'robots');
  add(
    'indexable',
    'Homepage is indexable',
    /noindex/i.test(robotsMeta) ? 'fail' : 'ok',
    /noindex/i.test(robotsMeta)
      ? 'The homepage carries a noindex tag. It will be dropped from the index.'
      : robotsMeta || 'No robots meta tag, which means indexable by default.',
    /noindex/i.test(robotsMeta) ? 'Remove the `noindex` prop from the Base layout on src/pages/index.astro.' : undefined,
  );

  const h1Count = (html.match(/<h1[\s>]/gi) ?? []).length;
  add(
    'h1',
    'Single H1 heading',
    h1Count === 1 ? 'ok' : 'warn',
    h1Count === 0 ? 'No H1 on the page.' : `${h1Count} H1 headings found. Exactly one is the convention.`,
    h1Count === 1 ? undefined : 'Keep one <h1> in src/components/Hero.astro and demote the rest to <h2>.',
  );

  const ldBlocks = (html.match(/application\/ld\+json/gi) ?? []).length;
  add(
    'schema',
    'Structured data (JSON-LD)',
    ldBlocks > 0 ? 'ok' : 'warn',
    ldBlocks > 0
      ? `${ldBlocks} JSON-LD block${ldBlocks === 1 ? '' : 's'}. This is what puts your job title and employers into a knowledge panel.`
      : 'None found. Recruiters’ tooling reads this before it reads your prose.',
  );

  const imgs = html.match(/<img\b[^>]*>/gi) ?? [];
  const missingAlt = imgs.filter((tag) => !/\salt=/i.test(tag)).length;
  add(
    'alt',
    'Image alt text',
    missingAlt === 0 ? 'ok' : 'warn',
    imgs.length === 0
      ? 'No <img> tags on the homepage.'
      : `${imgs.length - missingAlt} of ${imgs.length} images have alt text.`,
    missingAlt === 0 ? undefined : 'Add an alt attribute to every <img> in src/components/.',
  );

  add(
    'depth',
    'Content depth',
    words >= 600 ? 'ok' : words >= 300 ? 'warn' : 'fail',
    `About ${words} words of visible text. Under 300 reads as a thin page.`,
    words >= 600 ? undefined : theme.overview.thinContentHint,
  );

  add(
    'og',
    'Link preview image',
    og?.ok ? 'ok' : 'warn',
    og?.ok
      ? 'og.png is being served. Links shared to LinkedIn or WhatsApp will show a card.'
      : 'og.png could not be fetched, so shared links will preview as plain text.',
    og?.ok ? undefined : 'Add a 1200x630 image at public/og.png and redeploy.',
  );

  add(
    'robots',
    'robots.txt',
    robots?.ok ? 'ok' : 'fail',
    robots?.ok ? 'Served, and it points at the sitemap.' : 'Not reachable.',
    robots?.ok ? undefined : 'src/pages/robots.txt.ts generates it, check the last deployment succeeded.',
  );

  add(
    'sitemap',
    'Sitemap',
    sitemap?.ok ? 'ok' : 'warn',
    sitemap?.ok ? 'sitemap-index.xml is being served.' : 'sitemap-index.xml was not reachable.',
    sitemap?.ok ? undefined : 'Generated at build time by @astrojs/sitemap, redeploy to produce it.',
  );

  // The published HTML is built from a snapshot of the content. If the stored
  // headline is missing from the live page, a save has not been published yet.
  //
  // The headline may be localised, and the published page carries every
  // language at once, so *any* variant appearing in the HTML proves the
  // snapshot is current.
  const headline = content.profile?.headline;
  const headlines = (isLocalised(headline) ? Object.values(headline) : [headline ?? ''])
    .map((value) => String(value).trim())
    .filter(Boolean);
  const name = content.profile?.name?.trim() ?? '';
  const liveMatchesDraft =
    Boolean(name) &&
    html.includes(name) &&
    (headlines.length === 0 || headlines.some((value) => html.includes(value)));

  return { url: base, reachable: true, checks, title, description, words, liveMatchesDraft };
}

/* -------------------------------------------------------------------------- */

export const GET: APIRoute = async ({ request, site }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const now = Date.now();

  const [tokens, log, priv, storedContent, apps, downloads, views] = await Promise.all([
    listTokens(),
    readAccessLog(),
    readPrivateRecord<PrivateData>(),
    readPublicContent<SiteContent>(),
    readApplications(),
    // `owner/repo/tag/file`, shown without the owner.
    readCounts(DL_COUNT, (rest) => rest.split('/').slice(1).join(' / ')),
    readCounts(PV_COUNT, (path) => path),
  ]);

  // The published site is built from the stored override when there is one.
  const { defaultContent } = await import('../../../lib/content');
  const content = storedContent ?? defaultContent;

  const pinnedUrl: string = PUBLIC_SITE_URL || settings.siteUrl;
  const siteUrl = pinnedUrl || site?.href || '';
  const llm = upstream();

  /* Configured and answering are two questions, and this row used to report the
     first in the words of the second. @see `upstreamReachable` */
  const reach = llm ? await upstreamReachable(llm) : { ok: false };
  const aiReady = llm !== null && reach.ok;
  const seo = siteUrl ? await auditSeo(siteUrl, content, aiReady) : null;

  const today =new Date(now).toISOString().slice(0, 10);
  const record = summariseRecord(priv, now);
  const access = summariseTokens(tokens, now);
  const activity = summariseLog(log, now);

  /* --- system health ---------------------------------------------------- */

  const health: Check[] = [
    {
      id: 'store',
      label: 'Persistent storage',
      status: isMissingStoreOnVercel() ? 'fail' : 'ok',
      detail: hasPersistentStore()
        ? 'Connected to MongoDB. Links and edits survive a deployment.'
        : isMissingStoreOnVercel()
          ? 'No database binding. Data is in a temporary file and will be lost on the next deploy.'
          : 'Using the local dev file store. Set DATABASE_URI before deploying to Vercel.',
      hint: isMissingStoreOnVercel()
        ? 'Set DATABASE_URI to a MongoDB connection string.'
        : undefined,
    },
    {
      id: 'mail',
      label: 'Outbound email',
      status: mailConfigured() ? 'ok' : 'warn',
      detail: mailConfigured()
        ? 'Configured. Email-verified links and open notifications will send.'
        : 'GMAIL_USER / GMAIL_APP_PASSWORD are unset, so verified links cannot be issued.',
      // Not the account password — Gmail refuses those over SMTP. The app
      // password page only exists once 2-Step Verification is on, so the link
      // 404s until that is done, which is why the order is spelled out.
      hint: mailConfigured()
        ? undefined
        : 'Turn on 2-Step Verification, then create an app password (16 characters, spaces are fine). Set it as GMAIL_APP_PASSWORD and your full address as GMAIL_USER.',
      hintUrl: mailConfigured() ? undefined : 'https://myaccount.google.com/apppasswords',
    },
    {
      id: 'publish',
      label: 'One-click publishing',
      status: VERCEL_DEPLOY_HOOK_URL ? 'ok' : 'warn',
      detail: VERCEL_DEPLOY_HOOK_URL
        ? 'A deploy hook is set, so "Save & publish" rebuilds the site.'
        : 'VERCEL_DEPLOY_HOOK_URL is unset, content edits save but never reach the public site.',
      hint: VERCEL_DEPLOY_HOOK_URL
        ? undefined
        : 'Vercel → Settings → Git → Deploy Hooks. Create one and paste the URL into VERCEL_DEPLOY_HOOK_URL.',
      // The hook lives under a project path this route cannot know, so the
      // documentation is the only link that is right for every deployment.
      hintUrl: VERCEL_DEPLOY_HOOK_URL ? undefined : 'https://vercel.com/docs/deploy-hooks',
    },
    {
      id: 'ai',
      label: 'CV tailoring',
      status: aiReady ? 'ok' : 'warn',
      detail: llm
        ? llm.kind === 'gemini'
          ? `Gemini is configured (${llm.model}), so adverts can be tailored against.`
          : reach.ok
            ? `Tailoring runs against ${llm.model} on ${llm.base}, not Gemini, so it spends no cloud quota.`
            : /* The whole point of the probe. Naming the address and the failure
                 is what turns "something is wrong somewhere" into one command to
                 run, and this row is the one to read before
                 believing any verdict. */
              `${llm.model} is configured on ${llm.base} but nothing is answering there (${reach.detail}). Tailoring and every fit verdict will fail until it is running.`
        : GEMINI_API_KEY
          ? 'GEMINI_API_KEY is set but GEMINI_MODEL is not, so tailoring silently falls back to the untailored baseline.'
          : 'No model service configured. Untailored CVs and letters still build from your record.',
      hint: aiReady
        ? undefined
        : llm && llm.kind !== 'gemini' && !reach.ok
          ? `Start the service behind ${llm.base}, or point LLM_BASE_URL at one that is running.`
          : GEMINI_API_KEY
            ? 'Set GEMINI_MODEL, e.g. gemini-2.5-flash.'
            : LLM_HINT,
      hintUrl: aiReady || GEMINI_API_KEY ? undefined : 'https://aistudio.google.com/apikey',
    },
    {
      id: 'translate',
      label: 'Content translation',
      status: aiReady || GOOGLE_TRANSLATE_API_KEY ? 'ok' : 'warn',
      detail: aiReady
        ? 'A model service is configured, so the Public content tab can draft context-aware translations.'
        : GOOGLE_TRANSLATE_API_KEY
          ? 'GOOGLE_TRANSLATE_API_KEY is set, so machine translation is available (context-aware drafting needs a model service).'
          : 'No translation engine configured. Coverage still shows on the Public content tab; drafting a translation there does not.',
      hint:
        aiReady || GOOGLE_TRANSLATE_API_KEY
          ? undefined
          : `${LLM_HINT} Or set GOOGLE_TRANSLATE_API_KEY for machine translation.`,
    },
    {
      id: 'canonical',
      label: 'Canonical domain',
      status: pinnedUrl ? 'ok' : 'warn',
      detail: pinnedUrl
        ? `Pinned to ${pinnedUrl}.`
        : `Falling back to ${siteUrl || 'the build default'}. Set siteUrl in instance/settings.json once a custom domain is attached.`,
      hint: pinnedUrl ? undefined : 'Set siteUrl in instance/settings.json to the domain you want indexed, then redeploy.',
    },
    {
      id: 'published',
      label: 'Live site matches your draft',
      status: !storedContent ? 'ok' : seo?.reachable === false ? 'warn' : seo?.liveMatchesDraft ? 'ok' : 'warn',
      detail: !storedContent
        ? 'Serving the content built into the repository.'
        : seo?.liveMatchesDraft
          ? 'Your saved edits are live.'
          : 'Saved edits do not appear on the live page, publish to rebuild.',
      // The one check with a genuinely safe, reversible, one-click remedy.
      ...(storedContent && !seo?.liveMatchesDraft && VERCEL_DEPLOY_HOOK_URL
        ? { fix: { action: 'publish', label: 'Publish now' } }
        : storedContent && !seo?.liveMatchesDraft
          ? { hint: 'Set VERCEL_DEPLOY_HOOK_URL, or press "Save & publish" on the Public content tab.' }
          : {}),
    },
    {
      id: 'record',
      label: 'Private record filled in',
      status: !record.present ? 'warn' : record.missing.length === 0 ? 'ok' : 'warn',
      detail: !record.present
        ? 'No private record saved yet, the seed template is still in use.'
        : record.missing.length === 0
          ? `All ${record.fields} contact fields are filled.`
          : `${record.missing.length} of ${record.fields} contact fields still hold the placeholder text.`,
      hint:
        record.present && record.missing.length === 0
          ? undefined
          : `Fill these in on the Private record tab: ${record.missing.join(', ') || 'all contact fields'}.`,
    },
    {
      id: 'expiry',
      label: 'Certificate expiry',
      status: record.expiring.some((d) => d.expired)
        ? 'fail'
        : record.expiring.length
          ? 'warn'
          : 'ok',
      detail: record.expiring.length
        ? `${record.expiring.length} document${record.expiring.length === 1 ? '' : 's'} expired or expiring within ${EXPIRY_HORIZON_DAYS} days.`
        : `Nothing expires in the next ${EXPIRY_HORIZON_DAYS} days.`,
      hint: record.expiring.length
        ? `Renew, then update the expiry date on the Private record tab: ${record.expiring.map((d) => d.title).join(', ')}.`
        : undefined,
    },
    {
      id: 'probing',
      label: 'Unrecognised link attempts',
      status: activity.unknown7 > 0 ? 'warn' : 'ok',
      detail: activity.unknown7
        ? `${activity.unknown7} attempt${activity.unknown7 === 1 ? '' : 's'} in the last 7 days used a code that was never issued.`
        : 'No attempts with an unissued code in the last 7 days.',
      hint: activity.unknown7
        ? 'Usually an expired link being retried. If it keeps climbing, revoke the links you no longer need.'
        : undefined,
    },
    {
      id: 'stale',
      label: 'Unopened links',
      status: access.neverOpened.length ? 'warn' : 'ok',
      detail: access.neverOpened.length
        ? `${access.neverOpened.length} link${access.neverOpened.length === 1 ? '' : 's'} issued over ${STALE_LINK_DAYS} days ago and never opened.`
        : 'Every issued link has either been opened or was issued recently.',
      // Deliberately not automated: revoking is irreversible, and a link an
      // agency simply has not got to yet is not a fault.
      hint: access.neverOpened.length
        ? `Chase the agency, or revoke on the Access links tab: ${access.neverOpened.map((t) => t.label).join(', ')}.`
        : undefined,
    },
  ];

  return json({
    ok: true,
    generatedAt: new Date(now).toISOString(),
    access,
    activity,
    downloads,
    views,
    record,
    applications: {
      pace: pace(apps, now),
      total: apps.length,
      withCv: apps.filter((a) => a.cv).length,
      withLetter: apps.filter((a) => a.letter).length,
      complete: apps.filter((a) => a.cv && a.letter).length,
      lastUpdatedAt: apps.map((a) => a.updatedAt).filter(Boolean).sort().pop() ?? null,
      /* The pipeline, in the order it is walked. An application saved before
         the field existed counts as a draft — which is what it is. */
      pipeline: APPLICATION_STATUSES.map((status) => ({
        status,
        count: apps.filter((a) => (a.status ?? 'draft') === status).length,
      })).filter((entry) => entry.count > 0),
      /* What is waiting on you: a follow-up date that has arrived, soonest
         first. Anything still open — an application that was sent and has not
         been answered — is what this exists to surface. */
      due: apps
        .filter((a) => a.followUpAt && a.followUpAt <= today && !['rejected', 'withdrawn'].includes(a.status ?? ''))
        .sort((a, b) => String(a.followUpAt).localeCompare(String(b.followUpAt)))
        .slice(0, 8)
        .map((a) => ({
          id: a.id,
          company: a.company,
          role: a.role,
          status: a.status ?? 'draft',
          followUpAt: a.followUpAt!,
        })),
      recent: apps
        .slice()
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .slice(0, 5)
        .map((a) => ({ id: a.id, company: a.company, role: a.role, updatedAt: a.updatedAt })),
    },
    content: {
      isOverride: storedContent !== null,
      // Which counts are worth showing is the profile's call — see its theme.
      stats: theme.overview.contentStats(content),
    },
    health,
    seo,
  });
};
