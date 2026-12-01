/**
 * Tiny key/value abstraction.
 *
 *  - MongoDB, when `DATABASE_URI` is set. It is where the content and private
 *    records live too, so a deployment needs one database rather than two
 *    services.
 *  - A JSON file under `.data/` (git-ignored) otherwise — development only,
 *    and `getStore()` refuses it on Vercel rather than losing data quietly.
 *
 * These keys are the parts of the app that genuinely are key/value: hashed
 * access tokens, the capped audit log, view counters, rate-limit windows,
 * one-time codes. They are keyed lookups with a TTL and an atomic counter, and
 * a schema buys them nothing. The two records that DO have a shape — the
 * public content and the private record — are Mongoose documents instead.
 *
 * @see ../models/content.ts
 * @see ../models/private.ts
 */

import { mongo, mongoConfigured } from './mongo';

export interface Store {
  get<T>(key: string): Promise<T | null>;
  /** `ttlSeconds` null (the default) means the key never expires on its own. */
  set<T>(key: string, value: T, ttlSeconds?: number | null): Promise<void>;
  del(key: string): Promise<void>;
  keys(prefix: string): Promise<string[]>;
  /**
   * Increment and return the new value, atomically.
   *
   * This is the only primitive here that is safe under concurrency, so it is
   * what every limit in the app is ultimately decided by: rate-limit windows,
   * view counts and verification attempts. A read-modify-write on a plain key
   * loses one of two simultaneous updates, which for a view limit means both
   * requests observing "one view left" and both being granted.
   */
  incr(key: string, ttlSeconds: number | null): Promise<number>;
  /**
   * Prepend to a capped list, atomically. Used for the access log, where
   * read-append-write would silently drop entries when two links are opened at
   * the same moment — exactly the case an audit log exists to record.
   */
  push<T>(key: string, value: T, max: number): Promise<void>;
  /** Newest first, at most `max` entries. */
  list<T>(key: string, max: number): Promise<T[]>;
}

/* -------------------------------------------------------------------------- */
/* MongoDB driver                                                              */
/* -------------------------------------------------------------------------- */

/**
 * One document per key in a `kv` collection.
 *
 *   { _id, v?: string, n?: number, items?: string[], expiresAt?: Date | null }
 *
 * `v` holds a JSON string for ordinary values, `n` a bare number for counters
 * and `items` the newest-first list. Keeping them apart is what lets `incr`
 * and `push` be single atomic operations rather than read-modify-write.
 */
interface KvDoc {
  _id: string;
  v?: string;
  n?: number;
  items?: string[];
  expiresAt?: Date | null;
}

/**
 * Upper bound for a prefix scan.
 *
 * A `^prefix` regex would work too and would need escaping, because `.` and
 * `*` are both legal in a key here. A range on `_id` needs none, and uses the
 * primary index rather than scanning.
 */
const PREFIX_END = String.fromCharCode(0xffff);

function expiryDate(ttlSeconds: number | null): Date | null {
  return ttlSeconds !== null && ttlSeconds > 0 ? new Date(Date.now() + ttlSeconds * 1000) : null;
}

/** Mongo's TTL reaper runs about once a minute, so reads filter for themselves. */
function live(now: Date) {
  return { $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }] };
}

function createMongoStore(): Store {
  // Inferred rather than imported: `mongodb` is mongoose's dependency, not
  // this package's, so naming its types directly would not resolve.
  let pending: ReturnType<typeof open> | null = null;

  async function open() {
    const mongoose = await mongo();
    const col = mongoose.connection.db!.collection<KvDoc>('kv');
    // Idempotent, and cheap after the first call. This is what actually
    // deletes expired keys; the read filters above only hide them meanwhile.
    await col.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    return col;
  }

  function kv() {
    pending ??= open().catch((err) => {
      pending = null;
      throw err;
    });
    return pending;
  }

  return {
    async get<T>(key: string) {
      const col = await kv();
      const doc = await col.findOne({ _id: key, ...live(new Date()) });
      if (!doc) return null;
      // A counter reads back as the bare number Redis INCR would have left.
      if (typeof doc.n === 'number') return doc.n as T;
      if (doc.v == null) return null;
      try {
        return JSON.parse(doc.v) as T;
      } catch {
        return null;
      }
    },
    async set<T>(key: string, value: T, ttlSeconds: number | null = null) {
      const col = await kv();
      // A number goes where `incr` reads it, or the next increment of a restored
      // counter would start again from one.
      const counter = typeof value === 'number';
      await col.updateOne(
        { _id: key },
        {
          $set: { ...(counter ? { n: value } : { v: JSON.stringify(value) }), expiresAt: expiryDate(ttlSeconds) },
          // A key written as a value must stop being a counter or a list.
          $unset: { ...(counter ? { v: '' } : { n: '' }), items: '' },
        },
        { upsert: true },
      );
    },
    async del(key: string) {
      const col = await kv();
      await col.deleteOne({ _id: key });
    },
    async keys(prefix: string) {
      const col = await kv();
      const found = await col
        .find({ _id: { $gte: prefix, $lt: prefix + PREFIX_END }, ...live(new Date()) }, { projection: { _id: 1 } })
        .toArray();
      return found.map((d) => d._id);
    },
    async incr(key: string, ttlSeconds: number | null) {
      const col = await kv();
      const fresh = expiryDate(ttlSeconds);
      // An aggregation-pipeline update, so the whole thing is one atomic step:
      // a read-then-write here would lose one of two simultaneous increments,
      // which for a view limit means both requests seeing "one view left" and
      // both being granted.
      const doc = await col.findOneAndUpdate(
        { _id: key },
        [
          {
            $set: {
              // A key past its expiry that the reaper has not reached yet must
              // count as absent, exactly as Redis would treat it.
              _dead: { $and: [{ $ne: ['$expiresAt', null] }, { $lt: ['$expiresAt', '$$NOW'] }] },
            },
          },
          {
            $set: {
              // A number `set` before it was written to `n` is still a string in `v`.
              n: {
                $cond: [
                  '$_dead',
                  1,
                  { $add: [{ $ifNull: ['$n', { $convert: { input: '$v', to: 'int', onError: 0, onNull: 0 } }] }, 1] },
                ],
              },
              // Only on creation. Re-arming the expiry on every hit would let
              // a steady stream of requests hold a rate-limit window open.
              expiresAt: { $cond: ['$_dead', fresh, { $ifNull: ['$expiresAt', fresh] }] },
            },
          },
          { $unset: ['_dead', 'v'] },
        ],
        { upsert: true, returnDocument: 'after' },
      );
      return doc?.n ?? 1;
    },
    async push<T>(key: string, value: T, max: number) {
      const col = await kv();
      await col.updateOne(
        { _id: key },
        {
          // `$position: 0` prepends and `$slice` caps, in one operation — the
          // append a read-modify-write would drop when two links are opened at
          // the same moment, which is exactly what an audit log exists to record.
          $push: { items: { $each: [JSON.stringify(value)], $position: 0, $slice: max } },
          $setOnInsert: { expiresAt: null },
        },
        { upsert: true },
      );
    },
    async list<T>(key: string, max: number) {
      const col = await kv();
      const doc = await col.findOne({ _id: key, ...live(new Date()) });
      const out: T[] = [];
      for (const item of (doc?.items ?? []).slice(0, max)) {
        try {
          out.push(JSON.parse(item) as T);
        } catch {
          // One corrupt entry must not take the whole log with it.
        }
      }
      return out;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Local file driver (development only)                                        */
/* -------------------------------------------------------------------------- */

interface FileRecord {
  value: string;
  expiresAt?: number;
}

function createFileStore(): Store {
  // Relative to the site's own directory, and each site is its own repository
  // — so this is already one store per person, the same separation production
  // gets from giving every deployment its own database.
  const dir = process.env.PORTFOLIO_DATA_DIR || '.data';
  const file = `${dir}/store.json`;

  /**
   * Every operation runs to completion before the next one starts.
   *
   * Each of them is a read of the whole file, a change, and a write back, with
   * awaits in between — so two overlapping calls would interleave and the
   * second would write over the first. That is exactly the lost update Redis
   * INCR exists to prevent, and without this the development store would
   * quietly disagree with production about whether a view limit holds.
   *
   * A single in-process chain is enough because this driver only ever runs
   * under one `astro dev` or one self-check.
   */
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const run = queue.then(operation, operation);
    // Swallow on the chain only — the caller still sees the rejection.
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function fs() {
    return await import('node:fs/promises');
  }

  async function readAll(): Promise<Record<string, FileRecord>> {
    try {
      const { readFile } = await fs();
      const raw = await readFile(file, 'utf8');
      const data = JSON.parse(raw) as Record<string, FileRecord>;
      const now = Date.now();
      // Drop anything that has aged out.
      for (const [k, v] of Object.entries(data)) {
        if (v.expiresAt && v.expiresAt < now) delete data[k];
      }
      return data;
    } catch {
      return {};
    }
  }

  async function writeAll(data: Record<string, FileRecord>): Promise<void> {
    const { mkdir, writeFile } = await fs();
    await mkdir(dir, { recursive: true });
    // 0600 — readable only by the owning user.
    await writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  }

  return {
    get<T>(key: string) {
      return serial(async () => {
        const data = await readAll();
        const rec = data[key];
        if (!rec) return null;
        try {
          return JSON.parse(rec.value) as T;
        } catch {
          return null;
        }
      });
    },
    set<T>(key: string, value: T, ttlSeconds: number | null = null) {
      return serial(async () => {
        const data = await readAll();
        data[key] = {
          value: JSON.stringify(value),
          ...(ttlSeconds !== null && ttlSeconds > 0 ? { expiresAt: Date.now() + ttlSeconds * 1000 } : {}),
        };
        await writeAll(data);
      });
    },
    del(key: string) {
      return serial(async () => {
        const data = await readAll();
        delete data[key];
        await writeAll(data);
      });
    },
    keys(prefix: string) {
      return serial(async () => {
        const data = await readAll();
        return Object.keys(data).filter((k) => k.startsWith(prefix));
      });
    },
    incr(key: string, ttlSeconds: number | null) {
      return serial(async () => {
        const data = await readAll();
        const existing = data[key];
        // Stored as a bare number, matching what Redis INCR leaves behind, so
        // `get` on a counter reads the same in both drivers.
        const current = existing ? Number(JSON.parse(existing.value)) || 0 : 0;
        const next = current + 1;
        data[key] = {
          value: JSON.stringify(next),
          // An existing expiry is kept: re-arming it on every increment would
          // let a steady stream of requests hold a rate-limit window open.
          ...(existing?.expiresAt
            ? { expiresAt: existing.expiresAt }
            : ttlSeconds !== null && ttlSeconds > 0
              ? { expiresAt: Date.now() + ttlSeconds * 1000 }
              : {}),
        };
        await writeAll(data);
        return next;
      });
    },
    push<T>(key: string, value: T, max: number) {
      return serial(async () => {
        const data = await readAll();
        const existing = data[key];
        let items: unknown[] = [];
        if (existing) {
          try {
            const parsed = JSON.parse(existing.value);
            if (Array.isArray(parsed)) items = parsed;
          } catch {
            // Treat an unreadable list as empty rather than refusing to append.
          }
        }
        items.unshift(value);
        data[key] = { value: JSON.stringify(items.slice(0, max)) };
        await writeAll(data);
      });
    },
    list<T>(key: string, max: number) {
      return serial(async () => {
        const data = await readAll();
        const existing = data[key];
        if (!existing) return [];
        try {
          const parsed = JSON.parse(existing.value);
          return Array.isArray(parsed) ? (parsed.slice(0, max) as T[]) : [];
        } catch {
          return [];
        }
      });
    },
  };
}

/* -------------------------------------------------------------------------- */

let cached: Store | null = null;

export function getStore(): Store {
  if (cached) return cached;
  if (mongoConfigured()) {
    cached = createMongoStore();
    return cached;
  }
  // `VERCEL` is a platform flag rather than app configuration, so it stays out
  // of the env schema and is read straight from the runtime.
  if (process.env.VERCEL) {
    // The file driver writes to a serverless function's ephemeral disk: issued
    // access links and every dashboard edit would silently disappear between
    // invocations. Fail loudly instead — callers that can degrade (the build's
    // content lookup) already catch this.
    throw new Error('No database binding: set DATABASE_URI to a MongoDB connection string.');
  }
  cached = createFileStore();
  return cached;
}

/** True when running against a real database rather than the dev file fallback. */
export function hasPersistentStore(): boolean {
  return mongoConfigured();
}

/** True only when deployed to Vercel with no database attached — the file fallback is expected locally. */
export function isMissingStoreOnVercel(): boolean {
  return Boolean(process.env.VERCEL) && !hasPersistentStore();
}

export const KEYS = {
  privateData: 'private:data',
  publicContent: 'content:public',
  /* When the record was last saved, and when a build last shipped it. Kept
     beside the content rather than inside it: `PUT /api/admin/content` replaces
     that document wholesale from a client payload, so a field stored in it
     would be echoed back and overwritten by the very request meant to update
     it. */
  contentState: 'content:state',
  token: (hash: string) => `token:${hash}`,
  tokenPrefix: 'token:',
  /**
   * Views live outside the token record so they can be spent with INCR. The
   * record still carries a `views` mirror for display and export; this counter
   * is what the limit is actually decided by.
   */
  tokenViews: (hash: string) => `views:${hash}`,
  /** A list key. The `log:access` string key it replaced is migrated on read. */
  accessLogList: 'log:entries',
  accessLogLegacy: 'log:access',
  applications: 'apps:list',
  /**
   * Adverts put here by something other than the board search — an agent with
   * a job-board tool of its own, most often. One key, same bargain as
   * `applications`: a person triages tens of adverts, not thousands.
   */
  jobInbox: 'jobs:inbox',
  /** Blog posts on the dev file store; Mongo has a document each. @see ./blog/store.ts */
  posts: 'blog:posts',
  /** One blog image per key, dev file store only. @see ./blog/media.ts */
  media: (id: string) => `blog:media:${id}`,
  /**
   * Agent API tokens. A separate namespace from `token:` on purpose — those
   * release sections of a record to a person, these grant capabilities to a
   * program, and a SCAN that returned both would be one `as` away from treating
   * one as the other. @see ./agent-tokens.ts
   */
  agentToken: (hash: string) => `agent:${hash}`,
  agentTokenPrefix: 'agent:',
  /** A list key, same shape as `accessLogList`. */
  agentLogList: 'log:agent',
  /**
   * Paired browsers. A third namespace rather than a flag on `agent:`, for the
   * same reason that keeps `token:` and `agent:` apart: a pairing exchanges for
   * the extension's API keys and carries no scopes at all, so a SCAN returning
   * both would be one `as` away from reading a pairing as a scoped credential.
   * @see ./pairing.ts
   */
  pairedBrowser: (hash: string) => `browser:${hash}`,
  pairedBrowserPrefix: 'browser:',
  verifyCode: (tokenId: string) => `otp:${tokenId}`,
  verifyAttempts: (tokenId: string) => `otpn:${tokenId}`,
  rateLimit: (bucket: string, id: string) => `rl:${bucket}:${id}`,
} as const;
