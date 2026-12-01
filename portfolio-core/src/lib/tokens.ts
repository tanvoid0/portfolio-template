import { getStore, KEYS } from './store';
import { randomToken, sha256Hex } from './crypto';
import type { PrivateScopeGrant } from './private-data';

/**
 * Access tokens.
 *
 * The token itself is shown exactly once, at creation. Only its SHA-256 hash is
 * persisted, so a dump of the store does not yield working links — the same
 * reasoning as storing password hashes rather than passwords.
 */

export interface AccessToken {
  id: string;
  /** SHA-256 of the token; also the storage key suffix. */
  hash: string;
  label: string;
  organisation: string;
  /** Scope ids, or the single wildcard `*` — see `expandScopes` in `private-data.ts`. */
  scopes: PrivateScopeGrant[];
  createdAt: string;
  expiresAt: string | null;
  maxViews: number | null;
  views: number;
  lastSeenAt: string | null;
  revokedAt: string | null;
  note: string;
  /**
   * When set, redeeming the link also requires proving control of this exact
   * address, so a forwarded link is useless on its own.
   */
  recipientEmail: string;
  requireEmail: boolean;
}

export interface AccessLogEntry {
  at: string;
  tokenId: string;
  label: string;
  outcome: 'granted' | 'expired' | 'revoked' | 'exhausted' | 'unknown' | 'unverified';
  /** Coarse client hint only — never a raw IP address. */
  agent: string;
  country: string;
}

const MAX_LOG_ENTRIES = 300;

/**
 * How long an expired token stays readable before the store drops it.
 *
 * Without a TTL nothing here is ever collected: every link ever issued is
 * SCANned and fetched on each dashboard load, forever. With too short a TTL an
 * expired link vanishes from the list the moment it lapses, and "expired" is
 * something the owner needs to *see* to understand why an agency is asking for
 * a new one. A month covers that conversation.
 */
const EXPIRED_TOKEN_GRACE_SECONDS = 30 * 86_400;

/**
 * Seconds until this record should disappear from the store, or null for a
 * link with no expiry, which is only removed by hand.
 */
function tokenTtl(record: Pick<AccessToken, 'expiresAt'>): number | null {
  if (!record.expiresAt) return null;
  const remaining = (new Date(record.expiresAt).getTime() - Date.now()) / 1000;
  // Already expired: still keep it for the grace period rather than writing a
  // TTL of zero, which Redis would reject.
  return Math.max(60, remaining + EXPIRED_TOKEN_GRACE_SECONDS);
}

/**
 * Views as the counter knows them.
 *
 * `null` means no counter exists yet — either the link has never been opened,
 * or it predates views moving out of the record. Both cases fall back to the
 * mirror on the record, which is correct for the first and the best available
 * answer for the second.
 */
async function readViews(hash: string, record: AccessToken): Promise<number> {
  const raw = await getStore().get<number>(KEYS.tokenViews(hash));
  return Number(raw === null ? record.views : raw) || 0;
}

export async function createToken(input: {
  label: string;
  organisation: string;
  scopes: PrivateScopeGrant[];
  expiresInDays: number | null;
  maxViews: number | null;
  note: string;
  recipientEmail: string;
  requireEmail: boolean;
}): Promise<{ token: string; record: AccessToken }> {
  const store = getStore();
  // 128 bits. The code travels as a path segment now rather than a fragment, so
  // a shorter link is worth having; this is still far beyond guessable, and the
  // redemption route is rate limited on top.
  const secret = randomToken(16);
  const hash = await sha256Hex(secret);

  const record: AccessToken = {
    id: randomToken(8),
    hash,
    label: input.label.slice(0, 120),
    organisation: input.organisation.slice(0, 120),
    scopes: input.scopes,
    createdAt: new Date().toISOString(),
    expiresAt:
      input.expiresInDays && input.expiresInDays > 0
        ? new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString()
        : null,
    maxViews: input.maxViews && input.maxViews > 0 ? input.maxViews : null,
    views: 0,
    lastSeenAt: null,
    revokedAt: null,
    note: input.note.slice(0, 500),
    recipientEmail: input.recipientEmail.slice(0, 200).trim().toLowerCase(),
    requireEmail: input.requireEmail,
  };

  await store.set(KEYS.token(hash), record, tokenTtl(record));
  return { token: secret, record };
}

export async function listTokens(): Promise<AccessToken[]> {
  const store = getStore();
  const keys = await store.keys(KEYS.tokenPrefix);
  const records = await Promise.all(keys.map((k) => store.get<AccessToken>(k)));
  const present = records.filter((r): r is AccessToken => r !== null);

  // Overlay the authoritative view counts here, so nothing downstream — the
  // dashboard, the backup export — has to know views live in their own key.
  const views = await Promise.all(present.map((r) => readViews(r.hash, r)));

  return (
    present
      .map((record, i) => ({ ...record, views: views[i]! }))
      // `createdAt` is defaulted rather than assumed: a restored backup only has
      // to carry an id, a hash and scopes to be accepted, so a hand-edited file
      // can legitimately reach here without one. Sorting must not be what
      // discovers that.
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
  );
}

export async function revokeToken(id: string): Promise<boolean> {
  const store = getStore();
  const tokens = await listTokens();
  const match = tokens.find((t) => t.id === id);
  if (!match) return false;
  match.revokedAt = new Date().toISOString();
  await store.set(KEYS.token(match.hash), match, tokenTtl(match));
  return true;
}

export async function deleteToken(id: string): Promise<boolean> {
  const store = getStore();
  const tokens = await listTokens();
  const match = tokens.find((t) => t.id === id);
  if (!match) return false;
  await store.del(KEYS.token(match.hash));
  // Leaving the counter behind would resurrect as a spent view count if the
  // same hash were ever written again by a restore.
  await store.del(KEYS.tokenViews(match.hash));
  return true;
}

/**
 * Writes a complete token record, views included. Used by a restore, which owns
 * the record rather than modifying it, and which must put the view count back
 * into the counter as well as the mirror — otherwise a restored one-view link
 * that had already been spent would open again.
 */
export async function writeToken(record: AccessToken): Promise<void> {
  const store = getStore();
  const ttl = tokenTtl(record);
  await store.set(KEYS.token(record.hash), record, ttl);
  await store.set(KEYS.tokenViews(record.hash), Number(record.views) || 0, ttl);
}

export type RedeemResult =
  | { status: 'granted'; token: AccessToken }
  | { status: 'expired' | 'revoked' | 'exhausted' | 'unknown' | 'unverified'; token: AccessToken | null };

/**
 * Applies every gate to a token identified by hash, without spending anything.
 * Lookup cost is identical for valid and invalid tokens, so this leaks nothing
 * by timing.
 */
export async function checkTokenByHash(hash: string): Promise<RedeemResult> {
  const record = await getStore().get<AccessToken>(KEYS.token(hash));

  if (!record) return { status: 'unknown', token: null };

  // The counter, not the mirror on the record, decides whether views are spent.
  const token: AccessToken = { ...record, views: await readViews(hash, record) };

  if (token.revokedAt) return { status: 'revoked', token };
  if (token.expiresAt && new Date(token.expiresAt).getTime() < Date.now()) {
    return { status: 'expired', token };
  }
  if (token.maxViews !== null && token.views >= token.maxViews) {
    return { status: 'exhausted', token };
  }
  return { status: 'granted', token };
}

/** As above, addressed by the secret itself. Used before a code is sent out. */
export async function checkToken(secret: string): Promise<RedeemResult> {
  return checkTokenByHash(await sha256Hex(secret));
}

/**
 * Spends one view and returns the record. Called once per grant — when the link
 * is exchanged for a session cookie — so reloading the record page no longer
 * counts against `maxViews`.
 *
 * The view is spent with INCR and the limit is judged on what INCR returns, not
 * on what was read a moment earlier. That ordering is the whole point: two
 * requests arriving together on a one-view link get 1 and 2 back, and only the
 * first is granted. Checking first and writing after would grant both.
 */
export async function consumeToken(secret: string, { emailVerified = false } = {}): Promise<RedeemResult> {
  const store = getStore();
  const hash = await sha256Hex(secret);

  // Revocation and expiry are decided from the record; neither is a counter, so
  // reading them before the increment costs nothing in correctness.
  const result = await checkTokenByHash(hash);
  if (result.status !== 'granted') return result;

  /* Refused here, not by each caller: a forwarded link is useless on its own
     only if no route can skip the code. Only the route that checked the code
     passes `emailVerified`. */
  if (result.token.requireEmail && !emailVerified) return { status: 'unverified', token: result.token };

  const record = result.token;
  const viewsKey = KEYS.tokenViews(hash);
  const ttl = tokenTtl(record);

  // One-time seed for links issued before views moved into their own key, and
  // for records written by a restore. `result.token.views` already reflects the
  // counter when one exists, so this only ever runs when it does not.
  if ((await store.get<number>(viewsKey)) === null && record.views > 0) {
    await store.set(viewsKey, record.views, ttl);
  }

  const views = await store.incr(viewsKey, ttl);

  if (record.maxViews !== null && views > record.maxViews) {
    // Lost the race. The over-count is deliberately left in place: it is a
    // record of an attempt to spend, and clamping it back would reopen the gap
    // this increment exists to close.
    return { status: 'exhausted', token: { ...record, views: record.maxViews } };
  }

  /* Read again just before writing: a revoke or a delete may have landed since
     the first read, and writing that copy back would undo it. */
  const current = await store.get<AccessToken>(KEYS.token(hash));
  if (!current) return { status: 'unknown', token: null };
  if (current.revokedAt) return { status: 'revoked', token: current };

  const spent: AccessToken = { ...current, views, lastSeenAt: new Date().toISOString() };
  // Mirror, for the dashboard and the backup file. The counter above is truth.
  await store.set(KEYS.token(hash), spent, ttl);
  return { status: 'granted', token: spent };
}

/* -------------------------------------------------------------------------- */
/* access log                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Moves a pre-existing log out of the single JSON blob it used to live in and
 * into the list. Runs at most once for real — after the first pass the legacy
 * key is gone and this costs one GET of a key that does not exist.
 *
 * It has to happen before the first LPUSH on a store that still holds the old
 * value, because the two are different Redis types under the same name.
 */
async function migrateLegacyLog(): Promise<void> {
  const store = getStore();
  const legacy = await store.get<AccessLogEntry[]>(KEYS.accessLogLegacy);
  if (!Array.isArray(legacy) || legacy.length === 0) return;

  // Oldest first, so the newest entry ends up at the head of the list.
  for (const entry of [...legacy].reverse()) {
    await store.push(KEYS.accessLogList, entry, MAX_LOG_ENTRIES);
  }
  await store.del(KEYS.accessLogLegacy);
}

export async function appendAccessLog(entry: AccessLogEntry): Promise<void> {
  try {
    await migrateLegacyLog();
    await getStore().push(KEYS.accessLogList, entry, MAX_LOG_ENTRIES);
  } catch {
    // Logging must never break the response to a legitimate agency.
  }
}

export async function readAccessLog(): Promise<AccessLogEntry[]> {
  try {
    await migrateLegacyLog();
  } catch {
    // A failed migration must not hide the entries that did make it across.
  }
  return await getStore().list<AccessLogEntry>(KEYS.accessLogList, MAX_LOG_ENTRIES);
}

/** Used by a restore, which owns the whole log rather than adding to it. */
export async function replaceAccessLog(entries: AccessLogEntry[]): Promise<void> {
  const store = getStore();
  await store.del(KEYS.accessLogLegacy);
  await store.del(KEYS.accessLogList);
  for (const entry of [...entries].slice(0, MAX_LOG_ENTRIES).reverse()) {
    await store.push(KEYS.accessLogList, entry, MAX_LOG_ENTRIES);
  }
}

/** Reduces a User-Agent string to a coarse label — no fingerprinting value. */
export function coarseAgent(userAgent: string | null): string {
  if (!userAgent) return 'unknown';
  const ua = userAgent.toLowerCase();
  const os = ua.includes('windows')
    ? 'Windows'
    : ua.includes('iphone') || ua.includes('ipad')
      ? 'iOS'
      : ua.includes('mac os')
        ? 'macOS'
        : ua.includes('android')
          ? 'Android'
          : ua.includes('linux')
            ? 'Linux'
            : 'other';
  const browser = ua.includes('edg/')
    ? 'Edge'
    : ua.includes('chrome/')
      ? 'Chrome'
      : ua.includes('firefox/')
        ? 'Firefox'
        : ua.includes('safari/')
          ? 'Safari'
          : 'other';
  return `${browser} / ${os}`;
}
