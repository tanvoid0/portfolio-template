import type { APIRoute } from 'astro';
import { fail, ok, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { getSiteContent } from '../../../lib/content';
import { getPrivateData } from '../../../lib/private-data';
import { callModel, LLM_HINT, upstream } from '../../../lib/llm';
import { getStore, KEYS } from '../../../lib/store';
import { readApplications } from '../../../lib/records';
import { advertUrl, modelSource } from '../../../lib/documents';
import { atsRef } from '../../../lib/jobs';
import { answersPrompt, coerceAnswers, coerceQuestions, standardAnswers, type ApplyQuestion } from '../../../lib/apply';
import { NO_UNSUPPORTED_RULE } from '../../../lib/tailor';
import { NO_DASH_RULE } from '../../../lib/writing';

export const prerender = false;

/**
 * The apply panel's data. The owner submits by hand, so this supplies what the
 * form asks for: its questions (fetched live, never stored), the answers the
 * record already holds, and drafted answers kept on the application row.
 * Only Greenhouse publishes its questions; other hosts get standard answers.
 */

async function questionsFor(url: string | undefined): Promise<ApplyQuestion[]> {
  const ref = url ? atsRef(url) : null;
  if (ref?.host !== 'greenhouse') return [];
  try {
    const res = await fetch(`https://boards-api.greenhouse.io/v1/boards/${ref.token}/jobs/${ref.id}?questions=true`, {
      signal: AbortSignal.timeout(8_000),
    });
    return res.ok ? coerceQuestions(await res.json()) : [];
  } catch {
    return [];
  }
}

export const GET: APIRoute = async ({ request, url }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const app = (await readApplications()).find((a) => a.id === url.searchParams.get('id'));
  if (!app) return fail(404, 'No application with that id.');

  const priv = await getPrivateData().catch(() => null);
  return ok({
    url: advertUrl(app),
    questions: await questionsFor(advertUrl(app)),
    standard: standardAnswers(priv?.contact),
    answers: app.answers ?? [],
  });
};

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('generate', clientId(request), LIMITS.generate);
  if (!limit.allowed) return fail(429, `Too many generations. Try again in ${limit.retryAfter} seconds.`);
  if (!upstream()) return fail(503, `No model service configured. ${LLM_HINT}`);

  const body = await readJsonBody<{ id?: string }>(request);
  const app = (await readApplications()).find((a) => a.id === body?.id);
  if (!app) return fail(404, 'No application with that id.');

  const questions = (await questionsFor(advertUrl(app))).filter((q) => q.kind === 'textarea');
  if (!questions.length) return fail(422, 'This advert publishes no free-text questions to answer.');

  const [content, priv] = await Promise.all([getSiteContent(), getPrivateData().catch(() => null)]);
  const prompt = answersPrompt(questions, {
    company: app.company,
    role: app.role,
    jobAd: app.jobAd,
    source: modelSource(content, priv),
    rules: `${NO_UNSUPPORTED_RULE}\n${NO_DASH_RULE}`,
  });

  let drafted;
  try {
    /* Written out from the record under rules, not reasoned towards: on a model
       that thinks before answering that is billed as output and never shown. */
    drafted = coerceAnswers(await callModel(prompt, 4_096, false), questions);
  } catch (error) {
    return fail(502, (error as Error).message);
  }
  if (!drafted.length) return fail(502, 'The model returned no usable answers. Earlier drafts are untouched.');
  const draftedAt = new Date().toISOString();
  const answers = drafted.map((a) => ({ ...a, draftedAt }));

  // Re-read just before writing so a save made while the model worked is not lost.
  const list = await readApplications();
  const row = list.find((a) => a.id === app.id);
  if (!row) return fail(404, 'The application was deleted while drafting.');
  row.answers = answers;
  await getStore().set(KEYS.applications, list);
  return ok({ answers });
};
