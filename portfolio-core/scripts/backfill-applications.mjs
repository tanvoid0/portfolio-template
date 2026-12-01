#!/usr/bin/env node
/**
 * Give the applications made before the links existed their advert back.
 *
 *   pnpm backfill:applications           what it would write, and nothing else
 *   pnpm backfill:applications --write   write it
 *
 * ## Why this exists
 *
 * `jobId`, `url` and `fit` are written onto an application when an advert is
 * taken across from the inbox, and nothing backfilled the ones made before that
 * existed. Those show no *Advert* button, no score on the applications list,
 * and send no verdict into the next tailoring run, so the list reads as two
 * different products depending on when a row was made.
 *
 * They are matchable and nothing was matching them. That is the whole of this.
 *
 * ## What it matches on, and what it refuses
 *
 * `matchApplications` is the rule, and it lives in the app beside `urlKey` and
 * `employerName`, which it is built out of, so it can be tested without a
 * server, a session and any live applications. In short: the advert's
 * address first, then company and role with the careers-page furniture and the
 * punctuation taken off both sides.
 *
 * An application matching more than one row is **left alone and reported**. The
 * record's whole claim is that it is not a guess, and the cost of a wrong match
 * is a CV tailored against somebody else's advert. Same for one that matches
 * nothing: it is printed, because "typed in by hand, no advert" and "the advert
 * was evicted from the inbox" are different facts and only a person knows
 * which.
 *
 * ## Why a dry run is the default
 *
 * It writes whole application records back through the same upsert
 * `apply-status.mjs` uses, over rows somebody spent model calls on. A run that
 * only prints what it would do costs nothing, and it is the one way to see a
 * bad match before it is stored rather than after.
 */
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { apiClient } from './lib/credentials.mjs';

/* Ahead of the loader on purpose. A missing credential exits the process, and
   that is only safe before the loader's worker thread exists: see `main`. */
const api = apiClient();

const core = pathToFileURL('./node_modules/@portfolio/core/').href;
register(`${core}scripts/ts-resolve.mjs`);

const { matchApplications } = await import(`${core}src/lib/jobs.ts`);

const WRITE = process.argv.includes('--write');

/* Every exit is a return rather than a `process.exit`. Ending the process while
   the TypeScript loader's worker thread is still closing aborts libuv on
   Windows — `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` — and
   replaces the exit code with one nothing can read. */
async function main() {
  const [listed, inbox] = await Promise.all([api('/api/admin/applications'), api('/api/admin/jobs')]);
  const applications = listed.applications;
  const jobs = inbox.jobs;

  if (!Array.isArray(applications) || !Array.isArray(jobs)) {
    console.error(listed.error || inbox.error || 'The applications or jobs route returned nothing readable.');
    return 1;
  }

  const missing = applications.filter((a) => !a.jobId);
  console.log(
    `${applications.length} application(s), ${missing.length} with no advert linked, ${jobs.length} in the inbox.\n`,
  );

  const { matched, ambiguous, unmatched } = matchApplications(missing, jobs);

  for (const { application, job } of matched) {
    const bits = [`jobId=${job.id}`];
    if (!application.url && (job.externalUrl || job.url)) bits.push(`url=${job.externalUrl || job.url}`);
    if (!application.fit && job.fit) bits.push(`fit=${job.fit.score}`);
    console.log(`  ${application.id}\n      ${bits.join('  ')}`);
  }

  if (ambiguous.length) {
    console.log(`\n${ambiguous.length} matched more than one row and were left alone:`);
    for (const { application, jobs: found } of ambiguous) {
      console.log(`  ${application.id} -> ${found.map((job) => job.id).join(', ')}`);
    }
  }

  if (unmatched.length) {
    console.log(`\n${unmatched.length} matched nothing in the inbox:`);
    for (const application of unmatched) {
      console.log(`  ${application.id}  (${application.company ?? '?'} / ${application.role ?? '?'})`);
    }
  }

  if (!matched.length) {
    console.log('\nNothing to write.');
    return 0;
  }

  if (!WRITE) {
    console.log(`\n${matched.length} would be written. Run again with --write.`);
    return 0;
  }

  let written = 0;
  for (const { application, job } of matched) {
    /* The whole record back with three fields filled in, the same upsert
       `apply-status.mjs` uses. Nothing already on the application is
       overwritten: a url typed in by hand is the one somebody chose. */
    const saved = await api('/api/admin/applications', {
      method: 'PUT',
      body: JSON.stringify({
        application: {
          ...application,
          jobId: job.id,
          url: application.url || job.externalUrl || job.url || undefined,
          fit: application.fit ?? job.fit ?? undefined,
        },
      }),
    });
    if (saved.ok) written++;
    else console.error(`  ${application.id}: ${saved.error ?? 'refused'}`);
  }

  console.log(`\nwritten ${written} of ${matched.length}.`);
  return written === matched.length ? 0 : 1;
}

process.exitCode = await main();
