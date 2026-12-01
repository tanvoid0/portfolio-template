/* -------------------------------------------------------------------------- */
/* server-sent events                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Pulls whole frames out of an SSE buffer, and hands back what could not be
 * framed yet.
 *
 * Both ends of the assistant need this — the route reads Gemini's stream, the
 * dashboard reads the route's — and both are reading a socket, where the split
 * between one read and the next falls wherever it falls. The rule is that a
 * frame ends at a blank line and everything after the last one is incomplete,
 * so the caller keeps `rest` and prepends the next chunk to it.
 *
 * Carriage returns are stripped rather than matched, so one framing rule covers
 * a producer that ends lines with CRLF and one that does not.
 */
export function sseFrames(buffer: string): { events: string[]; rest: string } {
  const clean = buffer.replace(/\r/g, '');
  const events: string[] = [];

  let rest = clean;
  for (let cut = rest.indexOf('\n\n'); cut >= 0; cut = rest.indexOf('\n\n')) {
    const block = rest.slice(0, cut);
    rest = rest.slice(cut + 2);

    const line = block.split('\n').find((l) => l.startsWith('data:'));
    const payload = line?.slice(5).trim();
    if (payload) events.push(payload);
  }
  return { events, rest };
}

/* -------------------------------------------------------------------------- */
/* one turn, in two wire formats                                               */
/* -------------------------------------------------------------------------- */

/**
 * A piece of one turn, in Gemini's vocabulary.
 *
 * This is the app's internal shape for a conversation, kept in Gemini's terms
 * because that is the API the assistant was built against and the one
 * production still uses. `toMessages` below is the only place it is spoken in
 * anything else.
 */
export interface Part {
  text?: string;
  functionCall?: { name: string; args: Record<string, any> };
  functionResponse?: { name: string; response: Record<string, unknown> };

  /**
   * An image, base64 without the `data:` prefix.
   *
   * Only ever a screenshot of the relay browser, and only ever on a `user`
   * turn — the model is being shown something, never sending one. It arrives as
   * its own part rather than inside a tool result because a megabyte of base64
   * in a `functionResponse` is a string as far as the model is concerned, and
   * the whole point of taking the picture is that it is looked at.
   */
  inlineData?: { mimeType: string; data: string };

  /**
   * The model's own bookkeeping, opaque to us.
   *
   * `thoughtSignature` travels with a function call and must come back
   * unaltered on the next request or the API rejects the whole turn with a
   * 400. `thought` marks a part as reasoning rather than an answer, and is the
   * reason parts are filtered for display but never for history.
   *
   * Neither is read here. They are declared so that dropping one is a visible
   * decision rather than an accident.
   */
  thoughtSignature?: string;
  thought?: boolean;
}

export interface Content {
  role: 'user' | 'model';
  parts: Part[];
}

/**
 * The same history in OpenAI's vocabulary, for a local model behind an
 * OpenAI-compatible proxy.
 *
 * The one lossy join is the tool-call id. Gemini pairs a result to its call by
 * name and position; OpenAI pairs by an id the assistant message minted. The
 * ids are therefore synthesised here and matched positionally, which holds
 * because the route pushes exactly one response per call, in call order, and
 * breaks out of the round rather than sending a partial set.
 */
export function toMessages(contents: Content[]): Record<string, any>[] {
  const messages: Record<string, any>[] = [];

  for (const content of contents) {
    if (content.role === 'model') {
      const said = content.parts.filter((part) => part.text && !part.thought).map((part) => part.text).join('');
      const called = content.parts
        .map((part) => part.functionCall)
        .filter(Boolean) as NonNullable<Part['functionCall']>[];

      messages.push({
        role: 'assistant',
        content: said || null,
        ...(called.length
          ? {
              tool_calls: called.map((call, index) => ({
                id: `call_${messages.length}_${index}`,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
              })),
            }
          : {}),
      });
      continue;
    }

    const answers = content.parts.filter((part) => part.functionResponse);
    if (!answers.length) {
      /* A turn carrying an image becomes OpenAI's multi-part content, which is
         the one place these two vocabularies differ by more than a spelling. A
         turn with no image stays a plain string, because a server that predates
         the array form still has to understand the ordinary case. */
      const pictures = content.parts.filter((part) => part.inlineData);
      if (pictures.length) {
        messages.push({
          role: 'user',
          content: [
            ...content.parts
              .filter((part) => part.text)
              .map((part) => ({ type: 'text', text: part.text })),
            ...pictures.map((part) => ({
              type: 'image_url',
              image_url: { url: `data:${part.inlineData!.mimeType};base64,${part.inlineData!.data}` },
            })),
          ],
        });
        continue;
      }

      messages.push({ role: 'user', content: content.parts.map((part) => part.text ?? '').join('') });
      continue;
    }

    /* Read before the loop pushes anything: after the first tool message the
       tail of the array is no longer the assistant turn these answer. */
    const asked = messages[messages.length - 1]?.tool_calls ?? [];
    answers.forEach((part, index) => {
      messages.push({
        role: 'tool',
        tool_call_id: asked[index]?.id ?? `call_${index}`,
        content: JSON.stringify(part.functionResponse!.response),
      });
    });
  }

  return messages;
}

/**
 * A Gemini function declaration's parameters as plain JSON Schema.
 *
 * Gemini spells types in upper case (`OBJECT`, `STRING`); JSON Schema — what an
 * OpenAI-compatible server validates against — spells them in lower. Recursive
 * because the shape nests: an `ARRAY` of `OBJECT`s with `STRING` properties.
 */
export function jsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonSchema);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, v]) => [
      key,
      key === 'type' && typeof v === 'string' ? v.toLowerCase() : jsonSchema(v),
    ]),
  );
}

/**
 * The conversation so far, as the model is sent it.
 *
 * The newest message keeps the whole allowance: it is the one being asked
 * about, and it is where a pasted advert lands. Older ones are capped far lower,
 * because they are re-sent on every round of every later turn, and by then what
 * matters about a long one is that it was said, not its every word. The model's
 * own answers go lowest once they are more than six messages back: the owner's
 * questions after them already carry what was decided, and a table it wrote ten
 * turns ago is not worth paying for again on every round.
 */
export function toContents(history: { role?: string; text?: string }[]): Content[] {
  const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

  return history.map((m, i) => ({
    role: m.role === 'model' ? 'model' : 'user',
    parts: [
      {
        text: clip(
          m.text!,
          i === history.length - 1 ? 8_000 : m.role === 'model' && i < history.length - 6 ? 400 : 2_000,
        ),
      },
    ],
  }));
}

/* -------------------------------------------------------------------------- */
/* what a turn cost                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The tokens one assistant turn spent, summed over its rounds.
 *
 * Sent on the stream's `done` event, and optional there: a client that predates
 * it never reads it. `thinking` is NOT part of `output`, because that is how
 * Gemini reports it and it is the half of the bill a round can choose not to
 * spend; `cached` IS part of `input`, as it is on the wire. A zero means the
 * upstream did not say, which on a local model is the usual case.
 */
export interface ChatUsage {
  input: number;
  output: number;
  thinking: number;
  cached: number;
  rounds: number;
}

export const NO_USAGE: ChatUsage = { input: 0, output: 0, thinking: 0, cached: 0, rounds: 0 };

/** More usage on top of what a turn, or a whole conversation, has spent so far. */
export const addUsage = (total: ChatUsage, more?: Partial<ChatUsage> | null): ChatUsage => ({
  input: total.input + (more?.input ?? 0),
  output: total.output + (more?.output ?? 0),
  thinking: total.thinking + (more?.thinking ?? 0),
  cached: total.cached + (more?.cached ?? 0),
  rounds: total.rounds + (more?.rounds ?? 0),
});

/**
 * One round's usage from either wire: Gemini's `usageMetadata`, or an OpenAI
 * `usage`. The two vocabularies do not overlap, so one reader serves both.
 *
 * Both are running totals on a stream, so a caller keeps the LAST one it sees
 * rather than adding them up. OpenAI counts reasoning inside `completion_tokens`
 * and Gemini does not, which is why it is taken back out here: `output` means
 * the same thing from either.
 */
export function usageFrom(wire?: Record<string, any>): ChatUsage {
  const n = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);
  const thinking = n(wire?.thoughtsTokenCount) || n(wire?.completion_tokens_details?.reasoning_tokens);

  return {
    input: n(wire?.promptTokenCount) || n(wire?.prompt_tokens),
    output: n(wire?.candidatesTokenCount) || Math.max(0, n(wire?.completion_tokens) - thinking),
    thinking,
    cached: n(wire?.cachedContentTokenCount) || n(wire?.prompt_tokens_details?.cached_tokens),
    rounds: 1,
  };
}

/**
 * "1.2k in, 340 out, 3 rounds": what the owner reads under an answer.
 *
 * Tokens are left out when the upstream reported none, so a local model reads
 * as "3 rounds" rather than as a turn that cost nothing.
 */
export function describeUsage(usage: ChatUsage): string {
  const k = (n: number): string => (n < 1_000 ? String(n) : `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`);

  const tokens =
    usage.input || usage.output
      ? `${k(usage.input)} in${usage.cached ? ` (${k(usage.cached)} cached)` : ''}, ${k(usage.output)} out`
      : '';

  return [
    tokens,
    usage.thinking ? `${k(usage.thinking)} thinking` : '',
    `${usage.rounds} ${usage.rounds === 1 ? 'round' : 'rounds'}`,
  ]
    .filter(Boolean)
    .join(', ');
}
