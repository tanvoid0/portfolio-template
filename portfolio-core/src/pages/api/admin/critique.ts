import type { APIRoute } from 'astro';
import { fail, ok, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { getSiteContent } from '../../../lib/content';
import { getPrivateData } from '../../../lib/private-data';
import { callModel, LLM_HINT, upstream } from '../../../lib/llm';
import { getStore, KEYS } from '../../../lib/store';
import { readApplications } from '../../../lib/records';
import { modelSource, type ApplicationDocument, type CvDocument } from '../../../lib/documents';
import { reviewFields } from '../../../lib/review';
import { DEFAULT_REGION_ID, scoreCv } from '../../../lib/score';
import type { FitRequirement } from '../../../lib/jobs';
import {
  blocking,
  coerceFindings,
  critiquePrompt,
  mechanicalFindings,
  rank,
  type Critique,
} from '../../../lib/critique';

export const prerender = false;

/**
 * The adversarial read of a generated document.
 *
 * `POST /api/admin/generate` writes; this reads what it wrote and tries to find
 * what is wrong with it. They are separate routes, separate prompts and separate
 * model calls on purpose: the generate route already forbids introducing an
 * unsupported claim and already checks its own output for one, and a document
 * can still claim something with nothing behind it. A writer
 * marking its own homework is not a review.
 *
 * Two things make this worth the call rather than another instruction in the
 * generator's prompt:
 *
 * - **The mechanical pass runs whether or not there is a model.** Unsupported
 *   advert terms and dashes used as punctuation are found by arithmetic, so a
 *   deployment with no API key still catches the two failures that cost most.
 * - **It reads the fit verdict.** The requirements the assessment already marked
 *   green or amber are things the record can back up, so one the document never
 *   answers is evidence left on the floor. Nothing else in the pipeline is in a
 *   position to notice that.
 *
 * Nothing here edits. @see `lib/critique.ts`, and note that `lib/review.ts` is a
 * different thing entirely: that one is the change-by-change diff a person
 * accepts or discards.
 */

interface CritiqueBody {
  /**
   * The application to read. Its stored CV or letter is critiqued and the result
   * is written back onto the row, which is what makes "has this been reviewed"
   * answerable later without re-running it.
   */
  id?: string;
  /** A document to read instead of a stored one. `id` still says where to file the result. */
  document?: ApplicationDocument;
  kind?: 'cv' | 'letter';
  /** The advert. Taken from the application when absent. */
  jobAd?: string;
  /**
   * The fit assessment's requirements, as `POST /api/admin/jobs` returned them.
   *
   * Passed in rather than read from the job inbox, and that is a cost decision
   * rather than a convenience. Whatever asked for a critique has just run the
   * fit assessment that produced these, so fetching the advert again to derive
   * them a second time buys nothing. A caller that does not have them gets a
   * critique without a requirements block, which is a weaker critique and not a
   * refused one.
   */
  requirements?: unknown;
}

/**
 * Somebody else's requirements list, as prompt context.
 *
 * Untrusted for the usual reason: what arrives here was typed by whatever called
 * the route. It reaches a prompt and nothing else, so the job is to bound it
 * rather than to believe it.
 */
const coerceRequirements = (raw: unknown): FitRequirement[] =>
  (Array.isArray(raw) ? raw : [])
    .slice(0, 14)
    .map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return {
        requirement: typeof r.requirement === 'string' ? r.requirement.slice(0, 160) : '',
        level: (r.level === 'green' || r.level === 'amber' ? r.level : 'red') as FitRequirement['level'],
        evidence: typeof r.evidence === 'string' ? r.evidence.slice(0, 240) : '',
      };
    })
    /* Red means the record cannot evidence it. Feeding those to a reviewer asked
       to find what the document left out is asking it to recommend a claim
       nothing supports, which rule 3 of the prompt then has to talk it out of. */
    .filter((req) => req.requirement && req.level !== 'red');

export const POST: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<CritiqueBody>(request, 512 * 1024);
  const id = (body?.id ?? '').trim();
  const kind = body?.kind === 'letter' ? 'letter' : 'cv';

  const applications = id ? await readApplications() : [];
  const application = id ? applications.find((a) => a.id === id) : undefined;

  /* An unknown id is not an error while a document was supplied with it: the
     dashboard critiques what is on screen, and what is on screen is often an
     application nobody has saved yet. The result simply has nowhere to be filed,
     and the reply says so rather than the request failing. */
  const document = body?.document ?? (kind === 'letter' ? application?.letter : application?.cv) ?? null;
  if (!document) {
    return fail(
      404,
      id && !application
        ? 'No saved application with that id, and no document was supplied to read instead.'
        : `Nothing to read. Supply a document, or an application id whose ${kind} has been generated.`,
    );
  }

  const jobAd = (body?.jobAd ?? application?.jobAd ?? '').trim();
  if (!jobAd) return fail(400, 'The advert is required: a critique is against one job, not in general.');

  const [content, priv] = await Promise.all([getSiteContent(), getPrivateData().catch(() => null)]);
  const source = modelSource(content, priv);

  /* The same arithmetic the generate route runs on the way out, run again here
     because this route is also reachable for a document that was written before
     that check existed, or edited by hand since. It is a string compare. */
  const unsupported =
    document.kind === 'cv'
      ? scoreCv(document as CvDocument, jobAd, DEFAULT_REGION_ID, JSON.stringify(source)).unsupported
      : [];

  const mechanical = mechanicalFindings(document, unsupported);

  const at = new Date().toISOString();

  /** Whether there was somewhere to keep the answer. Reported, never assumed. */
  const filed = Boolean(application);

  /* Written on the application at every exit, including the two that never reach
     a model, so a critique that dies at the model call still leaves the certain
     findings behind rather than nothing. */
  const file = async (critique: Critique): Promise<Critique> => {
    if (!application) return critique;
    const list = await readApplications();
    const index = list.findIndex((a) => a.id === application.id);
    if (index >= 0) {
      const previous = list[index]!;
      /* Filed under the document it read. A CV and a letter fail differently and
         both go to the employer, so one review must not overwrite the other. */
      list[index] = {
        ...previous,
        critique: { ...previous.critique, [document.kind]: critique },
        updatedAt: at,
      };
      await getStore().set(KEYS.applications, list);
    }
    return critique;
  };

  if (!upstream()) {
    return ok({
      filed,
      critique: await file({
        findings: rank(mechanical),
        reasoned: false,
        at,
        reason: `No model service configured, so this is the mechanical pass only: unsupported claims and dashes, not the read of what the document missed. ${LLM_HINT}`,
      }),
    });
  }

  /* After the mechanical pass and the early return, deliberately. That bucket
     caps a bill, and the arithmetic above costs nothing, so a run of critiques on
     a deployment with no key should not be able to lock anybody out of the
     generation they have not made yet. */
  const limit = await rateLimit('generate', clientId(request), LIMITS.generate);
  if (!limit.allowed) return fail(429, `Too many critiques. Try again in ${limit.retryAfter} seconds.`);

  try {
    const raw = await callModel(
      critiquePrompt(document, jobAd, source, {
        requirements: coerceRequirements(body?.requirements),
        fieldIds: reviewFields(document, document).map((field) => field.id),
        already: mechanical,
      }),
      4_096,
      false,
    );

    const findings = rank([...mechanical, ...coerceFindings(raw)]);
    return ok({
      filed,
      critique: await file({ findings, reasoned: true, at }),
      blocking: blocking(findings).length,
    });
  } catch (error) {
    // A failed model call is not a failed critique: the mechanical findings are
    // the ones that stop a document going out, and they are already in hand.
    return ok({
      filed,
      critique: await file({
        findings: rank(mechanical),
        reasoned: false,
        at,
        reason: `The model call failed, showing the mechanical pass only. ${(error as Error).message}`,
      }),
    });
  }
};
