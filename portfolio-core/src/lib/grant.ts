/**
 * Grant sessions.
 *
 * An access link is redeemed exactly once, at `/r/<code>`. What the recipient
 * keeps afterwards is a signed, HttpOnly cookie — not the token. That buys
 * three things the old fragment-carrying link could not:
 *
 *  - the token survives email transport, because it sits in a path segment
 *    rather than a `#fragment` that link rewriters and copy-paste discard;
 *  - it appears in exactly one request, then never again — no Referer leak, no
 *    repeated exposure in browser history;
 *  - a reload no longer spends a view, because views are counted per grant.
 *
 * The cookie stores the token's hash, so every request re-reads the record and
 * an expiry or a revocation takes effect immediately for a session already in
 * progress.
 */

import { getStore, KEYS } from './store';
import { randomBytes, sha256Hex, signSession, verifySession, timingSafeEqual, type Expiring } from './crypto';
import { sessionSecret } from './auth';
import { readCookie } from './http';

export const GRANT_COOKIE = '__Host-pf_grant';

/** Long enough to read and print the record; short enough to be a session. */
const GRANT_TTL_SECONDS = 12 * 60 * 60;

const CODE_TTL_SECONDS = 15 * 60;
const CODE_MAX_ATTEMPTS = 5;

interface GrantPayload extends Expiring {
  /**
   * Discriminator. This cookie is signed with the dashboard's key, so without
   * a type tag the two are interchangeable to anything that only checks the
   * signature. See `readGrantCookie` and `getSession`.
   */
  typ: 'grant';
  /** SHA-256 of the access token this grant was issued for. */
  hash: string;
  iat: number;
}

/* -------------------------------------------------------------------------- */
/* grant cookie                                                                */
/* -------------------------------------------------------------------------- */

export async function createGrantCookie(hash: string, expiresAt: string | null): Promise<string> {
  const now = Math.floor(Date.now() / 1000);

  // Never outlive the token itself: a 12-hour session must not extend a link
  // that expires in one.
  const tokenExp = expiresAt ? Math.floor(new Date(expiresAt).getTime() / 1000) : Infinity;
  const exp = Math.min(now + GRANT_TTL_SECONDS, tokenExp);
  const maxAge = Math.max(0, exp - now);

  const token = await signSession<GrantPayload>({ typ: 'grant', hash, iat: now, exp }, sessionSecret());

  // SameSite=Lax, not Strict: the recipient arrives from a link in their mail
  // client, so the cookie has to survive a cross-site top-level navigation.
  // Lax covers exactly that case and nothing more.
  return [
    `${GRANT_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ].join('; ');
}

export function clearGrantCookie(): string {
  return `${GRANT_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

/** Returns the token hash a valid grant cookie carries, or null. */
export async function readGrantCookie(request: Request): Promise<string | null> {
  const raw = readCookie(request, GRANT_COOKIE);
  if (!raw) return null;
  try {
    const payload = await verifySession<GrantPayload>(raw, sessionSecret());
    // Symmetric to `getSession`: a dashboard session cookie must not read as a
    // grant either. It carries no `hash`, but say so rather than rely on that.
    return payload?.typ === 'grant' ? payload.hash : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* email verification codes                                                    */
/* -------------------------------------------------------------------------- */

interface CodeRecord {
  codeHash: string;
  expiresAt: number;
}

/** Six digits, uniformly distributed — `% 10` on random bytes would not be. */
function sixDigitCode(): string {
  let out = '';
  while (out.length < 6) {
    for (const b of randomBytes(6)) {
      if (b < 250 && out.length < 6) out += String(b % 10);
    }
  }
  return out;
}

/**
 * Also strips CR/LF: this value ends up as a nodemailer `to:` address (via
 * `AccessToken.recipientEmail`), and a stray newline there is a header
 * injection attempt, not a real address.
 */
export function normaliseEmail(value: string): string {
  return value.replace(/[\r\n]+/g, '').trim().toLowerCase();
}

/**
 * Compares a supplied address against the one the link was issued to.
 * Exact match only — an agency that needs two people needs two links, which is
 * the whole point of a per-recipient link.
 */
export function emailMatches(supplied: string, allowed: string): boolean {
  return Boolean(allowed) && timingSafeEqual(normaliseEmail(supplied), normaliseEmail(allowed));
}

/**
 * The stored code outlives the window it is valid for by a minute, so that a
 * code submitted right on the boundary is reported as expired rather than as
 * never issued. Everything is judged against `expiresAt`; the TTL only decides
 * when the store stops carrying it.
 */
const CODE_KEY_TTL_SECONDS = CODE_TTL_SECONDS + 60;

/** Issues a code for a token and returns it for delivery. Overwrites any prior code. */
export async function issueCode(tokenId: string): Promise<string> {
  const store = getStore();
  const code = sixDigitCode();
  const record: CodeRecord = {
    codeHash: await sha256Hex(code),
    expiresAt: Date.now() + CODE_TTL_SECONDS * 1000,
  };
  await store.set(KEYS.verifyCode(tokenId), record, CODE_KEY_TTL_SECONDS);
  // A newly issued code starts with a full allowance of attempts.
  await store.del(KEYS.verifyAttempts(tokenId));
  return code;
}

export type CodeResult = 'ok' | 'invalid' | 'expired' | 'exhausted';

/**
 * Attempts are counted with INCR, before the comparison, and the allowance is
 * judged on what INCR returns. Guesses submitted in parallel therefore take
 * distinct numbers instead of overwriting each other's count, which is what a
 * six-digit secret needs from a five-attempt limit for it to mean anything.
 */
export async function checkCode(tokenId: string, supplied: string): Promise<CodeResult> {
  const store = getStore();
  const key = KEYS.verifyCode(tokenId);
  const record = await store.get<CodeRecord>(key);

  if (!record) return 'expired';
  if (record.expiresAt < Date.now()) {
    await store.del(key);
    return 'expired';
  }

  const attempt = await store.incr(KEYS.verifyAttempts(tokenId), CODE_KEY_TTL_SECONDS);
  if (attempt > CODE_MAX_ATTEMPTS) {
    await store.del(key);
    return 'exhausted';
  }

  if (!timingSafeEqual(await sha256Hex(supplied.trim()), record.codeHash)) {
    return 'invalid';
  }

  // Single use — a correct code is spent whether or not the grant that follows
  // succeeds.
  await store.del(key);
  await store.del(KEYS.verifyAttempts(tokenId));
  return 'ok';
}

export const CODE_TTL_MINUTES = CODE_TTL_SECONDS / 60;
