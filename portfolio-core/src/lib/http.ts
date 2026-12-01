/** Shared helpers for the API routes. */

const NO_STORE = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  Vary: 'Cookie',
};

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE, ...extraHeaders },
  });
}

export function fail(status: number, message: string, extra: Record<string, unknown> = {}): Response {
  return json({ ok: false, error: message, ...extra }, status);
}

export function ok(data: Record<string, unknown> = {}): Response {
  return json({ ok: true, ...data });
}

/**
 * Server-sent events, with the same no-store guarantees as `json`.
 *
 * `X-Accel-Buffering` is what stops a reverse proxy holding the whole response
 * back until it closes — without it a stream still arrives, just all at once at
 * the end, which is indistinguishable from not streaming at all.
 */
export function eventStream(stream: ReadableStream<Uint8Array>): Response {
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...NO_STORE,
    },
  });
}

/**
 * Best-effort client identifier for rate limiting. Never used for anything
 * security-critical on its own — but the login limiter is the only thing
 * standing between a single password and an offline-speed guessing run, so it
 * must not be forgeable.
 *
 * Order matters. `x-vercel-forwarded-for` and `x-real-ip` are written by the
 * edge and overwrite anything the client sent, so they are the only two
 * trustworthy sources. `x-forwarded-for` is a list that a proxy APPENDS to:
 * the left-most entry is whatever the client claimed, and the right-most is
 * the one the nearest trusted hop added — which is why the fallback reads from
 * the end rather than the start.
 */
export function clientId(request: Request): string {
  const header = (name: string): string | null => request.headers.get(name)?.trim() || null;

  return (
    header('x-vercel-forwarded-for') ||
    header('x-real-ip') ||
    header('x-forwarded-for')?.split(',').pop()?.trim() ||
    'unknown'
  );
}

/**
 * Rejects cross-site posts that slipped past SameSite cookies.
 *
 * Compares the Origin header against the host this request actually arrived
 * on — NOT against the configured canonical site URL, which would reject
 * localhost during development and every Vercel preview deployment.
 *
 * Host comparison (rather than full origin) tolerates the http/https
 * difference introduced by Vercel's TLS-terminating proxy. Cross-site
 * protection still holds, because an attacker cannot forge the host.
 */
export function sameOriginOk(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true; // same-origin navigations legitimately omit Origin

  /* A bearer credential with no cookie alongside it cannot be a cross-site
     request riding an ambient one — that combination is what this check exists
     to catch, and neither half of it is present. Most HTTP clients omit Origin
     entirely and never reach this line; the ones that set it (some fetch
     polyfills, some proxies) would otherwise get an unexplainable 403 on a
     request that is not a CSRF shape at all.
       Both halves are load-bearing. Without the cookie test a third-party page
     could add an `Authorization` header to a `credentials: 'include'` request
     and skip the origin check while still riding the session cookie. In a
     browser that request becomes a preflight this app never answers, so it is
     already blocked — but a defence that only holds because of something two
     layers away is a defence worth writing down rather than relying on. */
  if (/^Bearer\s+/i.test(request.headers.get('authorization') || '') && !request.headers.get('cookie')) {
    return true;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }

  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (host) return originHost === host;

  try {
    return originHost === new URL(request.url).host;
  } catch {
    return false;
  }
}

/** Reads a cookie without pulling in a parser dependency. */
export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      const raw = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        // Malformed percent-encoding (`%zz`) throws rather than returning
        // something usable. The raw value still fails signature verification
        // downstream, which is the correct outcome — a 500 is not.
        return raw;
      }
    }
  }
  return null;
}

/**
 * Caps request bodies so a large POST cannot exhaust function memory.
 *
 * Reads the stream directly rather than `request.text()` so the cap is
 * enforced as bytes arrive. `Content-Length` alone is not load-bearing —
 * chunked transfer encoding omits it, which would otherwise let the full body
 * buffer before the length was ever checked.
 */
export async function readJsonBody<T>(request: Request, maxBytes = 512 * 1024): Promise<T | null> {
  const declared = Number.parseInt(request.headers.get('content-length') || '0', 10);
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(body)) as T;
  } catch {
    return null;
  }
}
