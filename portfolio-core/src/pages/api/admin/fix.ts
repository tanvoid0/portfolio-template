import { SPELLING } from '../../../lib/region';
import type { APIRoute } from 'astro';
import { fail, ok, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
// Aliased: `LIMITS` is already taken in this file by the SEO length caps below.
import { rateLimit, LIMITS as RATE_LIMITS } from '../../../lib/rate-limit';
import { readPublicContent, writePublicContent } from '../../../lib/records';
import { clamp } from '../../../lib/format';
import { defaultContent, markPublished, triggerRebuild } from '../../../lib/content';
import { callModel, LLM_HINT, upstream } from '../../../lib/llm';
import type { SiteContent } from '@profile/data/types';
import * as theme from '@profile/theme';

export const prerender = false;

/**
 * Applies the one-click fixes offered by the overview panel.
 *
 * Only checks with a *safe* remedy get an action here. Anything that would need
 * a judgement call (which certificate to renew), destroy something irreversibly
 * (revoking a link an agency has not opened yet) or that lives in the
 * environment rather than the data (a missing API key) is reported with a hint
 * instead — the overview says what to do and the owner does it.
 *
 * Nothing here publishes on its own except `publish`, which is the whole point
 * of that action. `seo-meta` saves a draft and leaves publishing to you.
 */

const LIMITS = { title: 65, description: 160 };

/* -------------------------------------------------------------------------- */

async function fixSeoMeta(): Promise<Response> {
  if (!upstream()) {
    return fail(400, `No model service configured, so the wording cannot be rewritten automatically. ${LLM_HINT}`);
  }

  const stored = await readPublicContent<SiteContent>();
  const content = stored ?? defaultContent;
  const { profile } = content;

  const prompt = `You write the <title> and meta description for one person's professional portfolio homepage.

ABSOLUTE RULES
1. Every claim must be supported by SOURCE. Never invent ${theme.prompts.neverInvent}.
2. Return ONLY a JSON object: {"title": string, "description": string}.
3. ${SPELLING}. No em dashes. No quotation marks around the whole value.

TITLE
- Between 45 and ${LIMITS.title} characters. This is a hard limit: over it, Google truncates.
- Lead with the person's name, then the job title a recruiter would search for.

DESCRIPTION
- Between 120 and ${LIMITS.description} characters. Hard limit, same reason.
- One or two sentences. ${theme.prompts.seoBrief} Front-load the words a
  recruiter types.
- No marketing language, no "passionate", no first person.

SOURCE
${JSON.stringify({
  name: profile.name,
  headline: profile.headline,
  roleTitles: profile.roleTitles,
  summary: profile.summary,
  shortSummary: profile.shortSummary,
  locationRegion: profile.locationRegion,
  yearsExperience: profile.yearsExperience,
  availability: profile.availability,
  ...theme.prompts.evidence(content),
})}

CURRENT (rewrite these; they are the wrong length)
${JSON.stringify({ title: profile.seoTitle ?? '', description: profile.seoDescription ?? '' })}`;

  let raw: any;
  try {
    // Two strings, 65 and 160 characters, written to a rule about length.
    raw = await callModel(prompt, 2_048, false);
  } catch (error) {
    return fail(502, `The rewrite failed: ${(error as Error).message}`);
  }

  const seoTitle = clamp(String(raw?.title ?? ''), LIMITS.title);
  const seoDescription = clamp(String(raw?.description ?? ''), LIMITS.description);

  if (!seoTitle || !seoDescription) {
    return fail(502, 'The rewrite came back empty. Nothing was changed.');
  }

  await writePublicContent({
    ...content,
    profile: { ...profile, seoTitle, seoDescription },
  } satisfies SiteContent);

  return ok({
    applied: true,
    seoTitle,
    seoDescription,
    // Saved, not published: the public pages are static, so nothing changes for
    // a crawler until a rebuild runs.
    message: `Saved as a draft: title ${seoTitle.length} chars, description ${seoDescription.length}. Publish to make it live.`,
  });
}

/* -------------------------------------------------------------------------- */

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ action?: string }>(request, 4 * 1024);
  const action = String(body?.action ?? '');

  switch (action) {
    case 'publish': {
      const result = await triggerRebuild();
      if (result.published) await markPublished();
      return result.published
        ? ok({ applied: true, message: 'Rebuild started, allow about a minute, then refresh.' })
        : fail(400, result.reason ?? 'Could not start a rebuild.');
    }

    case 'seo-meta': {
      // Each call costs money upstream, so cap it even for a signed-in owner.
      const limit = await rateLimit('generate', clientId(request), RATE_LIMITS.generate);
      if (!limit.allowed) return fail(429, `Too many rewrites. Try again in ${limit.retryAfter} seconds.`);
      return fixSeoMeta();
    }

    default:
      return fail(400, `Unknown fix action: ${action || '(none)'}`);
  }
};
