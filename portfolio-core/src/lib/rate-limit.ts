import { getStore, KEYS } from './store';
import { sha256Hex } from './crypto';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfter: number;
}

export interface RateLimitPolicy {
  limit: number;
  /** Window length in seconds. */
  window: number;
  /**
   * What to do when the store cannot be reached.
   *
   * `true` lets the request through: correct where the limiter protects a
   * resource rather than a secret, and where refusing would lock the owner out
   * of their own dashboard during an outage they are trying to fix.
   *
   * `false` refuses: correct where the limiter IS the defence. A six-digit
   * verification code is guessable in an afternoon without one, so a storage
   * outage has to close that door rather than hold it open. Those routes need
   * the store to answer anything useful in any case, so failing closed costs a
   * legitimate recipient nothing they were not already going to lose.
   */
  failOpen: boolean;
}

/**
 * Fixed-window counter. Crude but effective against credential stuffing and
 * token brute-forcing, and it costs a single round trip.
 *
 * The identifier is hashed before it becomes a key so raw IP addresses are
 * never written to storage.
 */
export async function rateLimit(
  bucket: string,
  identifier: string,
  policy: RateLimitPolicy,
): Promise<RateLimitResult> {
  const id = (await sha256Hex(identifier)).slice(0, 24);
  const window = Math.floor(Date.now() / 1000 / policy.window);
  const key = KEYS.rateLimit(bucket, `${id}:${window}`);

  let count: number;
  try {
    // getStore() is inside the try too — a missing database binding must not turn
    // every request into a 500 before the route can report the real problem.
    count = await getStore().incr(key, policy.window);
  } catch {
    return policy.failOpen
      ? { allowed: true, remaining: policy.limit, retryAfter: 0 }
      : { allowed: false, remaining: 0, retryAfter: policy.window };
  }

  return {
    allowed: count <= policy.limit,
    remaining: Math.max(0, policy.limit - count),
    retryAfter:
      count > policy.limit ? policy.window - (Math.floor(Date.now() / 1000) % policy.window) : 0,
  };
}

export const LIMITS = {
  /** Admin login — deliberately tight, and closed when it cannot count: it is the defence. */
  login: { limit: 8, window: 900, failOpen: false },
  /**
   * The same window, counted across every client at once.
   *
   * Per-IP limiting only slows an attacker who has one address. This is the
   * backstop for one who has a thousand: eight guesses each is unlimited
   * guessing in aggregate, and a single password is all that stands behind it.
   * Set well above what one person signing in could ever reach.
   *
   * The price: somebody with several addresses can use the shared allowance up
   * and keep the owner out until the quarter hour ends, again and again. Being
   * kept out is the better failure than unlimited guessing.
   */
  loginGlobal: { limit: 60, window: 900, failOpen: false },
  /** Token redemption — generous enough for a real agency, tight enough to stop guessing. */
  access: { limit: 40, window: 60, failOpen: false },
  /** Email verification. Tight: this is the gate a forwarded link has to pass. */
  verify: { limit: 10, window: 600, failOpen: false },
  /** Codes sent for one link, whoever asks: caps the mail and the fresh guesses each code brings. */
  verifySend: { limit: 5, window: 3600, failOpen: false },
  /** Views and downloads counted in a day, across everyone. Past it, nothing more is counted. */
  countAll: { limit: 2000, window: 86_400, failOpen: false },
  /** Authenticated dashboard writes. */
  admin: { limit: 120, window: 60, failOpen: true },
  /** Model calls. Authenticated already; this caps the bill, not an attacker. */
  generate: { limit: 20, window: 300, failOpen: true },
  /**
   * GitHub reads. Authenticated already; this protects the token's own hourly
   * budget, which is shared with every build on the same account.
   */
  github: { limit: 30, window: 300, failOpen: true },
  /**
   * Captures from the browser extension. Bearer-key authenticated already, so
   * this caps how fast a stuck extension can fill the collection rather than
   * guarding the key. Capturing is a deliberate button press; nobody presses it
   * thirty times in five minutes.
   */
  ingest: { limit: 30, window: 300, failOpen: true },
  /**
   * The browser extension polling for commands.
   *
   * Generous, because this is a loop rather than a person: an alarm every
   * thirty seconds is 10 polls in five minutes, and two browsers running the
   * extension double it. Set well above that so normal operation never trips
   * it, while a runaway loop still meets a ceiling.
   */
  commands: { limit: 120, window: 300, failOpen: true },
  /**
   * Requests made with an agent token.
   *
   * `failOpen: false`, unlike every other authenticated limiter here. The
   * reasoning that lets `admin` fail open — refusing would lock the owner out
   * of the dashboard during an outage they are trying to fix — does not
   * transfer: the caller is a script, not a person, and a script has nothing to
   * fix. A store outage should close a machine credential rather than hold it
   * open. It costs nothing real either, because the store being unreachable is
   * the store the agent came to read.
   *
   * Higher than `admin` because an agent rewriting a record makes a burst of
   * calls where a person makes one.
   */
  agent: { limit: 240, window: 60, failOpen: false },
} as const satisfies Record<string, RateLimitPolicy>;
