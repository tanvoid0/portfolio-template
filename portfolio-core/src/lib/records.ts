/**
 * The two records that have a shape: the public site content, and the private
 * token-gated record.
 *
 * Everything that reads or writes either of them goes through here, so there
 * is exactly one place that knows where they live. On MongoDB they are
 * Mongoose documents, validated against the profile's own model on every
 * write. On the dev file store they are JSON under a key, as before.
 *
 * The key/value store is still the right home for the rest — hashed tokens,
 * the capped audit log, counters, one-time codes. Those are keyed lookups with
 * a TTL, and a schema would buy them nothing.
 *
 * @see ../models/content.ts
 * @see ../models/private.ts
 * @see ./store.ts
 */

import { assertContent } from '@profile/data/schema';
import { mongoConfigured } from './mongo';
import { getStore, KEYS } from './store';
import type { Application } from './documents';
import type { JobDetail } from './jobs';

export async function readPublicContent<T>(): Promise<T | null> {
  if (!mongoConfigured()) return await getStore().get<T>(KEYS.publicContent);
  const { readContent } = await import('../models/content');
  return await readContent<T>();
}

export async function writePublicContent(content: object): Promise<void> {
  if (!mongoConfigured()) {
    assertContent(content);
    return await getStore().set(KEYS.publicContent, content);
  }
  const { writeContent } = await import('../models/content');
  await writeContent(content as Record<string, unknown>);
}

export async function clearPublicContent(): Promise<void> {
  if (!mongoConfigured()) return await getStore().del(KEYS.publicContent);
  const { clearContent } = await import('../models/content');
  await clearContent();
}

/* -------------------------------------------------------------------------- */
/* the name, which is two fields and reads as three                            */
/* -------------------------------------------------------------------------- */

/**
 * A whole name split into the two halves a form asks for.
 *
 * Last space wins: everything before it is the forename, the final token is the
 * surname, and a lone token is a forename with no surname.
 *
 * This is a GUESS and it is wrong for a good share of the world's names. A
 * Spanish double surname loses half of itself to the forename, a family-name-
 * first name comes out reversed, `van der` lands in the forename and `Jr.`
 * becomes a surname. What makes that acceptable is that the two fields are
 * editable in the dashboard, so a wrong split is visible and is a ten-second
 * fix — and that the rule ROUND-TRIPS: rejoining the halves always reproduces
 * the name it was given, so nothing that merely displays a full name can change
 * no matter how badly the split guessed.
 *
 * ponytail: last-space heuristic. The upgrade path is correcting it by hand in
 * the dashboard, not a name-parsing library.
 */
export function splitName(full: unknown): { firstName: string; lastName: string } {
  const trimmed = String(full ?? '').trim();

  /* A placeholder is not a name and must not be cut in half. Splitting
     "[enter this in the dashboard]" yields a surname of "dashboard]", which
     stops looking like a placeholder — and the dashboard's completeness meter
     then counts it as a filled field. @see `isPlaceholder` in `overview.ts`. */
  if (/^[[—]/.test(trimmed)) return { firstName: trimmed, lastName: '' };

  const parts = trimmed.split(/\s+/).filter(Boolean);
  return {
    firstName: parts.slice(0, -1).join(' ') || parts[0] || '',
    lastName: parts.length > 1 ? (parts.at(-1) as string) : '',
  };
}

const joinName = (contact: Record<string, unknown>): string =>
  [contact.firstName, contact.lastName].filter(Boolean).join(' ');

/**
 * Puts the derived `fullName` back on a record that was read.
 *
 * `firstName` and `lastName` are what is stored; `fullName` is computed from
 * them on the way out and stripped again on the way in, so the two can never
 * disagree. Many call sites read `contact.fullName` for
 * a CV heading, a letter signature and a filename, and none of them had to
 * change: it is a real own-enumerable string on every object that leaves here,
 * so it survives `JSON.stringify` out through `/api/access` as well.
 *
 * `|| contact.fullName` is the legacy arm. A record written before the split
 * has no parts and a stored name, and must keep showing that name in the window
 * between deploying this and running the migration.
 */
export function withFullName<T>(record: T): T {
  const contact = (record as { contact?: Record<string, unknown> })?.contact;
  if (!contact || typeof contact !== 'object') return record;
  return { ...record, contact: { ...contact, fullName: joinName(contact) || contact.fullName || '' } };
}

/**
 * Takes the derived `fullName` off a record about to be written, splitting it
 * into the two stored fields when — and only when — those fields are absent.
 *
 * That "absent" is key PRESENCE, not truthiness, and the difference is a bug.
 * The dashboard GETs the whole record, mutates one field in place and PUTs the
 * lot back, so a stale derived `fullName` rides along with every save. On a
 * truthiness test, clearing BOTH name boxes would look exactly like an
 * unmigrated record and the old name would be silently restored — the user
 * deletes their name, presses save, and it comes back. On a presence test only
 * a record that has never had the fields — a legacy document, or a backup
 * envelope predating the split — takes the splitting arm, which is precisely
 * the set that should be migrated.
 *
 * This is also why the migration script is nearly empty: writing a record back
 * unchanged migrates it, and doing it twice changes nothing.
 */
function withoutFullName<T>(record: T): T {
  const contact = (record as { contact?: Record<string, unknown> })?.contact;
  if (!contact || typeof contact !== 'object') return record;

  const { fullName, ...rest } = contact;
  const named = 'firstName' in rest || 'lastName' in rest ? rest : { ...rest, ...splitName(fullName) };
  return { ...record, contact: named };
}

export async function readPrivateRecord<T>(): Promise<T | null> {
  const raw = mongoConfigured()
    ? await (await import('../models/private')).readPrivate<T>()
    : await getStore().get<T>(KEYS.privateData);
  return raw === null || raw === undefined ? null : withFullName(raw);
}

export async function writePrivateRecord(record: object): Promise<void> {
  /* Stripped here rather than in `setPrivateData`, because this is the only
     point BOTH backends pass through and because the add is eight lines up.
     `getPrivateData` is not the sole reader — `backup.ts` and `overview.ts`
     call this directly — so deriving any higher would leave the name out of
     every exported envelope. */
  const stored = withoutFullName(record);
  if (!mongoConfigured()) return await getStore().set(KEYS.privateData, stored);
  const { writePrivate } = await import('../models/private');
  await writePrivate(stored as Record<string, unknown>);
}

/* -------------------------------------------------------------------------- */
/* the two lists, which stay in the key/value store                            */
/* -------------------------------------------------------------------------- */

/** The imported adverts. Nothing is stored until the first import, which reads as empty. */
export const readInbox = async (): Promise<JobDetail[]> => (await getStore().get<JobDetail[]>(KEYS.jobInbox)) ?? [];

/** The saved applications, for the same reason. */
export const readApplications = async (): Promise<Application[]> =>
  (await getStore().get<Application[]>(KEYS.applications)) ?? [];

/**
 * A saved application without its bodies: no `cv`, `letter` or `jobAd`, and a
 * flag for whether each document exists. What a list is read for is which row,
 * and the three it drops are most of a row's size; the whole one is a read by id
 * away.
 */
export const applicationRow = ({ cv, letter, jobAd, ...rest }: Application) => ({
  ...rest,
  hasCv: Boolean(cv),
  hasLetter: Boolean(letter),
});
