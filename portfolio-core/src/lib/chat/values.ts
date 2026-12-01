/* -------------------------------------------------------------------------- */
/* resources                                                                   */
/* -------------------------------------------------------------------------- */

/** Everything the assistant can read. The route supplies the readers. */
export const READ_RESOURCES = [
  'content',
  'private',
  'answers',
  'tokens',
  'agents',
  'log',
  'applications',
  'jobs',
  'captures',
] as const;

/**
 * Held back from `answers`, whatever the contact record holds.
 *
 * Date of birth and nationality are age and national origin — the two
 * characteristics most often screened on — and only a minority of forms ask for
 * either. Putting them in front of the model on every fill would be exactly the
 * silent disclosure that keeps the diversity questions out of the record in the
 * first place. The owner types those two themselves.
 */
export const ANSWERS_WITHHELD = ['dateOfBirth', 'nationality'] as const;

/**
 * The contact record as the answers an application form asks for.
 *
 * An allowlist would go stale in the other direction: a field added to `contact`
 * would silently never reach a form, and the failure would look like the model
 * being unhelpful rather than like a list needing a line. So this denies two
 * names and passes the rest.
 */
export function answersFrom(contact: Record<string, unknown> | undefined): Record<string, unknown> {
  const withheld = ANSWERS_WITHHELD as readonly string[];
  return Object.fromEntries(Object.entries(contact ?? {}).filter(([key]) => !withheld.includes(key)));
}

/**
 * The two documents that are saved whole, and so are the only two an edit can
 * be expressed against as a path. Everything else is a keyed collection whose
 * route already owns its own write shape.
 */
export const EDIT_RESOURCES = ['content', 'private'] as const;

/** Collections whose members are removed by id. */
export const DELETE_RESOURCES = ['applications', 'tokens', 'jobs', 'captures'] as const;

export type ReadResource = (typeof READ_RESOURCES)[number];
export type EditResource = (typeof EDIT_RESOURCES)[number];
export type DeleteResource = (typeof DELETE_RESOURCES)[number];

/* -------------------------------------------------------------------------- */
/* paths                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Segments a model is never allowed to name. Every one of them reaches the
 * prototype chain rather than the record, and `setPath` walks attacker-supplied
 * strings — which is the exact shape prototype pollution takes.
 */
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

function segments(path: string): string[] {
  const parts = path
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean);

  if (!parts.length) throw new Error('An empty path refers to nothing.');
  for (const part of parts) {
    if (FORBIDDEN.has(part)) throw new Error(`"${part}" is not a field of the record.`);
  }
  return parts;
}

/**
 * `profile.email`, `projects.0.title`, `greenhouse-1000001.fit`.
 *
 * A collection may be addressed by a member's `id` as well as by its position.
 * The position is what a list read hands back and it is the wrong handle for
 * anything after that: it shifts the moment an advert is imported or an
 * application is deleted, so `3` names one row when the list was read and
 * another by the time the model follows it. An id names the same advert for as
 * long as it exists, and it is what the model is already carrying — the digest
 * puts it on every row and the rest of the conversation is conducted in ids.
 *
 * Read only. `setPath` stays position-only: addressing an edit by id is a
 * different promise about a more dangerous operation, and nothing asks for it.
 */
export function getPath(root: unknown, path: string): unknown {
  let node: any = root;
  for (const key of segments(path)) {
    if (node === null || node === undefined) return undefined;

    /* A run of digits is a position whatever else it might match, so an id that
       happens to read "12" cannot shadow the twelfth row. */
    node = Array.isArray(node) && !/^\d+$/.test(key) ? node.find((member) => member?.id === key) : node[key];
  }
  return node;
}

/**
 * The same path, set on a copy. Refuses to invent the structure on the way
 * down: a path whose parent does not exist is a mistaken path, and saying so
 * gets a correction out of the model, where silently growing a new branch gets
 * a document the shape validator rejects later with a worse message.
 */
export function setPath<T>(root: T, path: string, value: unknown): T {
  const parts = segments(path);
  const copy = structuredClone(root) as any;

  let node: any = copy;
  for (const key of parts.slice(0, -1)) {
    if (node === null || typeof node !== 'object' || !(key in node)) {
      throw new Error(`No field at "${path}" — "${key}" does not exist on the record.`);
    }
    node = node[key];
  }

  const last = parts[parts.length - 1]!;
  if (node === null || typeof node !== 'object') {
    throw new Error(`No field at "${path}" — its parent is not an object.`);
  }
  node[last] = value;
  return copy as T;
}

/* -------------------------------------------------------------------------- */
/* shaping a value for the model                                               */
/* -------------------------------------------------------------------------- */

/** A string stays itself; anything else is pretty JSON. What the reviewer reads. */
export function asText(value: unknown): string {
  if (value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/**
 * The model writes every value as a string, because a function-declaration
 * parameter has to have one type and the record's fields do not.
 *
 * The current value decides how that string is read. A field holding text takes
 * the text verbatim — otherwise `"2024"` would silently become the number 2024
 * and a version string would change type on the way in. Anything else is JSON,
 * falling back to the raw string so a model that answers a null field with bare
 * text still lands something sensible rather than an error.
 */
export function coerceValue(current: unknown, raw: string): unknown {
  if (typeof current === 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * A map of the paths in a value rather than the value itself.
 *
 * The public content is around 40KB of JSON. Sending it whole on every turn is
 * most of the bill and most of the context, and truncating it is worse than
 * either — a model proposing edits against a document cut off mid-array is
 * proposing them against a document that does not exist. An outline is a
 * couple of thousand characters and is all the model needs to pick the path it
 * then reads in full.
 */
export function outline(value: unknown, prefix = '', depth = 0): string[] {
  if (value === null || value === undefined) return [`${prefix || '(root)'}: ${value === null ? 'null' : 'absent'}`];

  if (Array.isArray(value)) {
    const head = `${prefix || '(root)'}: array(${value.length})`;
    // One sample element is enough to show the shape of every element.
    return depth >= 3 || !value.length ? [head] : [head, ...outline(value[0], `${prefix}.0`, depth + 1)];
  }

  if (typeof value === 'object') {
    if (depth >= 3) return [`${prefix || '(root)'}: object`];
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
      outline(child, prefix ? `${prefix}.${key}` : key, depth + 1),
    );
  }

  const text = String(value);
  return [`${prefix || '(root)'}: ${typeof value} ${text.length > 60 ? `${text.slice(0, 60)}…` : text}`];
}

/**
 * Under the limit the value goes whole; over it, its outline plus how to narrow.
 *
 * The limit is low on purpose. A tool result is not sent once: it stays in the
 * transcript and is re-sent with every later round of the same turn, so a
 * generous limit is paid for up to five times over. An outline plus one
 * targeted re-read costs less than one oversized read, and reads far better.
 */
export function fit(value: unknown, limit = 6_000): unknown {
  /* A string has no paths to narrow to, so the outline below would be a dead
     end: the model asked for the one field it wanted and would be told to ask
     more precisely. It gets as much of the text as fits and is told plainly
     that the rest exists — an advert or a CV read this way is still readable,
     and the alternative was the model reporting the RECORD as truncated.

     Measured as ITSELF, not as its JSON. The quotes, and the two characters
     every newline becomes, are what a string costs to transmit rather than
     what it holds — and an advert is mostly newlines. One of 5,900 characters
     with a hundred line breaks stringifies past a 6,000 limit, and the slice
     below then hands back the whole of it stamped `truncated: true`: a lie in
     the exact direction this branch exists to avoid. */
  if (typeof value === 'string') {
    if (value.length <= limit) return value;
    return {
      truncated: true,
      note: `The first ${limit} characters of ${value.length}. The rest is stored and intact; it is this reply that is short, not the record.`,
      text: value.slice(0, limit),
    };
  }

  const text = JSON.stringify(value ?? null);
  if (text.length <= limit) return value;

  /* A collection gets one line per member before it gets an outline.

     `outline` answers "what does a member look like", which is right for a
     document and wrong for a list. Asked which of many inbox rows had no
     application yet, a model handed only the length and the shape of row zero
     reads them one at a time until it runs out of rounds.
     Every question worth asking of a collection is about WHICH member, and a
     sample of one cannot answer it.

     The digest keeps the short scalars, which is where the identifying fields
     live, and drops the long ones and the nested blocks, which is where the
     advert body and the saved CV lived. If even that does not fit, the outline
     is still the honest answer. */
  /* Twice the limit, and the multiplier is the point rather than a fudge. The
     limit exists to stop a preview crowding out the answer; a digest IS the
     answer to the only question a collection gets asked, and the thing it is
     being measured against is not "send it whole" but "send an outline and then
     answer twenty-four more reads", which costs several times this. A digest that
     narrowly loses to that fallback costs dozens of reads. */
  if (Array.isArray(value)) {
    const rows = value.map(digest);
    /* Three times the limit, for the same reason: on a large inbox a smaller
       multiplier loses to a fallback that walks the list a row at a time and
       runs out of rounds before writing an answer. One large result re-sent for
       the rest of the turn is cheaper than dozens of small ones that still leave
       the question unanswered. */
    if (JSON.stringify(rows).length <= limit * 3) {
      return {
        collection: true,
        count: value.length,
        note: "One line per member, with the long, empty and nested fields dropped. For the whole of one member, call read_data again with its id as the path — \"greenhouse-1000001\" — or name a field of it, \"greenhouse-1000001.description\". A row's position works too but shifts as the list changes, so prefer the id.",
        rows,
      };
    }
  }

  return {
    tooLarge: true,
    note: 'Returned as a path outline because the value is too large to send whole. Call read_data again with one of these paths to see its value.',
    outline: outline(value),
  };
}

/**
 * The identifying half of one member of a collection: its short, filled scalars.
 *
 * Empty strings go with the long ones. A row carrying `posted: ""`,
 * `expires: ""`, `contract: ""` and `externalUrl: ""` is four keys of nothing,
 * and across a full inbox that is most of a kilobyte spent saying that four
 * fields were never filled in — which is also what their absence says.
 */
export function digest(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      ([, child]) =>
        child !== null &&
        child !== undefined &&
        child !== '' &&
        typeof child !== 'object' &&
        String(child).length <= 80,
    ),
  );
}

/**
 * `fit`, for a page read from the relay browser.
 *
 * An `extract` is the page text plus a ref for up to eighty controls, and past
 * `limit` `fit` would turn that into a path outline: the refs a later step is
 * aimed with gone, and the model sent to `read_data` for a page that is not
 * there. So the page is cut instead, from the END of the control list. The
 * extension lists inputs first and everything else after, which makes the tail
 * the part least likely to be wanted, and the cut says how much it took and how
 * to get at the rest, because a model told nothing reads a short list as a
 * whole one.
 *
 * Anything without a control list, such as a capture's receipt, comes back as
 * it was.
 */
export function fitPage(result: unknown, limit = 12_000): unknown {
  const page = result as { fields?: unknown[] } | null;
  if (!Array.isArray(page?.fields) || JSON.stringify(page).length <= limit) return result;

  const all = page.fields;
  const note = (shown: number): string =>
    `Showing the first ${shown} of ${all.length} controls to keep this reply short. Read again with a selector for the part of the page you need.`;

  // Each control spends what is left, the note included; once it runs out, so does every one after.
  let room = limit - JSON.stringify({ ...page, fields: [], note: note(all.length) }).length;
  const fields = all.filter((field) => (room -= JSON.stringify(field).length + 1) >= 0);

  return { ...page, fields, note: note(fields.length) };
}

/* -------------------------------------------------------------------------- */
/* diff                                                                        */
/* -------------------------------------------------------------------------- */

export interface DiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
}

/**
 * Line diff by longest common subsequence.
 *
 * Values here are one field, not one document, so the table stays small; the
 * guard is for the case where somebody proposes replacing a whole array and the
 * pretty-printed JSON runs long. Falling back to "all of the old, then all of
 * the new" is still a truthful diff, just a coarser one.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.length ? before.split('\n') : [];
  const b = after.length ? after.split('\n') : [];

  if (a.length + b.length > 800) {
    return [
      ...a.map((text): DiffLine => ({ type: 'del', text })),
      ...b.map((text): DiffLine => ({ type: 'add', text })),
    ];
  }

  const m = a.length;
  const n = b.length;
  const lcs: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) out.push({ type: 'same', text: a[i]! }), i++, j++;
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ type: 'del', text: a[i++]! });
    else out.push({ type: 'add', text: b[j++]! });
  }
  while (i < m) out.push({ type: 'del', text: a[i++]! });
  while (j < n) out.push({ type: 'add', text: b[j++]! });
  return out;
}
