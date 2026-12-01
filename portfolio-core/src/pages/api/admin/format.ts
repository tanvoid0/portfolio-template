import type { APIRoute } from 'astro';
import { fail, ok, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { callModel, LLM_HINT, upstream } from '../../../lib/llm';
import { formatPrompt, verifyFormat, type FormatMode } from '../../../lib/reformat';

export const prerender = false;

/**
 * Text, laid out again in its own words.
 *
 * One route for every panel that holds a wall of pasted text: an imported
 * advert, a summary, a project description, whatever the next screen keeps.
 * Nothing here knows what it is formatting, which is the point — the caller
 * says what the text is and how the result will be rendered, and gets the same
 * words back with the structure put in.
 *
 * `mode` follows the renderer, not the taste of whoever is editing:
 *
 *  - `markdown` where the result is rendered as markdown, as the dashboard
 *    renders an imported advert. Headings and bullets are allowed.
 *  - `plain` where the result is printed to a reader as it stands, as the
 *    public pages print a summary. Only whitespace may move, and that is
 *    verified character by character rather than asked for politely.
 *
 * The answer is checked before it is returned. A model that dropped a
 * requirement, invented a benefit, expanded "&" into "and" or ran out of output
 * budget half way is refused here, with what moved, rather than handed back as
 * a tidier version of something the record never said. @see `verifyFormat`.
 *
 * Nothing is stored. The formatted text goes to whoever asked for it, and they
 * save it or they do not.
 */

interface FormatBody {
  text?: string;
  mode?: string;
  /** What the text is — "job advert", "profile summary". Steers the layout, never the wording. */
  what?: string;
}

/** Long enough for any field a person types into; past this it is a document, not a paste. */
const MAX_TEXT = 24_000;

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<FormatBody>(request, 256 * 1024);
  const text = (body?.text ?? '').trim();
  if (!text) return fail(400, 'Some text to lay out is required.');

  /* Refused before the call rather than after it. The word check would catch
     the truncation anyway; this way it costs nothing. */
  if (text.length > MAX_TEXT) {
    return fail(413, 'That is too long to lay out in one pass. Format it in sections, or by hand.');
  }

  const mode: FormatMode = body?.mode === 'plain' ? 'plain' : 'markdown';
  const what = (body?.what ?? '').trim().slice(0, 40) || 'text';

  if (!upstream()) return fail(503, `No model service is configured, so nothing can be reformatted. ${LLM_HINT}`);

  /* Shared with CV tailoring and the fit verdict: it is the same wallet, and
     this is the same kind of call. */
  const limit = await rateLimit('generate', clientId(request), LIMITS.generate);
  if (!limit.allowed) return fail(429, `Too many model calls. Try again in ${limit.retryAfter} seconds.`);

  let formatted = '';
  try {
    /* Roughly four times the input's own tokens, which leaves room for the
       markers without inviting an essay. Nothing is reasoned here: the words
       are given and only their layout is in question. */
    const raw = await callModel(formatPrompt(text, mode, what), 16_384, false);
    const answer = (raw ?? {}) as Record<string, unknown>;
    formatted = typeof answer.text === 'string' ? answer.text.trim() : '';
  } catch (error) {
    return fail(502, `The model call failed: ${(error as Error).message}`);
  }

  if (!formatted) return fail(502, 'The model returned no formatted text.');

  const changed = verifyFormat(text, formatted, mode);
  if (changed) return fail(422, `The model changed the ${what}, so nothing was applied: it ${changed}.`);

  return ok({ text: formatted, mode });
};
