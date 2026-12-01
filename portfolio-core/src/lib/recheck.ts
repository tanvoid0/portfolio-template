import { atsRef } from './jobs';

/**
 * Is an advert still open? Where to ask, and how to read the answer.
 *
 * Drafts can sit until their adverts close, with
 * nobody noticing. The three hosts below answer cheaply and without a key.
 */

/** The URL that says whether `url` is still live. Any other host: the advert itself. */
export function probeFor(url: string): string {
  const ref = atsRef(url);
  if (ref?.host === 'greenhouse') return `https://boards-api.greenhouse.io/v1/boards/${ref.token}/jobs/${ref.id}`;
  if (ref?.host === 'lever') return `https://api.lever.co/v0/postings/${ref.token}/${ref.id}`;
  if (ref?.host === 'linkedin') return `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${ref.id}`;
  return url;
}

/** Only 200, 404 and 410 are answers; anything else (403, 429, 5xx, 0) is `null`: no verdict, no write. */
export const verdictFor = (status: number, body = '', url = ''): boolean | null =>
  [200, 404, 410].includes(status) ? isClosed(status, body, url) : null;

/**
 * Only a clear closed signal counts. 403, 429, 5xx and a failed fetch (status
 * 0) say nothing about the advert, so they return false and the row is left alone.
 */
export function isClosed(status: number, body = '', url = ''): boolean {
  if (status === 404) return true;
  // The phrase is LinkedIn's; an employer page quoting it is not the advert closing.
  if (status === 200 && atsRef(url)?.host === 'linkedin' && /No longer accepting applications/i.test(body)) return true;
  // ponytail: plain pages only 404/410; a soft "this job has expired" 200 is not read.
  return status === 410 && !atsRef(url);
}
