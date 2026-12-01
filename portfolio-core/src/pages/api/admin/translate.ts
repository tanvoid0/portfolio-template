import type { APIRoute } from 'astro';
import { GOOGLE_TRANSLATE_API_KEY } from 'astro:env/server';
import { fail, ok, json, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { readPublicContent } from '../../../lib/records';
import { defaultContent } from '../../../lib/content';
import { getPrivateData } from '../../../lib/private-data';
import { findGaps, type Gap } from '../../../lib/i18n';
import { locales, baseLocale } from '@profile/data/locales';
import * as theme from '@profile/theme';
import { callModel, LLM_HINT, llmReady } from '../../../lib/llm';
import type { SiteContent } from '@profile/data/types';

export const prerender = false;

/**
 * Translation support for the dashboard.
 *
 * The dashboard itself stays in one language — it is the owner's own tool. What
 * this route translates is the *content*: the public pages and the token-gated
 * record, which are read by people who do not share the owner's language.
 *
 * Nothing here writes. It proposes, and the dashboard shows the proposals side
 * by side with the source so each one is accepted or rejected by hand before it
 * is saved through the existing content and private-data routes. A machine
 * translation of somebody's own professional record is a draft, and treating it
 * as anything else is how a CV ends up claiming the wrong qualification.
 *
 * Two engines, in the order they are tried:
 *
 * - Gemini, when a key is configured. It sees the whole record and the field's
 *   path, so it keeps product names and standards such as "HACCP" intact and renders the prose
 *   around them in the register the trade actually uses.
 * - Google Cloud Translation, when GOOGLE_TRANSLATE_API_KEY is set. Faster and
 *   cheaper, no context — a reasonable fallback and a useful second opinion.
 *
 * With neither configured the route still answers the coverage question, which
 * is the half of the feature that costs nothing.
 */

/**
 * The profile's own never-translate keys, on top of this package's list.
 *
 * Optional, and read defensively: a profile written before `theme.i18n` existed
 * simply adds nothing. What it buys is that a site whose content is full of
 * technology names, product codes or reference numbers can keep them out of the
 * translation panel without editing shared code.
 */
const neverTranslate: ReadonlySet<string> = new Set(
  (theme as { i18n?: { neverTranslateKeys?: string[] } }).i18n?.neverTranslateKeys ?? [],
);

type Scope = 'content' | 'private';

interface TranslateBody {
  target?: string;
  scope?: Scope;
  engine?: 'ai' | 'google';
  /** Restrict to these dotted paths. Omitted means every gap. */
  paths?: string[];
}

/** The two documents that carry public-facing prose. */
async function loadSource(scope: Scope): Promise<unknown> {
  if (scope === 'private') return getPrivateData().catch(() => null);
  const stored = await readPublicContent<SiteContent>();
  return stored ?? defaultContent;
}

/* -------------------------------------------------------------------------- */
/* coverage                                                                    */
/* -------------------------------------------------------------------------- */

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const [content, priv] = await Promise.all([loadSource('content'), loadSource('private')]);

  // The base locale is never "missing" — it is what everything falls back to.
  const targets = locales.filter((locale) => locale.code !== baseLocale);

  const report = targets.map((locale) => ({
    code: locale.code,
    label: locale.label,
    name: locale.name,
    content: findGaps(content, locale.code, baseLocale, '', neverTranslate).length,
    private: priv ? findGaps(priv, locale.code, baseLocale, '', neverTranslate).length : 0,
  }));

  return json({
    ok: true,
    baseLocale,
    locales: locales.map((locale) => ({ code: locale.code, label: locale.label, name: locale.name })),
    missing: report,
    engines: {
      ai: llmReady(),
      google: Boolean(GOOGLE_TRANSLATE_API_KEY),
    },
  });
};

/* -------------------------------------------------------------------------- */
/* drafting                                                                    */
/* -------------------------------------------------------------------------- */

/** Google Cloud Translation v2. One request, `q` repeated per string. */
async function googleTranslate(texts: string[], target: string, apiKey: string): Promise<string[]> {
  const out: string[] = [];

  // The endpoint takes many strings per call but the URL is length-limited, so
  // they go in batches rather than all at once.
  for (let i = 0; i < texts.length; i += 25) {
    const batch = texts.slice(i, i + 25);
    const res = await fetch(`https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: batch, source: baseLocale, target, format: 'text' }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Google Translate returned ${res.status}. ${detail.slice(0, 200)}`);
    }

    const payload = (await res.json()) as any;
    const translations: any[] = payload?.data?.translations ?? [];
    if (translations.length !== batch.length) throw new Error('Google Translate returned a different number of strings.');
    out.push(...translations.map((entry) => String(entry?.translatedText ?? '')));
  }

  return out;
}

/**
 * Gemini, given the whole record as context.
 *
 * The prompt is aimed at the one failure mode that matters: a model that
 * "helpfully" translates a product name, a standard or an employer, and
 * makes the record impossible to audit against the original.
 */
async function aiTranslate(gaps: Gap[], target: string, source: unknown): Promise<string[]> {
  const targetName = locales.find((locale) => locale.code === target)?.name ?? target;
  const baseName = locales.find((locale) => locale.code === baseLocale)?.name ?? baseLocale;

  const prompt = `You translate one person's professional record from ${baseName} into ${targetName}.

ABSOLUTE RULES
1. Translate ONLY the strings in STRINGS. Return a JSON array of exactly
   ${gaps.length} strings, in the same order. No commentary, no keys, no markdown.
2. Never translate: product names, codes, standard references, abbreviations,
   company names, institution names, place names that have no established ${targetName} form, people's
   names, dates and codes. Leave them exactly as written.
3. Use the vocabulary a professional in this field actually uses in
   ${targetName}. Where the field uses the ${baseName} term untranslated in
   ${targetName} too, keep the ${baseName} term rather than coining one.
4. Keep the register, the length and the punctuation style of each source
   string. A short label stays a short label; a sentence stays one sentence.
5. Never add a claim, a qualification or a detail that is not in the source.
6. If a string is already in ${targetName}, return it unchanged.

The dotted path before each string says where it sits in the record — use it to
judge whether a string is a heading, a bullet, or running prose.

SOURCE_RECORD (for context only — do not translate this)
${JSON.stringify(source).slice(0, 60_000)}

STRINGS
${JSON.stringify(gaps.map((gap, index) => ({ i: index, path: gap.path, text: gap.source })))}`;

  /* Transcription with rules: every string is given and none is reasoned
     towards, and on a model that thinks first that is billed as output and never
     shown. The ceiling is the default, written out because `think` follows it. */
  const raw = await callModel(prompt, 8_192, false);
  if (!Array.isArray(raw)) throw new Error('The model did not return a list of translations.');
  if (raw.length !== gaps.length) {
    throw new Error(`The model returned ${raw.length} translations for ${gaps.length} strings.`);
  }
  return raw.map((entry) => String(entry ?? ''));
}

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  // Both engines are billed per call.
  const limit = await rateLimit('generate', clientId(request), LIMITS.generate);
  if (!limit.allowed) {
    return fail(429, `Too many translation runs. Try again in ${limit.retryAfter} seconds.`);
  }

  const body = await readJsonBody<TranslateBody>(request, 64 * 1024);
  const target = (body?.target ?? '').trim();
  const scope: Scope = body?.scope === 'private' ? 'private' : 'content';

  if (!locales.some((locale) => locale.code === target)) {
    return fail(400, `Unknown language "${target}". This site publishes in ${locales.map((l) => l.code).join(', ')}.`);
  }
  if (target === baseLocale) {
    return fail(400, `${target} is the base language; there is nothing to translate into it.`);
  }

  const source = await loadSource(scope);
  if (!source) return fail(404, 'Nothing stored for that scope yet.');

  let gaps = findGaps(source, target, baseLocale, '', neverTranslate);
  if (body?.paths?.length) {
    const wanted = new Set(body.paths);
    gaps = gaps.filter((gap) => wanted.has(gap.path));
  }

  if (!gaps.length) {
    return ok({ target, scope, items: [], engine: null, reason: 'Every string already has this language.' });
  }

  // Cap a single run. A hundred strings is already a long review, and the cap
  // is what stops one click from spending a lot of money on a record nobody
  // has read yet. The dashboard reports the remainder and runs again.
  const CAP = 100;
  const batch = gaps.slice(0, CAP);

  const preferAi = body?.engine !== 'google';
  const canAi = llmReady();
  const canGoogle = Boolean(GOOGLE_TRANSLATE_API_KEY);

  if (!canAi && !canGoogle) {
    return fail(
      503,
      `No translation engine is configured. ${LLM_HINT} Or set GOOGLE_TRANSLATE_API_KEY for machine translation.`,
    );
  }

  const order: ('ai' | 'google')[] = preferAi ? ['ai', 'google'] : ['google', 'ai'];
  const problems: string[] = [];

  for (const engine of order) {
    if (engine === 'ai' && !canAi) continue;
    if (engine === 'google' && !canGoogle) continue;

    try {
      const translated =
        engine === 'ai'
          ? await aiTranslate(batch, target, source)
          : await googleTranslate(batch.map((gap) => gap.source), target, GOOGLE_TRANSLATE_API_KEY!);

      return ok({
        target,
        scope,
        engine,
        remaining: gaps.length - batch.length,
        // `plain` tells the dashboard whether accepting this turns a bare
        // string into a map or fills a hole in one that already exists.
        items: batch.map((gap, index) => ({
          path: gap.path,
          source: gap.source,
          plain: gap.plain,
          translated: translated[index] ?? '',
        })),
        ...(problems.length ? { note: problems.join(' ') } : {}),
      });
    } catch (error) {
      // Fall through to the other engine rather than losing the run.
      problems.push(`${engine === 'ai' ? 'Gemini' : 'Google Translate'}: ${(error as Error).message}`);
    }
  }

  return fail(502, `Every translation engine failed. ${problems.join(' ')}`);
};
