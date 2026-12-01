/**
 * Assistant conversations, as Mongo documents.
 *
 * A transcript used to live in the browser that produced it: `localStorage` for
 * the dashboard, `chrome.storage.local` for the Page Relay panel. The argument
 * for that was that a transcript quotes whatever the assistant read, the
 * private record included, and that is not something to hand to a database and
 * a backup file as well.
 *
 * The cost was per-browser history. A second machine started empty, cleared
 * site data was a permanent loss, and the panel and the dashboard could not see
 * each other's work at all. History is stored here instead, which moves the
 * exposure onto the database that already holds the private record itself. That
 * database is the trust boundary and always was, so a transcript quoting it
 * widens nothing. What does need holding is WHO may read WHICH transcript.
 *
 * ## `owner`
 *
 * Two credentials reach the assistant and they are not worth the same. A
 * dashboard session is the owner. A device secret is one paired browser, and it
 * is given a deliberately narrower assistant. `PANEL_RESOURCES` in
 * `api/admin/chat.ts` is the only door onto `private` it has, and the one read
 * that leaves a trace in the access log. Letting a pairing list the
 * dashboard's transcripts would hand it, in prose, everything that narrowing
 * exists to keep away from it, with no trace at all.
 *
 * So every conversation carries an owner, every query filters on it, and there
 * is no function here that reads a conversation without one.
 *
 * ## Why not the kv store
 *
 * `store.ts` holds the keyed lookups: hashed tokens, counters, the capped audit
 * log. A transcript is none of those. It is listed by recency, read one at a
 * time, and grows by a paragraph every few seconds. A single `chats` key
 * holding every conversation would make each of those a read-modify-write of
 * the entire history. One document per conversation, indexed by owner and
 * recency, is the shape the reads actually have.
 *
 * @see ./private.ts for the same model and connection conventions
 */

import { Schema } from 'mongoose';
import { mongo } from '../lib/mongo';

/**
 * The owner string for a caller.
 *
 * A prefix rather than a bare id so a pairing can never collide with the
 * dashboard's own name, whatever a pairing id turns out to look like later.
 */
export const DASHBOARD_OWNER = 'dashboard';
export const pairingOwner = (id: string): string => `pair:${id}`;

/**
 * How many conversations an owner keeps.
 *
 * The clients trim their own lists as well, and to different numbers: the
 * panel shows twenty, the dashboard thirty. This is the ceiling rather than the
 * policy. It is what stops a client that has stopped trimming, or one nobody
 * has written yet, from growing a collection without end.
 */
export const CHAT_CAP = 30;

/** One stored conversation. `turns` is the client's own shape. */
export interface StoredChat {
  id: string;
  title: string;
  /** Epoch milliseconds, from the client that wrote it. Sorts the list. */
  at: number;
  turns: unknown[];
}

/**
 * A row in the history list.
 *
 * No turn count, and not for want of one: `$size` would mean an aggregation,
 * and a plain `turns: 1` projection would ship every transcript to draw a list
 * of titles, which is the whole thing this shape exists to avoid. An empty
 * conversation is never written, so "listed" already means "has turns in it".
 */
export type ChatSummary = Omit<StoredChat, 'turns'>;

let cached: Promise<import('mongoose').Model<Record<string, unknown>>> | null = null;

/**
 * `turns` is `Mixed` on purpose.
 *
 * The two clients keep different turn shapes and both change with their UI: the
 * dashboard has text turns and an activity turn, the panel has notes carrying
 * proposals and tool rows. A schema here would be a third copy of both, and the
 * failure mode of it drifting is a transcript REJECTED at save time, which is
 * the one failure this feature cannot have. Nothing on the server reads inside a turn;
 * it stores what it was given and hands it back.
 */
export function chatSchema(): Schema {
  const schema = new Schema(
    {
      /** The client's own uuid, so a save is idempotent on retry. */
      _id: { type: String, required: true },
      owner: { type: String, required: true },
      title: { type: String, default: '' },
      at: { type: Number, required: true },
      turns: { type: [Schema.Types.Mixed], default: [] },
    },
    { collection: 'chats', versionKey: false, minimize: false, strict: true },
  );

  // Every read here is "this owner's conversations, newest first", including
  // the one the cap is enforced with. One compound index serves all of them.
  schema.index({ owner: 1, at: -1 });
  return schema;
}

export async function chatModel() {
  cached ??= (async () => {
    const mongoose = await mongo();
    return (
      (mongoose.models.Chat as import('mongoose').Model<Record<string, unknown>>) ??
      mongoose.model<Record<string, unknown>>('Chat', chatSchema())
    );
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

/** The history list for one owner, newest first, without the transcripts. */
export async function listChats(owner: string): Promise<ChatSummary[]> {
  const Chat = await chatModel();
  const docs = await Chat.find({ owner }, { title: 1, at: 1 }).sort({ at: -1 }).limit(CHAT_CAP).lean().exec();

  return (docs as unknown as { _id: string; title: string; at: number }[]).map((doc) => ({
    id: doc._id,
    title: doc.title ?? '',
    at: doc.at ?? 0,
  }));
}

/** One conversation with its transcript, or null. */
export async function readChat(owner: string, id: string): Promise<StoredChat | null> {
  const Chat = await chatModel();
  const doc = (await Chat.findOne({ _id: id, owner }).lean().exec()) as unknown as {
    _id: string;
    title: string;
    at: number;
    turns: unknown[];
  } | null;

  if (!doc) return null;
  return { id: doc._id, title: doc.title ?? '', at: doc.at ?? 0, turns: doc.turns ?? [] };
}

/**
 * Upserts one conversation and trims the owner back to `CHAT_CAP`.
 *
 * The filter names the owner as well as the id, which is what stops one caller
 * writing over another's conversation by guessing a uuid: the upsert then finds
 * nothing to update and inserts a document of its own instead.
 *
 * ponytail: the trim is a sorted skip on every save. It is one indexed query
 * against tens of documents; if a caller ever saves at a rate where that shows,
 * trim on insert only (`turns.length === 1`) rather than on every turn.
 */
export const ID_TAKEN = 'That conversation id already belongs to somebody else. Start a new conversation.';

export const STALE_WRITE =
  'This conversation was changed somewhere else after this copy was opened, so saving it would throw those turns away. Load the newer version first.';

/**
 * The stored `at`, and who owns it.
 *
 * ponytail: one indexed read by `_id` per save. It is what turns two clients
 * writing the same conversation from silent loss into a refusal somebody can
 * see; if saves ever get frequent enough for it to show, fold it into the
 * update filter and read `matchedCount` instead.
 */
async function stateOf(id: string): Promise<{ owner: string; at: number } | null> {
  const Chat = await chatModel();
  return (await Chat.findOne({ _id: id }, { owner: 1, at: 1 }).lean().exec()) as unknown as {
    owner: string;
    at: number;
  } | null;
}

export async function writeChat(owner: string, chat: StoredChat): Promise<void> {
  const Chat = await chatModel();

  /**
   * Two clients, one conversation.
   *
   * A save sends the whole transcript, so the last writer would otherwise win
   * outright and the turns the other client added between its read and its
   * write would be gone with no trace. Refusing the older write instead is what
   * makes that visible: both clients stop on a failed save and say why.
   *
   * `at` is the client's own clock rather than a server counter, which is fine
   * for what this is protecting against (the same person in two windows) and
   * would not be for anything adversarial. Equal timestamps pass, so a save
   * inside the same millisecond is not treated as a conflict.
   */
  const existing = await stateOf(chat.id);
  if (existing && existing.owner !== owner) throw new Error(ID_TAKEN);
  if (existing && existing.at > chat.at) throw new Error(STALE_WRITE);

  try {
    await Chat.findOneAndUpdate(
      { _id: chat.id, owner },
      { $set: { owner, title: chat.title, at: chat.at, turns: chat.turns } },
      { upsert: true, runValidators: true },
    ).exec();
  } catch (error) {
    /* The backstop for the check above, which is a read and a write rather
       than one atomic act. `_id` is unique across the collection, so an upsert
       filtered by owner cannot quietly take an id another owner already holds:
       it finds nothing to update, tries to insert, and Mongo refuses. Fail
       closed, and say so, rather than let a driver error reach a browser as a
       bare 500. */
    if ((error as { code?: number }).code === 11000) throw new Error(ID_TAKEN);
    throw error;
  }

  const stale = (await Chat.find({ owner }, { _id: 1 }).sort({ at: -1 }).skip(CHAT_CAP).lean().exec()) as unknown as {
    _id: string;
  }[];

  if (stale.length) await Chat.deleteMany({ owner, _id: { $in: stale.map((doc) => doc._id) } }).exec();
}

export async function deleteChat(owner: string, id: string): Promise<void> {
  const Chat = await chatModel();
  await Chat.deleteOne({ _id: id, owner }).exec();
}

/** Everything this owner has. The sign-out and the Clear all both land here. */
export async function clearChats(owner: string): Promise<void> {
  const Chat = await chatModel();
  await Chat.deleteMany({ owner }).exec();
}
