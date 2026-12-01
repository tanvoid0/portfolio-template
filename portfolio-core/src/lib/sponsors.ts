/**
 * Matching an employer's board name against the Home Office register of
 * licensed sponsors. Pure: the route downloads the register and holds it only
 * for the length of one request.
 *
 * Board names are not legal names ("Globex" is "Globex Bank Ltd", "Initech" is "Initech
 * Platform Ltd"), so an exact match is rare and a whole-word prefix recovers
 * most of the rest. A miss is `unknown`, never `no`: the register is a legal-name
 * list, and some employers are on it under names no board uses,
 * so a false "no" would hide a viable sponsor behind the default inbox filter.
 */

export type SponsorVerdict = { verdict: 'yes' | 'no' | 'unknown'; name?: string; note?: string };

/** Lower case, "&" as "and", punctuation to spaces, corporate suffixes dropped. */
export const normaliseName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !['ltd', 'limited', 'plc', 'llp', 'uk', 'group', 'holdings'].includes(w))
    .join(' ');

/** Normalised name to the first legal name seen for it. */
export const sponsorIndex = (legalNames: string[]): Map<string, string> => {
  const index = new Map<string, string>();
  for (const legal of legalNames) {
    const key = normaliseName(legal);
    if (key && !index.has(key)) index.set(key, legal);
  }
  return index;
};

const MIN_PREFIX = 4;

export function matchSponsor(name: string, index: Map<string, string>): SponsorVerdict {
  const key = normaliseName(name);
  const licensed = 'Licensed does not mean willing to sponsor this role.';
  const on = (legal: string) => `On the sponsor register as ${legal.replace(/\.+$/, '')}. ${licensed}`;
  const exact = key && index.get(key);
  if (exact) return { verdict: 'yes', name: exact, note: on(exact) };

  /* A whole-word prefix, and not a short one: "Apple" must not claim every
     "Apple Tree Nursery", and "Initech" must not claim "Initechnology". */
  const found: string[] = [];
  if (key.length >= MIN_PREFIX) {
    for (const [k, legal] of index) if (k.startsWith(`${key} `)) found.push(legal);
  }
  if (found.length === 1) {
    return { verdict: 'yes', name: found[0], note: on(found[0]) };
  }
  if (found.length > 1) {
    return {
      verdict: 'unknown',
      note: `Several register entries start with "${name}": ${found.slice(0, 3).join(', ')}. Check which is this employer.`,
    };
  }
  return { verdict: 'unknown', note: `Not found on the sponsor register as ${name}; check the legal name.` };
}

/** One CSV line, quotes and doubled quotes honoured. */
const csvLine = (line: string): string[] =>
  [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)|([^,]*)(?:,|$)/g)].map((m) => (m[1] ?? m[2] ?? '').replace(/""/g, '"'));

/**
 * Organisation names holding a licence on the Skilled Worker route. The register
 * has one row per route and rating, so a name repeats; the index dedupes.
 */
export function skilledWorkerNames(csv: string): string[] {
  const rows = csv.split(/\r?\n/);
  const head = csvLine(rows[0] ?? '').map((h) => h.trim().toLowerCase());
  const nameAt = head.findIndex((h) => h.startsWith('organisation'));
  const routeAt = head.findIndex((h) => h === 'route');
  if (nameAt < 0 || routeAt < 0) return [];
  const names: string[] = [];
  for (const row of rows.slice(1)) {
    const cells = csvLine(row);
    if (cells[routeAt]?.trim() === 'Skilled Worker' && cells[nameAt]) names.push(cells[nameAt].trim());
  }
  return names;
}
