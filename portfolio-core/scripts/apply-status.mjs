#!/usr/bin/env node
/**
 * Moves a saved application along its pipeline, and lists where they all are.
 *
 *   pnpm apply:status                      every application and its status
 *   pnpm apply:status globex applied     the one whose id or company matches
 *   pnpm apply:status <full-id> rejected
 *
 * ## Why this exists
 *
 * The status is the only part of an application that changes after it is
 * written, and it changes at the one moment nobody is at a keyboard with the
 * dashboard open: just after pressing Submit on somebody else's form. Left to a
 * hand-written PUT it did not happen, and a list where everything says `draft`
 * answers no question at all.
 *
 * `PUT /api/admin/applications` is an upsert of the WHOLE record, so setting one
 * field means reading the record, changing it, and writing all of it back.
 * Doing that by hand in a shell is how a `jobAd` gets dropped. That round trip
 * is the whole of this script.
 *
 * ## Matching
 *
 * An exact id wins. Failing that the needle is matched, case-insensitively, as
 * a substring of the id, the company and the role — because the thing a person
 * remembers having applied to is "globex", not
 * `imported-globex-support-engineer`. An ambiguous needle is refused
 * with the candidates printed rather than resolved by guessing: the whole point
 * of the record is that it is not a guess.
 *
 * ## Credentials
 *
 * `PORTFOLIO_TOKEN` from `.env` first: the applications route is one an agent
 * token reaches, so moving a status never needed the dashboard password.
 *
 * `COOKIE` and `CSRF` are still read, from the environment and then from
 * `JOB/session.env`, for a run that already has a session. `JOB/` is gitignored.
 * `lib/credentials.mjs` finds all of it, and with neither says which command
 * mints one.
 */
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { apiClient } from './lib/credentials.mjs';

/* The same two lines every script here opens with when it needs a type from the
   package rather than a copy of one. */
const core = pathToFileURL('./node_modules/@portfolio/core/').href;
register(`${core}scripts/ts-resolve.mjs`);

const api = apiClient({ exitIfDown: true });

/* Kept in step with `ApplicationStatus` in `src/lib/documents.ts`. Checked here
   so a typo is refused by the script rather than stored by the route and found
   weeks later in a list that quietly says nothing. */
/* Read off the type rather than typed out again. The copy here drifted the day
   a status was added: the dashboard offered it, the API stored it, and this
   script refused it as not a status. */
const { APPLICATION_STATUSES: STATUSES } = await import(`${core}src/lib/documents.ts`);

const [needle, wanted] = process.argv.slice(2);

if (wanted && !STATUSES.includes(wanted)) {
  console.error(`"${wanted}" is not a status. One of: ${STATUSES.join(', ')}`);
  process.exit(1);
}

const listed = await api('/api/admin/applications');
const applications = listed.applications;

if (!Array.isArray(applications)) {
  console.error(listed.error || 'The applications route returned nothing readable.');
  process.exit(1);
}

const line = (a) => `${(a.status ?? 'draft').padEnd(10)} ${a.id}${a.company ? `  (${a.company})` : ''}`;

if (!needle) {
  for (const a of applications) console.log(line(a));
  console.log(`\n${applications.length} application(s). Pass an id or a company and a status to change one.`);
  process.exit(0);
}

if (!wanted) {
  console.error('Usage: pnpm apply:status <idOrCompany> <status>');
  console.error(`Statuses: ${STATUSES.join(', ')}`);
  process.exit(1);
}

const lower = needle.toLowerCase();
const exact = applications.find((a) => a.id === needle);
const matches = exact
  ? [exact]
  : applications.filter((a) =>
      [a.id, a.company, a.role].some((field) => String(field ?? '').toLowerCase().includes(lower)),
    );

if (!matches.length) {
  console.error(`Nothing matches "${needle}". Run with no arguments to see the list.`);
  process.exit(1);
}

if (matches.length > 1) {
  console.error(`"${needle}" matches ${matches.length} applications. Name one:`);
  for (const a of matches) console.error(`  ${line(a)}`);
  process.exit(1);
}

const application = matches[0];
const was = application.status ?? 'draft';

if (was === wanted) {
  console.log(`${application.id} is already ${wanted}. Nothing written.`);
  process.exit(0);
}

/* The whole record back, with one field changed. `createdAt` and `updatedAt`
   are the route's to set, and it does. */
const saved = await api('/api/admin/applications', {
  method: 'PUT',
  body: JSON.stringify({ application: { ...application, status: wanted } }),
});

if (!saved.ok) {
  console.error(saved.error || 'The save was refused.');
  /* The send gate. Each line is a finding the recruiter read raised and nobody
     answered, or a document nobody read back since it changed. Fix it on the
     document screen, or override there: a token cannot. */
  for (const reason of saved.reasons ?? []) console.error(`  - ${reason}`);
  process.exit(1);
}

console.log(`${application.id}: ${was} -> ${saved.application?.status ?? wanted}`);
