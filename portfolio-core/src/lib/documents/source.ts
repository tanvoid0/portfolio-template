import type { PrivateData } from '../private-data';
import type { SiteContent } from '@profile/data/types';

/* ponytail: matched by key name at any depth, so a profile whose evidence sits
   under one of these names loses it from every prompt. Add a name only when it
   can never be evidence; a list per section is the way out if one ever must be.
   Ids are not here on purpose: a diagram's edges name its nodes by id. */
export const DISPLAY_ONLY: ReadonlySet<string> = new Set(['screenshots', 'screenshot', 'icon']);

/**
 * `value` without its display-only keys, at any depth. A copy: whatever it was
 * read from is left alone.
 *
 * Done through JSON because that is how every consumer of the source reads it
 * (the prompts and the word-match scorers all stringify it), so what comes out
 * stringifies exactly as the original did with those keys skipped.
 */
export function withoutDisplayOnly<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key, kept) => (DISPLAY_ONLY.has(key) ? undefined : kept)));
}

/**
 * The record as a model is given it: everything true about the applicant, minus
 * what no document can use.
 *
 * The same block was written out twice, in the CV route and in the fit route,
 * and both paid for it — this goes into the prompt whole, on every call, and it
 * is the largest thing in there by a wide margin.
 *
 * A denylist, not a field list. Which sections a profile has is its own
 * business, and a hand-written list of the ones to send silently starves the
 * model the day somebody adds one. So the rule is the other way round: a key
 * comes out only when it can never be evidence.
 *
 *  - `accessNote` and `updatedAt` describe the record rather than the person,
 *    and the note is addressed to a recruiter — feeding it in invites the model
 *    to answer it.
 *  - `stats` are the homepage counters and `testimonials` are other people's
 *    words. Neither is a fact about the applicant a CV, a letter or a fit
 *    verdict is allowed to claim, and between them they are a tenth of the
 *    record.
 *  - `seoTitle`, `seoDescription`, `shortSummaryEmphasis`, `knowsAbout` and
 *    `soughtRole` are page furniture: search-engine wording, structured data
 *    and which phrases to embolden.
 *  - `screenshots`, `screenshot` and `icon` are what a page draws: image paths,
 *    their alt text and captions, the name of an icon. None is something the
 *    applicant did, they are edited far more often than anything that is, and
 *    they were paid for on every call. They come out at any depth, and
 *    `DISPLAY_ONLY` is the one place that names them. `{ full: true }` leaves
 *    them in, for a reader that wants every word the record has rather than the
 *    evidence in it.
 *  - `contact.salaryExpectation` is what the applicant WANTS, and everything
 *    downstream of this source treats what it is handed as a fact about them.
 *    A CV and a covering letter must never state a figure, and a model can read
 *    the number as a ceiling and list better pay as a risk. Nothing this source
 *    feeds has a use for it, so it does not go in.
 *
 *    It is NOT removed from the record, and the form fillers still have it:
 *    `chat.ts` and the application route read `contact` straight off
 *    `getPrivateData()`, which is right, because an ATS asking the question
 *    deserves the answer.
 *
 *    `{ pay: true }` puts it back, for the one caller that has to have it. The
 *    fit verdict grew a hard constraint asking whether the pay an advert states
 *    meets what the applicant asks, and that cannot be answered from a source
 *    the figure was taken out of. The figure carries its qualifier as a sentence,
 *    and `fitPrompt` says that it is a floor and never a ceiling. A CV and a covering
 *    letter still get the source without it, which is what that fix was for.
 */
/* A seed value still in brackets is a prompt to the owner, not a fact. */
function withoutPlaceholders(value: unknown): unknown {
  if (typeof value === 'string') return /^\[.*\]$/.test(value.trim()) ? '' : value.replace(/\s*\[[^\]]*dashboard[^\]]*\]/gi, '');
  if (Array.isArray(value)) return value.map(withoutPlaceholders);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutPlaceholders(entry)]));
  return value;
}

export function modelSource(
  content: SiteContent,
  priv: PrivateData | null,
  { pay = false, full = false }: { pay?: boolean; full?: boolean } = {},
): Record<string, unknown> {
  const { accessNote: _note, updatedAt: _updated, ...privateSections }: Partial<PrivateData> = priv ?? {};
  // Widened: not every site's content carries both.
  const { stats: _stats, testimonials: _quotes, ...rest } = content as SiteContent & { stats?: unknown; testimonials?: unknown };
  /* `summaries` is out because the generate route has already put the chosen
     one where `summary` is; sending the others too hands the model a second
     opening to blend in. */
  const { seoTitle: _t, seoDescription: _d, shortSummaryEmphasis: _e, summaries: _v, knowsAbout: _k, soughtRole: _r, ...profile } =
    rest.profile as typeof rest.profile & { summaries?: unknown; knowsAbout?: unknown; soughtRole?: unknown };

  const { contact, ...otherPrivate } = privateSections;
  // Widened: not every site's contact schema declares `salaryExpectation`.
  const { salaryExpectation, ...withoutPay } = (contact ?? {}) as Record<string, unknown>;
  /* No judgement needs a telephone, a street or a birthday. The document gets
     the real ones from the baseline after the model has answered. */
  const needed = Object.fromEntries(
    Object.entries(withoutPay).filter(([key]) => !['phone', 'email', 'addressLine', 'postalCode', 'dateOfBirth', 'nationality'].includes(key)),
  );
  const contactForModel = pay && salaryExpectation ? { ...needed, salaryExpectation } : needed;

  const source = {
    ...rest,
    profile,
    ...(withoutPlaceholders(otherPrivate) as typeof otherPrivate),
    // Guarded, or a null `priv` would gain an empty `contact` it never had.
    ...(contact ? { contact: withoutPlaceholders(contactForModel) as Record<string, unknown> } : {}),
  };
  return full ? source : withoutDisplayOnly(source);
}
