import type { APIRoute } from 'astro';
import { fail, ok, json, readJsonBody, sameOriginOk } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { verifyPairedBrowser } from '../../../lib/pairing';
import { mongoConfigured } from '../../../lib/mongo';
import {
  clearChats,
  deleteChat,
  listChats,
  readChat,
  writeChat,
  DASHBOARD_OWNER,
  ID_TAKEN,
  STALE_WRITE,
  pairingOwner,
  type StoredChat,
} from '../../../models/chat';

export const prerender = false;

/**
 * Stored assistant conversations.
 *
 * The transcripts `/api/admin/chat` produces, kept so that history survives the
 * browser that made it. Two callers, and they see different histories: a
 * dashboard session sees the dashboard's, a paired browser sees its own, and
 * neither can name the other's. @see ../../../models/chat.ts for why.
 *
 * Absent from `ROUTE_SCOPES` in `agent-tokens.ts`, so no agent token reaches it
 * at any scope, wildcard included. That is the same fail-closed boundary
 * `backup`, `tokens` and `pair` sit behind, for a related reason: a transcript
 * quotes whatever the assistant read, so a `jobs`-scoped token that could list
 * conversations would be a `private:read` token wearing the wrong name.
 *
 * Every write is expected to arrive while the reader is still typing the next
 * question, so the failure that matters is a SILENT one. Each verb answers with
 * an ordinary JSON error the clients can put in front of somebody, and neither
 * client treats a failed save as something to carry on past.
 */

/**
 * A transcript is prose plus trimmed tool results, and the panel keeps twenty
 * turns of it. A megabyte is far above anything either client sends and far
 * below anything worth storing, which is what a limit is for.
 */
const MAX_BODY = 1024 * 1024;

const NO_DATABASE =
  'Chat history is stored in the database, and this deployment has no DATABASE_URI set. Conversations cannot be saved or read until it does.';

type Caller = { owner: string } | { error: Response };

/**
 * Who is asking, and therefore whose history this is.
 *
 * The pairing is checked first and, when it matches, the origin check is
 * skipped. Same order and same reasoning as `api/admin/chat.ts`: that check
 * guards the cookie path and only the cookie path, and the panel runs in a
 * browser that is frequently signed in to the dashboard as well, so Chrome
 * attaches a session cookie to a request that never asked for one.
 */
async function caller(request: Request): Promise<Caller> {
  const bearer = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');

  if (bearer.startsWith('pfb_')) {
    const auth = await verifyPairedBrowser(bearer);
    if (auth.status !== 'ok' || !auth.browser) {
      return { error: fail(401, "This browser's pairing is not valid any more. Pair it again from the dashboard.") };
    }
    return { owner: pairingOwner(auth.browser.id) };
  }

  if (request.method !== 'GET' && !sameOriginOk(request)) {
    return { error: fail(403, 'Cross-origin request rejected.') };
  }

  const guard = await requireAdmin(request);
  if ('error' in guard) return { error: guard.error };
  return { owner: DASHBOARD_OWNER };
}

/** The guard both halves of every verb share. */
async function owned(request: Request): Promise<Caller> {
  if (!mongoConfigured()) return { error: fail(503, NO_DATABASE) };
  return caller(request);
}

/**
 * A storage failure, in words.
 *
 * Both clients stop the conversation on a failed save and put the reason in
 * front of the reader, so the reason has to be worth reading. An unhandled
 * throw here would reach them as a 500 with no body and become "Request failed
 * (500)", which says nothing about whether to retry, re-pair or go and look at
 * the cluster.
 */
function storageFailed(error: unknown, what: string): Response {
  const message = (error as Error)?.message ?? String(error);
  const conflict = message === ID_TAKEN || message === STALE_WRITE;
  return fail(conflict ? 409 : 503, `${what} ${message}`);
}

/** `?id=…` for one conversation with its turns, otherwise the list of titles. */
export const GET: APIRoute = async ({ request, url }) => {
  const who = await owned(request);
  if ('error' in who) return who.error;

  const id = url.searchParams.get('id');

  try {
    if (!id) return json({ ok: true, chats: await listChats(who.owner) });

    const chat = await readChat(who.owner, id);
    if (!chat) return fail(404, 'That conversation is not stored any more.');
    return json({ ok: true, chat });
  } catch (error) {
    return storageFailed(error, 'Your conversations could not be read.');
  }
};

/**
 * Upsert by id, the whole conversation each time.
 *
 * A patch of "the turns since index n" would be smaller and would need the
 * client and the server to agree on what n was, across a retry, a second tab
 * and a conversation being written from two machines. Sending the whole thing
 * makes a save idempotent, which is what lets the client retry a failed one
 * with no reconciliation at all.
 */
export const PUT: APIRoute = async ({ request }) => {
  const who = await owned(request);
  if ('error' in who) return who.error;

  const body = await readJsonBody<{ chat?: Partial<StoredChat> }>(request, MAX_BODY);
  if (!body) return fail(400, 'The conversation could not be read. It has to be valid JSON and under 1 MB.');

  const incoming = body.chat;
  if (!incoming || typeof incoming.id !== 'string' || !incoming.id) {
    return fail(400, 'A conversation with an id is required.');
  }
  if (!Array.isArray(incoming.turns) || !incoming.turns.length) {
    return fail(400, 'A conversation with no turns in it is not stored.');
  }

  const chat: StoredChat = {
    id: incoming.id,
    title: String(incoming.title ?? '').slice(0, 200),
    at: typeof incoming.at === 'number' && Number.isFinite(incoming.at) ? incoming.at : Date.now(),
    turns: incoming.turns,
  };

  try {
    await writeChat(who.owner, chat);
  } catch (error) {
    return storageFailed(error, 'That conversation could not be saved.');
  }
  return ok({ saved: true, id: chat.id, at: chat.at });
};

/** `?id=…` for one, `?all=1` for the lot. The second is Clear all and sign-out. */
export const DELETE: APIRoute = async ({ request, url }) => {
  const who = await owned(request);
  if ('error' in who) return who.error;

  const all = url.searchParams.get('all') === '1';
  const id = url.searchParams.get('id');
  if (!all && !id) return fail(400, 'An id, or all=1, is required.');

  try {
    if (all) {
      await clearChats(who.owner);
      return ok({ deleted: 'all' });
    }
    await deleteChat(who.owner, id!);
    return ok({ deleted: id });
  } catch (error) {
    return storageFailed(error, 'That could not be deleted.');
  }
};
