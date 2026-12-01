/**
 * Agent tokens — a scoped, expiring, revocable API credential for a program.
 *
 * ## Why this is not the access-token system
 *
 * `tokens.ts` already issues hashed, expiring, revocable secrets, and reusing
 * it was the obvious move. It is the wrong one. An `AccessToken`'s scopes name
 * SECTIONS OF A RECORD to show a human; an agent token's scopes name
 * CAPABILITIES OF AN API. Putting both vocabularies in one type means a single
 * mistake in scope handling turns a recruiter's read-only link into a write
 * credential for the whole site. They are kept apart for the same reason the
 * grant cookie carries `typ: 'grant'` — that discriminator exists because one
 * signed blob being mistaken for another is exactly the bug this codebase has
 * already had to close once.
 *
 * What IS reused is everything that does not encode meaning: the store, the
 * hashing, the TTL arithmetic, and the show-once-store-the-hash rule.
 *
 * ## Why this is not a second password
 *
 * The alternative people reach for is pasting the dashboard session cookie into
 * a script. That cookie is unscoped, lasts eight hours, cannot be revoked
 * without rotating `SESSION_SECRET` (which signs every recipient's grant cookie
 * too, so revoking one agent would sign every recruiter out mid-read), and it
 * ends up in shell history. An agent token is narrower than the password in
 * every direction: it holds only the scopes it has been given, it dies on a
 * date, it is revoked from the dashboard with one click, and every request it
 * makes is written down.
 *
 * Those scopes can be edited after the fact, from the dashboard and nowhere
 * else — see `amendAgentTokenScopes`. That is a convenience over revoke-and-
 * remint, not a loosening: the edit needs the password, so a token still
 * cannot widen itself, and the change is written to the same log as everything
 * else so the trail keeps meaning what it used to mean.
 *
 * ## The escalation boundary
 *
 * Three things an agent token can never do, at any scope — the wildcard grant
 * included, because these are not scopes at all — see `scopeFor()`:
 *
 *   - mint or revoke ACCESS tokens (`/api/admin/tokens`)
 *   - read or restore a BACKUP (`/api/admin/backup`)
 *   - mint another agent token (`/api/admin/agents`)
 *
 * Each of those is a path from a limited credential to an unlimited one: a
 * backup contains the private record in full, an access token releases it to
 * anyone holding the link, and minting agent tokens would let a narrow token
 * widen itself. They stay behind the password.
 *
 * @see ./auth.ts — `requireAdmin`, the one place this is enforced
 */

import { getStore, KEYS } from './store';
import { randomToken, sha256Hex } from './crypto';

/* -------------------------------------------------------------------------- */
/* scopes                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * What a token may do. Deliberately coarse: a vocabulary fine enough to need a
 * manual is a vocabulary nobody reads before ticking every box.
 *
 * `danger` drives the dashboard's styling and nothing else — it is a warning to
 * the person minting, not a second gate. Everything is off by default; the
 * decision about how much power an agent gets is made per token, at mint time,
 * by the person who owns the data.
 */
export const AGENT_SCOPES = [
  {
    id: 'content:read',
    label: 'Read public content',
    danger: false,
    note: 'The published record and the access log. The overview panel needs private:read as well.',
  },
  {
    id: 'content:write',
    label: 'Edit public content',
    danger: false,
    note: 'Saves a draft. Does NOT make it live — that is a separate scope.',
  },
  {
    id: 'publish',
    label: 'Publish (trigger a rebuild)',
    danger: true,
    note: 'Makes saved edits public and indexable. An outward-facing action.',
  },
  {
    id: 'private:read',
    label: 'Read the private record',
    danger: true,
    note: 'Home address, date of birth and phone number.',
  },
  {
    id: 'private:write',
    label: 'Edit the private record',
    danger: true,
    note: 'As above, with the ability to overwrite it.',
  },
  {
    id: 'documents',
    label: 'Generate documents and translations',
    danger: false,
    note: 'Calls the model API, so it spends credit. Needs private:read alongside it, because a generated CV carries your contact details.',
  },
  {
    id: 'jobs',
    label: 'Job adverts and applications',
    danger: false,
    note: 'Import, read and track applications. The fit assessment needs private:read alongside it.',
  },
  { id: 'repos', label: 'Read GitHub repositories', danger: false, note: 'Uses GITHUB_TOKEN, including private repos if it is scoped for them.' },
  {
    id: 'training:read',
    label: 'Export the training corpus',
    danger: true,
    note: 'Every decision the pipeline has recorded, as JSONL. Masked at capture and re-scanned on the way out, but it is still the shape of the record and every advert assessed.',
  },
  {
    id: 'captures',
    label: 'Read and delete browser captures',
    danger: false,
    note: 'Staging data scraped from third-party pages. Never a source of facts.',
  },
] as const;

export type AgentScope = (typeof AGENT_SCOPES)[number]['id'];

/**
 * The wildcard grant: every scope above, and every scope added after this token
 * was minted.
 *
 * It is STORED as `*` rather than expanded into today's list, and that is the
 * whole feature. An expanded list is a snapshot of a vocabulary — the moment a
 * new capability is added, a token minted as "everything" is quietly missing it
 * and the agent it belongs to starts failing on one route with no way to widen
 * itself. Storing the decision instead of its expansion means "all" keeps
 * meaning all.
 *
 * The cost is real and worth stating: this token inherits power its holder was
 * never shown. That is why it is the only grant marked `danger` on its own, why
 * the dashboard confirms it by name, and why it is still bounded — a wildcard
 * widens SCOPES, not ROUTES. The escalation boundary is drawn by routes being
 * absent from `ROUTE_SCOPES`, and `scopeFor` returns null for those before any
 * scope is compared. A `*` token cannot mint an agent token, mint an access
 * link, or read a backup, for exactly the same reason a bare one cannot.
 */
export const ALL_SCOPES = '*';

export type AgentScopeGrant = AgentScope | typeof ALL_SCOPES;

const VALID_SCOPES = new Set<string>(AGENT_SCOPES.map((s) => s.id));

export function sanitiseScopes(input: unknown): AgentScopeGrant[] {
  if (!Array.isArray(input)) return [];
  // The wildcard subsumes anything else ticked; keeping both would store a
  // stale list beside the decision that supersedes it.
  if (input.includes(ALL_SCOPES)) return [ALL_SCOPES];
  return [...new Set(input.filter((s): s is AgentScope => typeof s === 'string' && VALID_SCOPES.has(s)))];
}

/** Whether a held grant list satisfies one required scope. */
export function grants(held: readonly string[], scope: string): boolean {
  return held.includes(ALL_SCOPES) || held.includes(scope);
}

/* -------------------------------------------------------------------------- */
/* route → scope                                                               */
/* -------------------------------------------------------------------------- */

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Which scope each admin route and verb needs.
 *
 * This table is the whole authorisation model, in one place, so it can be read
 * in full in under a minute — which is the only way an authorisation model ever
 * actually gets audited.
 *
 * **A route absent from this table is refused to every agent token.** That is
 * the important property and it is deliberate: an admin route added next year
 * is password-only until somebody comes here and decides otherwise. The failure
 * mode of forgetting is a locked door, not an open one.
 *
 * An array means every scope in it is required, not any of them.
 */
const ROUTE_SCOPES: Record<string, Partial<Record<Method, AgentScope | AgentScope[]>>> = {
  '/api/admin/content': { GET: 'content:read', PUT: 'content:write', DELETE: 'content:write' },
  '/api/admin/log': { GET: 'content:read' },

  /* The blog. PUT saves a draft; with `?publish=1` it publishes or unpublishes,
     which `scopeFor` answers by adding `publish`. DELETE can take a live page
     down, so it always needs it. POST is for the model, which spends credit. */
  '/api/admin/blog': {
    GET: 'content:read',
    PUT: 'content:write',
    DELETE: ['content:write', 'publish'],
    POST: ['content:write', 'documents'],
  },
  '/api/admin/blog-media': {
    PUT: 'content:write',
  },

  /* The one route that asks for no scope, and says so with an empty list rather
     than by being absent: absent means refused. It tells a credential what it
     itself is (scopes, expiry, whether it renews) and nothing about any other,
     which is what lets an agent find out what to ask the owner for instead of
     discovering it from a 403. A token that is revoked, expired or unknown has
     already been turned away by `requireAdmin` before the route runs. */
  '/api/admin/whoami': { GET: [] },

  '/api/admin/private': { GET: 'private:read', PUT: 'private:write' },

  /* The three below reach the private record even though their obvious scope
     does not say so, so each carries `private:read` as well. A scope whose name
     does not describe what it discloses is worse than no scope: it is a wrong
     answer to the only question the person ticking it is asking.

     `generate` builds a CV and a cover letter from `getPrivateData()` and
     returns them, so the response carries the full name, the phone number and
     the letterhead's postal address. `translate` takes `scope: 'private'` and
     hands back the private fields to be translated. `overview` summarises the
     record: field names rather than values, but also the title and expiry date
     of every document in it.

     The cost is that a content-editing token cannot read the overview panel.
     That is the correct trade — an agent rewriting copy has no use for a
     document-expiry dashboard, and the alternative is a scope that lies. */
  '/api/admin/generate': { POST: ['documents', 'private:read'] },
  '/api/admin/translate': { GET: ['documents', 'private:read'], POST: ['documents', 'private:read'] },
  '/api/admin/overview': { GET: ['content:read', 'private:read'] },

  /* The adversarial read of a generated document. It carries `generate`'s pair
     for the same reason that one does: a critique is not a disclosure, but the
     whole record is what it checks the document's claims against, so it ships
     one to the model.

     `jobs` is the third because of what the route touches rather than what it
     returns. `id` reads the saved application's document and advert out of
     `KEYS.applications`, and filing the verdict writes that row back, which is
     the store `/api/admin/applications` guards with `jobs`. Scoping it to
     `documents` alone would hand a drafting token read and write on rows it has
     no scope to reach, by an id it can guess.

     The cost is that critiquing a document supplied inline, which touches no
     row at all, also needs `jobs`. That is the price of one table deciding per
     route rather than per request body, and the safe direction to pay it in. */
  '/api/admin/critique': { POST: ['documents', 'private:read', 'jobs'] },

  /* No private read here — this one renders the outbound mail templates from
     public content alone. */
  '/api/admin/email-preview': { GET: 'documents' },

  /* POST is the fit assessment, and it is the odd one out: it feeds the whole
     private record to the model as context for judging an advert. The verdict
     that comes back is not the record — but shipping a home address to a
     third-party API is an act a `jobs` token should not be able to perform
     quietly, so that one verb carries `private:read` and the board search, the
     inbox and the deletes do not. */
  '/api/admin/jobs': { GET: 'jobs', POST: ['jobs', 'private:read'], PUT: 'jobs', DELETE: 'jobs' },
  /* A saved CV or letter carries the telephone number and address, so reading
     them needs `private:read` as well. */
  '/api/admin/applications': { GET: ['jobs', 'private:read'], PUT: 'jobs', DELETE: 'jobs' },

  /* No `applications` scope exists: applications are guarded by `jobs`. Apply
     reads the private record for the standard answers and drafts with a model,
     so it carries `private:read` on both verbs. Sponsors and recheck only patch
     inbox and application rows. */
  '/api/admin/apply': { GET: ['jobs', 'private:read'], POST: ['jobs', 'private:read'] },
  '/api/admin/sponsors': { POST: 'jobs' },
  '/api/admin/recheck': { POST: 'jobs' },

  '/api/admin/github': { POST: 'repos' },

  /* Read-only, and its own scope rather than `jobs`. The rows are masked, but
     an export is the whole corpus in one response where the inbox is one
     advert at a time, and it reads the private record to run its leak scan.
     A token that may triage adverts should not get that by implication. */
  '/api/admin/training': { GET: 'training:read' },

  /* POST is the extension's, guarded by its own bearer key and never by this
     one. An agent gets the read and the delete. */
  '/api/admin/ingest': { GET: 'captures', DELETE: 'captures' },

  /* Two actions live behind one verb here — `publish` deploys, `seo-meta`
     rewrites and saves content. Rather than teach this table to read a request
     body, the route requires the scopes for both: a token allowed to call it is
     a token trusted with either outcome. */
  '/api/admin/fix': { POST: ['content:write', 'publish'] },
};

/** Trailing slashes are the same route; anything else is compared literally. */
const normalise = (pathname: string): string => pathname.replace(/(.)\/$/, '$1');

/**
 * The scopes a request needs, or `null` when no agent token may make it at all.
 *
 * `publish=1` on the content PUT is the one case where the URL changes the
 * answer: that query parameter turns a save into a deploy, so it pulls in the
 * publish scope on top of the write. Without this, `content:write` alone would
 * be enough to push copy live — which is precisely the separation the two
 * scopes exist to draw.
 */
export function scopeFor(method: string, pathname: string, search?: URLSearchParams): AgentScope[] | null {
  const table = ROUTE_SCOPES[normalise(pathname)];
  if (!table) return null;

  const entry = table[method.toUpperCase() as Method];
  if (!entry) return null;

  const required = Array.isArray(entry) ? [...entry] : [entry];
  if (search?.get('publish') === '1' && !required.includes('publish')) required.push('publish');
  return required;
}

/* -------------------------------------------------------------------------- */
/* records                                                                     */
/* -------------------------------------------------------------------------- */

export interface AgentToken {
  id: string;
  /** SHA-256 of the secret. The secret itself is never stored. */
  hash: string;
  label: string;
  scopes: AgentScopeGrant[];
  createdAt: string;
  /** Never null. A credential handed to a program has to have an end date. */
  expiresAt: string;
  /** Lifetime it was issued with, in days: the window each use slides expiry out to. Absent on older records. */
  ttlDays?: number;
  /**
   * The owner chose, at mint, that this one stays: each use slides expiry out
   * with no `ABSOLUTE_MAX_DAYS` ceiling, and a lapsed record is kept a month
   * rather than a week so Refresh still reaches it after a long idle gap. Only the
   * password-only mint route sets it. Absent on every older record, which behave
   * exactly as before.
   */
  standing?: boolean;
  lastUsedAt: string | null;
  uses: number;
  revokedAt: string | null;
  note: string;
}

/**
 * Recognisable at a glance in a log, a paste or a leaked file, the way
 * `ghp_` is. Secret scanners key off prefixes like this, and so does a person
 * skimming a diff for something that should not be in it.
 */
const TOKEN_PREFIX = 'pfa_';

/** Days a token may be issued for. Three months, so a long job hunt needs one paste. */
export const MAX_TTL_DAYS = 90;
export const DEFAULT_TTL_DAYS = 7;
/** What a standing token gets when the caller names no lifetime: the longest there is, since the owner said it should stay. */
export const STANDING_TTL_DAYS = MAX_TTL_DAYS;

/**
 * Sliding expiry: each use pushes `expiresAt` out to now plus the token's own
 * lifetime, so a token in daily use stays alive and an abandoned one still dies
 * on schedule. The hard ceiling is measured from creation and never moves, which
 * keeps "a credential a program holds has to have an end date" true: even a token
 * used every day has to be re-issued by then. A `standing` token is the owner
 * opting out of that ceiling, and only that: it still lapses after its lifetime
 * unused, and revoking it still ends it on the next request.
 */
export const ABSOLUTE_MAX_DAYS = 180;

/** Expired records linger briefly so the dashboard can still explain why a token stopped working. */
const EXPIRED_GRACE_SECONDS = 7 * 86_400;
/** A standing token is the one left idle over a holiday, so its lapsed record outlives a week. */
const STANDING_GRACE_SECONDS = 30 * 86_400;

/** How long the store keeps a record: until it expires, then the grace that applies to it. */
export function ttlSeconds(record: Pick<AgentToken, 'expiresAt' | 'standing'>): number {
  const remaining = (new Date(record.expiresAt).getTime() - Date.now()) / 1000;
  return Math.max(60, remaining + (record.standing ? STANDING_GRACE_SECONDS : EXPIRED_GRACE_SECONDS));
}

export async function createAgentToken(input: {
  label: string;
  scopes: AgentScopeGrant[];
  expiresInDays: number;
  note: string;
  standing?: boolean;
  /** Revoke every other live token carrying exactly this label, once this one is stored. */
  replaceLabel?: boolean;
  /** Revoke exactly this token, once the new one is stored. */
  replaceId?: string;
}): Promise<{ token: string; record: AgentToken; replaced: number }> {
  // 256 bits. Nothing rate-limits a guess into non-existence the way a
  // six-digit code needs; the entropy is the defence.
  const secret = `${TOKEN_PREFIX}${randomToken(32)}`;
  const hash = await sha256Hex(secret);

  const days = Math.min(Math.max(1, Math.floor(input.expiresInDays) || DEFAULT_TTL_DAYS), MAX_TTL_DAYS);

  const record: AgentToken = {
    id: randomToken(8),
    hash,
    label: input.label.slice(0, 120),
    scopes: input.scopes,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
    ttlDays: days,
    ...(input.standing ? { standing: true } : {}),
    lastUsedAt: null,
    uses: 0,
    revokedAt: null,
    note: input.note.slice(0, 500),
  };

  await getStore().set(KEYS.agentToken(hash), record, ttlSeconds(record));

  /* After the new one is stored, so a failure in between leaves two live tokens
     rather than none. A failure here is swallowed for the opposite reason: the
     secret is only in this response, and losing it to a store hiccup on the
     tidy-up would cost more than the old token left live. `replaced` says how
     many were actually revoked. */
  let replaced = 0;
  if (input.replaceId || input.replaceLabel) {
    try {
      for (const old of await listAgentTokens()) {
        const named = old.id === input.replaceId || (input.replaceLabel && old.label === record.label);
        if (old.id !== record.id && !old.revokedAt && named && (await revokeAgentToken(old.id))) replaced++;
      }
    } catch {
      // See above.
    }
  }
  return { token: secret, record, replaced };
}

export async function listAgentTokens(): Promise<AgentToken[]> {
  const store = getStore();
  const keys = await store.keys(KEYS.agentTokenPrefix);
  const records = await Promise.all(keys.map((k) => store.get<AgentToken>(k)));
  return records
    .filter((r): r is AgentToken => r !== null)
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

export async function revokeAgentToken(id: string): Promise<boolean> {
  const match = (await listAgentTokens()).find((t) => t.id === id);
  if (!match) return false;
  match.revokedAt = new Date().toISOString();
  await getStore().set(KEYS.agentToken(match.hash), match, ttlSeconds(match));
  return true;
}

/**
 * Re-scopes a live token in place, and reports what changed.
 *
 * ## Why this is not an escalation path
 *
 * It reads as one, so it is worth being explicit. This widens a credential, and
 * the whole point of the boundary above is that a credential cannot widen
 * itself. Both remain true, because the only caller is `PATCH
 * /api/admin/agents`, and that route is absent from `ROUTE_SCOPES` — so
 * `scopeFor` returns null for it and `requireAdmin` refuses every agent token
 * that reaches it, wildcard included. Amending is therefore exactly as
 * password-gated as minting, and grants the password nothing it did not
 * already have: revoke the token, mint a replacement with the wider scopes.
 * This is that pair of acts without the re-paste.
 *
 * **If this function ever acquires a second caller, check that caller's entry
 * in `ROUTE_SCOPES` first.** A mapped route calling this is the escalation the
 * design spent three unreachable routes preventing.
 *
 * ## What it refuses
 *
 * A revoked token stays revoked — revocation is terminal, and a "revoke" that
 * an edit can undo is not a revocation. An expired one stays expired for the
 * same reason: re-scoping a dead credential produces something that still does
 * not work, and a UI that lets you do it is a UI that lies about why.
 */
export async function amendAgentTokenScopes(
  id: string,
  scopes: AgentScopeGrant[],
): Promise<{ ok: true; record: AgentToken; from: AgentScopeGrant[] } | { ok: false; reason: 'missing' | 'revoked' | 'expired' }> {
  const match = (await listAgentTokens()).find((t) => t.id === id);
  if (!match) return { ok: false, reason: 'missing' };
  if (match.revokedAt) return { ok: false, reason: 'revoked' };
  if (new Date(match.expiresAt).getTime() <= Date.now()) return { ok: false, reason: 'expired' };

  const from = match.scopes;
  match.scopes = scopes;
  /* The hash is the key and the secret does not change, so the token in
     somebody's `.env` keeps working and simply means something else now. That
     is the entire convenience being bought here. */
  await getStore().set(KEYS.agentToken(match.hash), match, ttlSeconds(match));
  return { ok: true, record: match, from };
}

/**
 * Restarts a token's clock without changing its secret, so whatever holds it
 * keeps working. Same gate as `amendAgentTokenScopes`: the only caller is the
 * password-only `PATCH /api/admin/agents`, so a token can never refresh itself
 * past the ceiling that sliding expiry enforces. Revoked stays revoked; an
 * expired token can be refreshed while its record still lingers (the grace
 * period: a week, or a month for a standing token), which is the "it just
 * lapsed" case this exists for.
 */
export async function refreshAgentToken(
  id: string,
): Promise<{ ok: true; record: AgentToken } | { ok: false; reason: 'missing' | 'revoked' }> {
  const match = (await listAgentTokens()).find((t) => t.id === id);
  if (!match) return { ok: false, reason: 'missing' };
  if (match.revokedAt) return { ok: false, reason: 'revoked' };

  const days = Math.min(match.ttlDays || DEFAULT_TTL_DAYS, MAX_TTL_DAYS);
  match.ttlDays = days;
  match.expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  await getStore().set(KEYS.agentToken(match.hash), match, ttlSeconds(match));
  return { ok: true, record: match };
}

export async function deleteAgentToken(id: string): Promise<boolean> {
  const match = (await listAgentTokens()).find((t) => t.id === id);
  if (!match) return false;
  await getStore().del(KEYS.agentToken(match.hash));
  return true;
}

/* -------------------------------------------------------------------------- */
/* verification                                                                */
/* -------------------------------------------------------------------------- */

export type AgentAuth =
  | { status: 'ok'; token: AgentToken }
  | { status: 'unknown' | 'revoked' | 'expired'; token: AgentToken | null };

/**
 * Resolves a presented secret to its record and applies expiry and revocation.
 *
 * Lookup is by hash, so the work done is identical whether the secret is real
 * or invented — there is no comparison to exit early from, and therefore
 * nothing to learn by timing this. Revocation and expiry are re-read here on
 * every request rather than baked into a signed blob, which is what makes
 * "revoke" mean *now* rather than *when the current one lapses*.
 */
export async function verifyAgentToken(secret: string): Promise<AgentAuth> {
  if (!secret.startsWith(TOKEN_PREFIX)) return { status: 'unknown', token: null };

  const record = await getStore().get<AgentToken>(KEYS.agentToken(await sha256Hex(secret)));
  if (!record) return { status: 'unknown', token: null };

  if (record.revokedAt) return { status: 'revoked', token: record };
  if (new Date(record.expiresAt).getTime() < Date.now()) return { status: 'expired', token: record };
  return { status: 'ok', token: record };
}

/** New expiry after a use: now + the token's original lifetime, never earlier than before, and never past the ceiling unless the token is standing. */
export function slidExpiry(record: Pick<AgentToken, 'createdAt' | 'expiresAt' | 'ttlDays' | 'standing'>, now: number): string {
  const created = new Date(record.createdAt).getTime();
  const current = new Date(record.expiresAt).getTime();
  const lifetime = (record.ttlDays || DEFAULT_TTL_DAYS) * 86_400_000;
  const ceiling = record.standing ? Infinity : created + ABSOLUTE_MAX_DAYS * 86_400_000;
  return new Date(Math.max(current, Math.min(now + lifetime, ceiling))).toISOString();
}

/**
 * Records that a token was used. Best effort, and deliberately not awaited by
 * the guard on the happy path — a store hiccup must not turn an authorised
 * request into a failed one.
 */
export async function touchAgentToken(record: AgentToken): Promise<void> {
  try {
    const now = Date.now();
    /* Re-read before writing: `record` is as old as the request, and writing it
       back would undo a revoke that landed since. Revoke wins, always. The store
       has no compare-and-set, so a revoke inside this read-write gap can still
       lose; that window is milliseconds, not the length of a request. */
    const current = await getStore().get<AgentToken>(KEYS.agentToken(record.hash));
    if (!current || current.revokedAt) return;
    const next: AgentToken = { ...current, uses: (current.uses ?? 0) + 1, lastUsedAt: new Date(now).toISOString() };
    next.expiresAt = slidExpiry(current, now);
    await getStore().set(KEYS.agentToken(record.hash), next, ttlSeconds(next));
  } catch {
    // See above.
  }
}

/* -------------------------------------------------------------------------- */
/* audit                                                                       */
/* -------------------------------------------------------------------------- */

export interface AgentLogEntry {
  at: string;
  tokenId: string;
  label: string;
  method: string;
  path: string;
  outcome: 'allowed' | 'denied' | 'expired' | 'revoked' | 'unknown' | 'amended' | 'refreshed';
  /** The scope that was missing, when the outcome was `denied`. */
  missing?: string;
  /**
   * What the scopes were before an `amended` entry, and what they became.
   *
   * Without this the log stops answering the question it exists to answer.
   * Every other entry is a request a token MADE, and reading one back means
   * looking up that token's scopes to know what it was permitted to do. The
   * moment scopes can change, that lookup returns today's answer to a question
   * about last week. The change itself has to be in the trail or the trail is
   * quietly wrong.
   */
  from?: string[];
  to?: string[];
}

const MAX_LOG_ENTRIES = 300;

/**
 * Every request an agent token makes, allowed or refused.
 *
 * Refusals matter more than successes here: a token being told no is either a
 * script that needs a wider scope or a credential being probed, and the two
 * look different in a list. Failures are swallowed — an audit trail that can
 * break the request it is describing is worse than a gap in the trail.
 *
 * ponytail: one store write per admin request made with a token. Fine for an
 * agent doing tens of calls; if something ever drives thousands, batch it or
 * log refusals only.
 */
export async function appendAgentLog(entry: AgentLogEntry): Promise<void> {
  try {
    await getStore().push(KEYS.agentLogList, entry, MAX_LOG_ENTRIES);
  } catch {
    // See above.
  }
}

export async function readAgentLog(): Promise<AgentLogEntry[]> {
  try {
    return await getStore().list<AgentLogEntry>(KEYS.agentLogList, MAX_LOG_ENTRIES);
  } catch {
    return [];
  }
}
