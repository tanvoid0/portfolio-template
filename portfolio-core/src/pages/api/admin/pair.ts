import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { fail, ok, json, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import {
  DEFAULT_ACT_HOSTS,
  DEFAULT_READ_HOSTS,
  createPairedBrowser,
  deletePairedBrowser,
  listPairedBrowsers,
  pairingString,
  revokePairedBrowser,
  sanitiseReport,
  touchPairedBrowser,
  verifyPairedBrowser,
  type PairingBundle,
} from '../../../lib/pairing';
import { str } from '../../../lib/format';

export const prerender = false;

/**
 * Pairing a browser extension, and keeping it paired.
 *
 * ## The verbs, and who may call them
 *
 * | Verb     | Caller             | Credential          |
 * |----------|--------------------|---------------------|
 * | `GET`    | the dashboard      | password            |
 * | `POST`   | the dashboard      | password            |
 * | `PUT`    | a paired browser   | its device secret   |
 * | `PATCH`  | the dashboard      | password            |
 * | `DELETE` | the dashboard      | password            |
 *
 * `PUT` is the odd one and the whole point: it is the only verb here a browser
 * calls, and it hands back both API keys to whoever presents a valid device
 * secret. Everything else mints, lists or revokes, and all of it stays behind
 * the password.
 *
 * ## Password-only, and not by a rule written here
 *
 * This route is absent from `ROUTE_SCOPES` in `agent-tokens.ts`, so `scopeFor`
 * returns null and `requireAdmin` refuses every agent token that reaches it,
 * including one holding every scope there is. That is the fail-closed default
 * doing its job rather than a special case. A pairing exchanges for both keys
 * and signs in to the assistant, which can run steps in a paired browser: the
 * escalation `commands.ts` keeps behind the password, by a different door.
 *
 * ## Why `PUT` is not itself a hole
 *
 * It discloses two secrets, so the questions worth asking are how a caller gets
 * a valid device secret and what happens when one leaks. It gets one by being
 * given it, once, by somebody holding the password. When one leaks it is
 * revoked from the dashboard, individually, and takes effect on the next
 * exchange — which is strictly better than the alternative it replaces, where
 * the raw keys were pasted into every browser and revoking meant rotating an
 * environment variable and redeploying.
 *
 * @see ../../../lib/pairing.ts — what a device secret is worth, at length
 */

const MIN_KEY_LENGTH = 32;

/**
 * The settings a paired browser runs on.
 *
 * Read per call through `getSecret` rather than snapshotted at module load, for
 * the reason `ingest.ts` gives: the self-check sets and clears these mid-run.
 */
function bundle(origin: string): PairingBundle | { error: string } {
  const ingestKey = getSecret('INGEST_API_KEY') || '';
  const commandKey = getSecret('COMMAND_API_KEY') || '';

  /* Refused rather than handed over half-configured. A browser that paired
     with an empty command key looks connected and silently never runs a
     command, which is a far worse afternoon than being told now. */
  if (!ingestKey || ingestKey.length < MIN_KEY_LENGTH) {
    return { error: `INGEST_API_KEY is not configured, or is shorter than ${MIN_KEY_LENGTH} characters.` };
  }
  if (!commandKey || commandKey.length < MIN_KEY_LENGTH) {
    return { error: `COMMAND_API_KEY is not configured, or is shorter than ${MIN_KEY_LENGTH} characters.` };
  }
  if (ingestKey === commandKey) {
    return { error: 'INGEST_API_KEY and COMMAND_API_KEY must be different values.' };
  }

  return {
    server: origin,
    ingestKey,
    commandKey,
    readHosts: DEFAULT_READ_HOSTS,
    actHosts: DEFAULT_ACT_HOSTS,
  };
}

/* -------------------------------------------------------------------------- */

/** The paired browsers, for the dashboard's Browsers tab and the Assistant's strip. */
export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  // The stored hash is a credential verifier and never leaves the server, the
  // same as a password hash — see `tokens.ts` GET.
  const browsers = (await listPairedBrowsers()).map(({ hash, ...rest }) => rest);

  return json({ ok: true, browsers, defaultReadHosts: DEFAULT_READ_HOSTS, defaultActHosts: DEFAULT_ACT_HOSTS });
};

/** Mints a pairing. The string is in the response and nowhere else, ever again. */
export const POST: APIRoute = async ({ request, url }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('admin', clientId(request), LIMITS.admin);
  if (!limit.allowed) return fail(429, 'Slow down.');

  const body = await readJsonBody<Record<string, unknown>>(request, 4 * 1024);
  const label = str(body?.label, 120).trim();
  if (!label) return fail(400, 'Name the browser, so you can tell which one you are revoking later.');

  /* Fail before minting, not after. A pairing that cannot be exchanged is a
     record to clean up and a confusing error in a popup. */
  const settings = bundle(url.origin);
  if ('error' in settings) return fail(503, settings.error);

  const { secret, record } = await createPairedBrowser(label);
  const { hash: _hash, ...safe } = record;
  void _hash;

  return json({ ok: true, pairing: pairingString(url.origin, secret), record: safe });
};

/**
 * A browser exchanging its device secret for the current settings.
 *
 * Called at pairing time and again whenever a key it holds stops working, which
 * is what makes rotating `INGEST_API_KEY` a redeploy rather than a tour of every
 * laptop. The body optionally carries the browser's self-report — its host
 * lists and whether its queue switch is on — which the dashboard renders and
 * nothing enforces. @see ../../../lib/pairing.ts `ReportedState`
 */
export const PUT: APIRoute = async ({ request, url }) => {
  /* No `sameOriginOk` here, and that is not an oversight: the caller is an
     extension, so there is no origin to match and the device secret is the
     whole credential. Every other verb on this route is same-origin checked. */
  const supplied = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!supplied) return fail(401, 'Not authorised.');

  /* Bucketed with token redemption rather than `admin`: this is the one verb
     here a stranger can reach, and `failOpen: false` means a store outage stops
     guessing rather than waving it through. */
  const limit = await rateLimit('access', clientId(request), LIMITS.access);
  if (!limit.allowed) return fail(429, 'Slow down.');

  /* The body before the check: a caller who holds it open must not get an
     answer judged by how things stood before an unpair. */
  const body = await readJsonBody<Record<string, unknown>>(request, 8 * 1024);

  const auth = await verifyPairedBrowser(supplied);
  if (auth.status === 'revoked') return fail(403, 'This browser has been unpaired. Pair it again from the dashboard.');
  if (auth.status !== 'ok') return fail(401, 'Not authorised.');

  const settings = bundle(url.origin);
  if ('error' in settings) return fail(503, settings.error);

  // Best effort: a store hiccup writing the report must not fail the exchange.
  void touchPairedBrowser(auth.browser, sanitiseReport(body?.reported)).catch(() => {});

  return json({ ok: true, ...settings, browserId: auth.browser.id, label: auth.browser.label });
};

/** Unpairs one browser. The record stays, so the panel can say what happened. */
export const PATCH: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ id?: unknown }>(request, 4 * 1024);
  const id = str(body?.id, 64);
  if (!id) return fail(400, 'Missing browser id.');

  return (await revokePairedBrowser(id)) ? ok({ revoked: id }) : fail(404, 'Browser not found.');
};

/** Removes the record entirely. Unpairing is usually what you want. */
export const DELETE: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ id?: unknown }>(request, 4 * 1024);
  const id = str(body?.id, 64);
  if (!id) return fail(400, 'Missing browser id.');

  return (await deletePairedBrowser(id)) ? ok({ deleted: id }) : fail(404, 'Browser not found.');
};
