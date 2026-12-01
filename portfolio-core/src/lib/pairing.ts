/**
 * Paired browsers — one paste sets a browser extension up, and keeps it set up.
 *
 * ## The problem this replaces
 *
 * Connecting the Page Relay extension used to mean six fields: the server URL,
 * `INGEST_API_KEY`, `COMMAND_API_KEY`, two host allowlists and a switch. Every
 * one of them was a chance to paste the wrong key into the wrong box, and the
 * two keys are deliberately different values — precisely the pair of strings a
 * person will swap. Worse, rotating either key meant visiting every browser by
 * hand.
 *
 * A paired browser holds ONE secret. It exchanges that secret for the current
 * settings whenever it needs them: at pairing time, and again automatically
 * when a key it holds stops working. Rotating `INGEST_API_KEY` on the server is
 * now a redeploy and nothing else; every paired browser picks the new value up
 * on its next 401.
 *
 * ## What a device secret is worth
 *
 * It exchanges for both API keys and signs in to the assistant, which can run
 * steps in a paired browser. A lost one means unpairing and rotating both keys,
 * since unpairing does not cancel keys already copied. Two things nevertheless
 * make it better than pasting the raw keys into each browser, which is what it
 * replaces:
 *
 *  - **It is revocable, one browser at a time.** The API keys live in
 *    environment variables; revoking one means a redeploy, and it signs every
 *    other browser out too. Revoking a pairing is a click, and it is the only
 *    mechanism here that can take a single laptop offline.
 *  - **It is attributable.** `lastSeenAt` says when a pairing last asked for
 *    settings, so a browser you no longer own is visible rather than assumed.
 *
 * Because it is worth both keys, minting one is PASSWORD-ONLY. The route is
 * absent from `ROUTE_SCOPES` in `agent-tokens.ts`, so `scopeFor` returns null
 * and no agent token reaches it at any scope — the same fail-closed boundary
 * `backup`, `tokens` and `agents` sit behind, for the same reason: a credential
 * that mints credentials is not a limited credential.
 *
 * ## Why these do not expire
 *
 * An agent token must have an end date because it is held by a script somebody
 * will forget. A pairing is held by a browser its owner uses daily, and an
 * expiry would mean re-pairing every laptop on a schedule — the exact chore
 * this exists to delete. It dies by revocation instead, which is a decision
 * rather than a lapse. `lastSeenAt` is what makes a forgotten one findable.
 *
 * @see ./agent-tokens.ts — the same store/hash/show-once rules, different job
 */

import { getStore, KEYS } from './store';
import { randomToken, sha256Hex, toBase64Url } from './crypto';

/**
 * Recognisable at a glance in a log or a leaked file, the way `ghp_` is, and
 * distinct from `pfa_` so an agent token and a pairing cannot be mistaken for
 * one another in a paste.
 */
const SECRET_PREFIX = 'pfb_';

/**
 * What a browser last told us about itself.
 *
 * The server cannot read the extension's allowlists — that asymmetry is the
 * security model and it is not being softened here. So the browser REPORTS
 * them, and this is a report rather than a source of truth: it says what the
 * browser claimed at `lastSeenAt`, which is what the dashboard needs in order
 * to explain why a queued command did nothing. Nothing is enforced from it.
 */
export interface ReportedState {
  /** Hosts the browser says it will open and read. */
  readHosts: string[];
  /** Hosts it says it will also click and type on. */
  actHosts: string[];
  /** Whether the queue switch is on at the browser's end. */
  polling: boolean;
  /** Extension version, so a stale install is visible rather than mysterious. */
  version: string;
}

export interface PairedBrowser {
  id: string;
  /** SHA-256 of the device secret. The secret itself is never stored. */
  hash: string;
  label: string;
  createdAt: string;
  /** When this pairing last exchanged its secret for settings. */
  lastSeenAt: string | null;
  exchanges: number;
  revokedAt: string | null;
  /** Null until the browser has reported once. @see ReportedState */
  reported: ReportedState | null;
}

/* -------------------------------------------------------------------------- */
/* the pairing string                                                          */
/* -------------------------------------------------------------------------- */

/**
 * What the user actually copies: `<origin, base64url>.<secret>`.
 *
 * The origin travels inside it because the alternative is a second field, and
 * a second field is half the problem this file exists to remove. The extension
 * has to be told where to call home and there is nowhere else for it to learn
 * that from.
 *
 * `.` is the separator for the same reason `hashPassword` uses it: it never
 * appears in base64url output, so the split is unambiguous, and unlike `$` it
 * survives a trip through a .env file.
 */
export function pairingString(origin: string, secret: string): string {
  return `${toBase64Url(new TextEncoder().encode(origin))}.${secret}`;
}

/* -------------------------------------------------------------------------- */
/* the bundle                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Hosts a freshly paired browser will let the dashboard open and read.
 *
 * LinkedIn is here because reading job adverts is what the queue is for, and a
 * pairing that grants nothing needs a second setup step before it does
 * anything — which defeats the purpose. It is a real trade rather than a free
 * one: automated browsing of a logged-in LinkedIn session is the pattern their
 * anti-bot systems exist to catch. Two things keep it honest — Chrome's own
 * permission prompt names every host at pairing time, and the extension's
 * Settings panel narrows the list afterwards. The server proposes; the browser
 * disposes.
 */
export const DEFAULT_READ_HOSTS = ['linkedin.com'];

/**
 * Hosts it may also click and type on. Empty, and it stays empty.
 *
 * Reading a page you may already read is recoverable. Clicking is how an
 * application gets submitted and a message sent, so it is not something a
 * setup default gets to decide on anyone's behalf. Typed in by hand or not at
 * all.
 */
export const DEFAULT_ACT_HOSTS: string[] = [];

export interface PairingBundle {
  server: string;
  ingestKey: string;
  commandKey: string;
  readHosts: string[];
  actHosts: string[];
}

/* -------------------------------------------------------------------------- */
/* records                                                                     */
/* -------------------------------------------------------------------------- */

export async function createPairedBrowser(label: string): Promise<{ secret: string; record: PairedBrowser }> {
  // 256 bits. Nothing rate-limits a guess into non-existence; entropy is the
  // defence, the same as an agent token.
  const secret = `${SECRET_PREFIX}${randomToken(32)}`;

  const record: PairedBrowser = {
    id: randomToken(8),
    hash: await sha256Hex(secret),
    label: label.slice(0, 120),
    createdAt: new Date().toISOString(),
    lastSeenAt: null,
    exchanges: 0,
    revokedAt: null,
    reported: null,
  };

  // No TTL: see the note at the top of this file.
  await getStore().set(KEYS.pairedBrowser(record.hash), record, null);
  return { secret, record };
}

export async function listPairedBrowsers(): Promise<PairedBrowser[]> {
  const store = getStore();
  const keys = await store.keys(KEYS.pairedBrowserPrefix);
  const records = await Promise.all(keys.map((k) => store.get<PairedBrowser>(k)));
  return records
    .filter((r): r is PairedBrowser => r !== null)
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

/** Revokes. The record stays so the dashboard can still name what stopped working. */
export async function revokePairedBrowser(id: string): Promise<boolean> {
  const match = (await listPairedBrowsers()).find((b) => b.id === id);
  if (!match) return false;
  match.revokedAt = new Date().toISOString();
  await getStore().set(KEYS.pairedBrowser(match.hash), match, null);
  return true;
}

export async function deletePairedBrowser(id: string): Promise<boolean> {
  const match = (await listPairedBrowsers()).find((b) => b.id === id);
  if (!match) return false;
  await getStore().del(KEYS.pairedBrowser(match.hash));
  return true;
}

export type PairAuth =
  | { status: 'ok'; browser: PairedBrowser }
  | { status: 'unknown' | 'revoked'; browser: PairedBrowser | null };

/**
 * Resolves a presented device secret to its record.
 *
 * Lookup is by hash, so the work is identical whether the secret is real or
 * invented — there is no comparison to exit early from and nothing to learn by
 * timing it. Revocation is re-read on every exchange rather than baked into a
 * signed blob, which is what makes "revoke" mean *now*.
 */
export async function verifyPairedBrowser(secret: string): Promise<PairAuth> {
  if (!secret.startsWith(SECRET_PREFIX)) return { status: 'unknown', browser: null };

  const record = await getStore().get<PairedBrowser>(KEYS.pairedBrowser(await sha256Hex(secret)));
  if (!record) return { status: 'unknown', browser: null };
  if (record.revokedAt) return { status: 'revoked', browser: record };
  return { status: 'ok', browser: record };
}

/** Trims a browser's self-report to the shape and size the dashboard renders. */
export function sanitiseReport(input: unknown): ReportedState | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;

  const hosts = (value: unknown): string[] =>
    Array.isArray(value)
      ? [...new Set(value.filter((h): h is string => typeof h === 'string').map((h) => h.trim().toLowerCase()).filter(Boolean))].slice(0, 50)
      : [];

  return {
    readHosts: hosts(raw.readHosts),
    actHosts: hosts(raw.actHosts),
    polling: raw.polling === true,
    version: typeof raw.version === 'string' ? raw.version.slice(0, 32) : '',
  };
}

/**
 * Records an exchange, and whatever the browser said about itself.
 *
 * Best effort and deliberately not awaited on the happy path — a store hiccup
 * must not turn a working browser into a broken one.
 */
export async function touchPairedBrowser(seen: PairedBrowser, reported: ReportedState | null): Promise<void> {
  /* Read again: the caller's copy can be older than an unpair or a delete, and
     writing it back would undo either. */
  const record = await getStore().get<PairedBrowser>(KEYS.pairedBrowser(seen.hash));
  if (!record || record.revokedAt) return;
  record.lastSeenAt = new Date().toISOString();
  record.exchanges += 1;
  if (reported) record.reported = reported;
  await getStore().set(KEYS.pairedBrowser(record.hash), record, null);
}
