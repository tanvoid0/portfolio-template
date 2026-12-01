import { authHeaders, timeoutFor, type Upstream } from '../llm';
import {
  jsonSchema,
  sseFrames,
  toMessages,
  usageFrom,
  type ChatUsage,
  type Content,
  type Part,
} from '../chat';

/* -------------------------------------------------------------------------- */
/* the model call                                                              */
/* -------------------------------------------------------------------------- */

/** What one model call came back with: what it said, and what it cost. */
interface Round {
  parts: Part[];
  usage: ChatUsage;
}

/**
 * The `thinkingConfig` for a round that does not need to think, or nothing.
 *
 * Thinking is billed as output on every round and none of it reaches the
 * screen. This is the gate `geminiJson` in `lib/llm.ts` uses, copied rather than
 * imported so that file can change without this one moving: the field belongs
 * to the 2.5 family and is a 400 anywhere else, and Pro has no off switch, 128
 * is its floor. An OpenAI-compatible server has no equivalent, so the hint is
 * lost there rather than faked.
 */
export const thinkingFor = (model: string, think: boolean): Record<string, unknown> =>
  think || !/gemini-2\.5/i.test(model)
    ? {}
    : { thinkingConfig: { thinkingBudget: /pro/i.test(model) ? 128 : 0 } };

/**
 * One model call, read as it arrives.
 *
 * Streaming rather than a single `generateContent` because a turn here can run
 * five rounds and drive a browser between them: the wait is measured in tens of
 * seconds, and a person watching a spinner for that long cannot tell a slow
 * answer from a dead one. `onText` fires per chunk; the assembled parts are
 * still returned whole, because the NEXT round has to send them back as
 * history and a half-written function call is not history.
 */
async function streamGemini(
  contents: Content[],
  up: Extract<Upstream, { kind: 'gemini' }>,
  system: string,
  tools: unknown[],
  onText: (delta: string) => void,
  think: boolean,
): Promise<Round> {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(up.model)}:streamGenerateContent?alt=sse`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': up.apiKey },
      body: JSON.stringify({
        contents,
        systemInstruction: { parts: [{ text: system }] },
        /* Omitted rather than sent empty on the wrap-up round. An empty
           declaration list is not a documented way to say "no tools", and a
           model handed one still sometimes answers with a call. */
        ...(tools.length ? { tools: [{ functionDeclarations: tools }] } : {}),
        /* No `responseMimeType` here: JSON mode and tools are mutually
           exclusive, and the answer to the human is prose either way.

           The cap is a turn's worth of prose plus room to think, not a target.
           The system instruction already asks for short answers; this is what
           stops a round that decides to transcribe a record it was asked to
           summarise, and it applies per round rather than per turn. */
        generationConfig: { temperature: 0.2, maxOutputTokens: 4_096, ...thinkingFor(up.model, think) },
      }),
      signal: AbortSignal.timeout(timeoutFor(up)),
    },
  );

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Gemini returned ${res.status}. ${detail.slice(0, 300)}`);
  }
  if (!res.body) throw new Error('Gemini returned an empty stream.');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let stopped = '';

  // Running totals, so the last frame to carry one is the one that counts.
  let usage = usageFrom();

  /* Parts are kept exactly as they arrived, in order, and never rebuilt.
     A function call carries a `thoughtSignature` that has to come back
     untouched on the next request — reassembling the part from its `name` and
     `args` drops it, and the API answers the following round with a 400. The
     cost is a model turn made of many small text parts instead of one; that
     is a few hundred bytes, against a turn that does not work at all. */
  const parts: Part[] = [];

  const frame = (chunk: any): void => {
    for (const part of (chunk?.candidates?.[0]?.content?.parts ?? []) as Part[]) {
      parts.push(part);

      // Reasoning is history, not an answer. It goes back to the model on the
      // next round and is never shown to the owner.
      if (part.text && !part.thought) onText(part.text);
    }
    if (chunk?.usageMetadata) usage = usageFrom(chunk.usageMetadata);

    const reason = chunk?.promptFeedback?.blockReason ?? chunk?.candidates?.[0]?.finishReason;
    if (reason && reason !== 'STOP') stopped = String(reason);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    const { events, rest } = sseFrames(buffer);
    buffer = rest;

    for (const payload of events) {
      if (payload === '[DONE]') continue;
      try {
        frame(JSON.parse(payload));
      } catch {
        // A frame we cannot parse is one chunk lost, not a failed turn.
      }
    }
  }

  if (!parts.length) throw new Error(`Gemini returned no answer${stopped ? ` (${stopped})` : ''}.`);
  return { parts, usage };
}

/**
 * The same turn against an OpenAI-compatible server, such as a proxy
 * in front of a local model.
 *
 * Everything either side of this function stays in Gemini's `Content`/`Part`
 * vocabulary: the tool loop, the history, the approval cards. Only the wire
 * format differs, so only the wire format is translated, at the one boundary
 * where the request goes out and the answer comes back. The alternative — a
 * neutral third representation threaded through the whole route — would be a
 * rewrite of the part that works to accommodate the part that is optional.
 */
async function streamOpenAI(
  contents: Content[],
  up: Extract<Upstream, { kind: 'openai' }>,
  system: string,
  tools: unknown[],
  onText: (delta: string) => void,
): Promise<Round> {
  const res = await fetch(`${up.base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(up) },
    body: JSON.stringify({
      model: up.model,
      ...(up.provider ? { provider: up.provider } : {}),
      messages: [{ role: 'system', content: system }, ...toMessages(contents)],
      // Omitted, not empty, for the same reason as the Gemini side above.
      ...(tools.length
        ? {
            tools: (tools as any[]).map((tool) => ({
              type: 'function',
              function: { name: tool.name, description: tool.description, parameters: jsonSchema(tool.parameters) },
            })),
          }
        : {}),
      temperature: 0.2,
      max_tokens: 4_096,
      stream: true,
      // Without this a stream carries no usage at all. A server that does not know the field ignores it.
      stream_options: { include_usage: true },
    }),
    signal: AbortSignal.timeout(timeoutFor(up)),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`The model service returned ${res.status}. ${detail.slice(0, 300)}`);
  }
  if (!res.body) throw new Error('The model service returned an empty stream.');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let stopped = '';
  let text = '';
  let usage = usageFrom();

  /* Tool calls arrive in fragments — a name in one frame, a slice of the
     argument JSON in the next — keyed by an index that is the only thing
     tying the pieces together. Accumulated as raw strings and parsed once at
     the end, because half a JSON object parses as nothing at all. */
  const calls = new Map<number, { name: string; args: string }>();

  const frame = (chunk: any): void => {
    const delta = chunk?.choices?.[0]?.delta;

    if (typeof delta?.content === 'string' && delta.content) {
      text += delta.content;
      onText(delta.content);
    }

    for (const call of (delta?.tool_calls ?? []) as any[]) {
      const index = typeof call?.index === 'number' ? call.index : 0;
      const slot = calls.get(index) ?? { name: '', args: '' };
      if (call?.function?.name) slot.name += call.function.name;
      if (call?.function?.arguments) slot.args += call.function.arguments;
      calls.set(index, slot);
    }

    // The last chunk, with no choices in it, when usage was asked for.
    if (chunk?.usage) usage = usageFrom(chunk.usage);

    const reason = chunk?.choices?.[0]?.finish_reason;
    if (reason && reason !== 'stop' && reason !== 'tool_calls') stopped = String(reason);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    const { events, rest } = sseFrames(buffer);
    buffer = rest;

    for (const payload of events) {
      if (payload === '[DONE]') continue;
      try {
        frame(JSON.parse(payload));
      } catch {
        // A frame we cannot parse is one chunk lost, not a failed turn.
      }
    }
  }

  const parts: Part[] = [];
  if (text) parts.push({ text });
  for (const call of calls.values()) {
    if (!call.name) continue;
    let args: Record<string, any> = {};
    try {
      args = call.args ? JSON.parse(call.args) : {};
    } catch {
      /* A small local model does sometimes emit argument JSON it cannot
         finish. Passing the call on with empty arguments gets a specific
         complaint back from the tool, which the model can act on; dropping
         the call silently gets a turn that ends with nothing said. */
    }
    parts.push({ functionCall: { name: call.name, args } });
  }

  if (!parts.length) throw new Error(`The model returned no answer${stopped ? ` (${stopped})` : ''}.`);
  return { parts, usage };
}

/** One model call against whichever upstream is configured. */
const streamModel = (
  contents: Content[],
  up: Upstream,
  system: string,
  tools: unknown[],
  onText: (delta: string) => void,
  think: boolean,
): Promise<Round> =>
  up.kind === 'gemini'
    ? streamGemini(contents, up, system, tools, onText, think)
    : streamOpenAI(contents, up, system, tools, onText);

export { streamModel };
