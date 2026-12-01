/**
 * Crypto helpers built entirely on the Web Crypto API, which is available in
 * both the Vercel Node runtime and `astro dev`. No third-party crypto deps.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

const PBKDF2_ITERATIONS = 310_000; // OWASP guidance for PBKDF2-HMAC-SHA256
const KEY_LENGTH_BITS = 256;

/* -------------------------------------------------------------------------- */
/* encoding                                                                    */
/* -------------------------------------------------------------------------- */

export function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** 256 bits of entropy, URL-safe. Used for access tokens and secrets. */
export function randomToken(bytes = 32): string {
  return toBase64Url(randomBytes(bytes));
}

/* -------------------------------------------------------------------------- */
/* comparison                                                                  */
/* -------------------------------------------------------------------------- */

/** Constant-time string comparison — no early exit on first differing byte. */
export function timingSafeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  // Compare lengths without branching out early; length itself is not secret.
  let diff = ab.length ^ bb.length;
  const max = Math.max(ab.length, bb.length);
  for (let i = 0; i < max; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

/* -------------------------------------------------------------------------- */
/* hashing                                                                     */
/* -------------------------------------------------------------------------- */

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* -------------------------------------------------------------------------- */
/* password hashing (admin login)                                              */
/* -------------------------------------------------------------------------- */

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    key,
    KEY_LENGTH_BITS,
  );
  return new Uint8Array(bits);
}

/**
 * Produces `pbkdf2.<iterations>.<salt-b64url>.<hash-b64url>`.
 *
 * The separator is `.` rather than the conventional `$` on purpose: dotenv
 * expands `$NAME` sequences inside .env files, which silently truncated the
 * hash to `pbkdf2` + iterations. `.` never appears in base64url output, so it
 * is an unambiguous delimiter.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2.${PBKDF2_ITERATIONS}.${toBase64Url(salt)}.${toBase64Url(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('.');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number.parseInt(parts[1]!, 10);
  if (!Number.isFinite(iterations) || iterations < 1000) return false;
  let salt: Uint8Array;
  try {
    salt = fromBase64Url(parts[2]!);
  } catch {
    return false;
  }
  const candidate = await pbkdf2(password, salt, iterations);
  return timingSafeEqual(toBase64Url(candidate), parts[3]!);
}

/* -------------------------------------------------------------------------- */
/* signed session cookies (HMAC-SHA256)                                        */
/* -------------------------------------------------------------------------- */

export interface SessionPayload {
  /**
   * Discriminator, not decoration. The grant cookie is signed with the same
   * key, so this is what stops one being replayed as the other — see
   * `getSession` and `readGrantCookie`.
   */
  sub: 'admin';
  iat: number;
  exp: number;
  /** Double-submit CSRF token bound to this session. */
  csrf: string;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

/** Any signed cookie payload; `exp` is seconds since the epoch. */
export interface Expiring {
  exp: number;
}

export async function signSession<T extends Expiring>(payload: T, secret: string): Promise<string> {
  const body = toBase64Url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body));
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifySession<T extends Expiring = SessionPayload>(
  token: string,
  secret: string,
): Promise<T | null> {
  const dot = token.lastIndexOf('.');
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);

  let valid: boolean;
  try {
    valid = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromBase64Url(sig) as BufferSource, enc.encode(body));
  } catch {
    return null;
  }
  if (!valid) return null;

  try {
    const payload = JSON.parse(dec.decode(fromBase64Url(body))) as T;
    if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
