import { readPrivateRecord, withFullName, writePrivateRecord } from './records';
import defaultPrivateData, { SCOPES, type PrivateData, type PrivateScope } from '@profile/data/private-default';

export async function getPrivateData(): Promise<PrivateData> {
  const stored = await readPrivateRecord<PrivateData>();
  if (stored) return stored;
  // Seed on first read so the dashboard opens with something to edit.
  await writePrivateRecord(defaultPrivateData);
  /* The one read that does not come back through `readPrivateRecord`, so it is
     the one that has to derive the name itself. Without this, the very first
     request against an empty database renders a CV with no name on it. */
  return withFullName(defaultPrivateData);
}

export async function setPrivateData(data: PrivateData): Promise<void> {
  data.updatedAt = new Date().toISOString();
  await writePrivateRecord(data);
}

/**
 * The wildcard grant: every scope the profile declares, including ones it
 * declares later.
 *
 * Stored as `*` rather than expanded at issue time, so a link issued as "the
 * whole record" still releases the whole record after a profile gains a slice.
 * The alternative — writing today's ids into the record — silently narrows an
 * old link the moment `SCOPES` grows, which is the opposite of what the person
 * issuing it chose.
 */
export const ALL_SCOPES = '*';

export type PrivateScopeGrant = PrivateScope | typeof ALL_SCOPES;

/** A grant list as concrete scope ids — what the record renderer and the owner's notification need. */
export function expandScopes(scopes: readonly string[]): PrivateScope[] {
  if (scopes.includes(ALL_SCOPES)) return SCOPES.map((s) => s.id);
  return scopes.filter((s): s is PrivateScope => SCOPES.some((known) => known.id === s));
}

/**
 * Returns only the slices a token is entitled to. This is the single point
 * where scope is enforced — the full object never leaves the function
 * otherwise.
 */
export function projectScopes(data: PrivateData, scopes: readonly string[]): Partial<PrivateData> {
  const out: Partial<PrivateData> = { accessNote: data.accessNote, updatedAt: data.updatedAt };
  // Which slices exist is the profile's business, so the grant is driven by the
  // profile's own SCOPES rather than a list of names written in here. A scope
  // this file has never heard of is still enforced, and a scope the profile
  // drops stops being granted, both without an edit.
  const held = expandScopes(scopes);
  for (const { id } of SCOPES) {
    if (held.includes(id)) Object.assign(out, { [id]: data[id] });
  }
  return out;
}

export { defaultPrivateData };
export type { PrivateData, PrivateScope };
