import { GEMINI_API_KEY, GEMINI_MODEL, LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, LLM_PROVIDER } from 'astro:env/server';

/**
 * Which model service this deployment talks to.
 *
 * Two shapes, chosen by environment rather than by code path:
 *
 *  - **gemini** — `generativelanguage.googleapis.com`, the native API. This is
 *    production. Nothing about that request changed when the second shape was
 *    added, deliberately: the thing that runs unattended keeps the wire format
 *    it has always had.
 *  - **openai** — any OpenAI-compatible `/v1/chat/completions`. Locally that is a gateway in front of Ollama, or Ollama itself, so a
 *    day of dashboard work costs nothing against the Gemini quota.
 *
 * `LLM_BASE_URL` is the switch and the only switch. Set it and everything the
 * app asks a model goes there; leave it unset — as production does — and the
 * Gemini path is exactly what it was.
 */
export type Upstream =
  | { kind: 'gemini'; apiKey: string; model: string }
  | { kind: 'openai'; base: string; apiKey: string; model: string; provider: string };

/**
 * The configured upstream, or `null` when there is no usable one.
 *
 * A local proxy with no master key set needs no bearer, so an OpenAI upstream
 * is ready on base plus model alone. Gemini is never keyless.
 */
export function upstream(): Upstream | null {
  if (LLM_BASE_URL && LLM_MODEL) {
    return {
      kind: 'openai',
      base: LLM_BASE_URL.replace(/\/+$/, ''),
      apiKey: LLM_API_KEY ?? '',
      model: LLM_MODEL,
      provider: LLM_PROVIDER ?? '',
    };
  }
  if (GEMINI_API_KEY && GEMINI_MODEL) return { kind: 'gemini', apiKey: GEMINI_API_KEY, model: GEMINI_MODEL };
  return null;
}

/** For the readiness panels, which only ask whether anything can be generated. */
export const llmReady = (): boolean => upstream() !== null;

/**
 * Whether a configured local upstream is actually answering.
 *
 * `upstream()` reads environment variables, which is a different question from
 * whether anything is listening, and the System check was answering the first
 * while appearing to answer the second: it read "Tailoring runs against
 * a local model on http://127.0.0.1:8000/v1" and a green Ready, at a moment
 * when every connection to that port was being refused. The panel exists to be
 * read before trusting a verdict, so a Ready that cannot fail is worse than no
 * row at all.
 *
 * Only a local upstream is probed. A hosted one costs a billable round trip to
 * answer a question its API key mostly settles, and the failure it would catch
 * is rarer than the cost of asking on every load of the Overview.
 *
 * `/models` because it is the cheapest thing an OpenAI-compatible server will
 * answer, and any HTTP reply at all is the signal: a 401 from a proxy with the
 * wrong key still proves something is listening, which is what this asks. Two
 * seconds because this runs while somebody waits for a page, and a service that
 * has not answered a trivial GET in two seconds is not one a 120-second
 * generation is about to succeed against.
 */
export async function upstreamReachable(up: Upstream): Promise<{ ok: boolean; detail?: string }> {
  if (up.kind !== 'openai') return { ok: true };

  try {
    const response = await fetch(`${up.base}/models`, {
      headers: up.apiKey ? { Authorization: `Bearer ${up.apiKey}` } : {},
      signal: AbortSignal.timeout(2_000),
    });
    return { ok: true, detail: `answered ${response.status}` };
  } catch (error) {
    /* The message rather than a generic line: "fetch failed" and "The operation
       was aborted due to timeout" are different faults with different fixes, and
       flattening them into "unreachable" throws away the half that says which. */
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * What to tell someone whose upstream is not configured.
 *
 * One sentence, and it names both ways out rather than only the cloud one,
 * because "run it locally" is now a real answer to "I have no key".
 */
export const LLM_HINT =
  'Set GEMINI_API_KEY and GEMINI_MODEL, or point LLM_BASE_URL and LLM_MODEL at a local OpenAI-compatible server.';

/**
 * A local model is slower to first token than a hosted one and is not behind a
 * serverless function's own limit, so it gets a longer leash. The Gemini number
 * is unchanged: it has to give up before Vercel kills the function.
 */
export const timeoutFor = (up: Upstream): number => (up.kind === 'openai' ? 120_000 : 55_000);

/**
 * How long a whole assistant turn may run, which is a different question from
 * how long one call may take.
 *
 * The 55 seconds is Vercel's number and never was the model's: a serverless
 * function is killed at 60, so a turn that has not finished by then is killed
 * mid-sentence having spent its rounds and written nothing. None of that is
 * true of a model on the same machine.
 *
 * Keeping the cloud's number there left the two clocks contradicting each
 * other: `timeoutFor` allows one local call 120 seconds, against a whole turn
 * of 55. A single slow round was therefore permitted to outlive the turn
 * containing it, and the turn's own reserve — which is measured from the
 * slowest round so far — could never be honoured. This is the larger of the
 * two, because a turn is several rounds and a round is one call.
 *
 * Not a licence to run forever: the round cap still holds, the loop still stops
 * a reserve short of this, and the person watching still has a Stop button.
 */
export const turnBudget = (up: Upstream | null): number => (up?.kind === 'openai' ? 180_000 : 55_000);

/** Bearer only when there is one — a keyless local proxy rejects an empty header. */
export const authHeaders = (up: Extract<Upstream, { kind: 'openai' }>): Record<string, string> =>
  up.apiKey ? { Authorization: `Bearer ${up.apiKey}` } : {};

/**
 * One JSON call, whichever upstream is configured.
 *
 * `maxOutputTokens` is the bill's other half and the only half nothing else
 * bounds: the input is as long as the record and the advert make it, but the
 * answer is as long as the model feels like being. Every caller knows roughly
 * how big its own answer is — two SEO strings, a fit verdict, a whole CV — so
 * each passes its own ceiling rather than sharing one generous default. Set it
 * high enough to cover the model thinking before it answers: on a thinking
 * model those tokens are drawn from this same budget, and a cap that fits only
 * the answer buys an empty response instead of a cheap one.
 *
 * `think` is the other half of that. A task that is judgement — which of these
 * bullets answers this advert — is worth the thinking it is billed for; a task
 * that is transcription with rules is not, and none of that reasoning ever
 * reaches the screen. Callers doing the second kind pass `false`. It is a
 * Gemini control; an OpenAI-compatible server has no equivalent field, so the
 * cheap-task hint is lost there rather than faked.
 */
export async function callModel(prompt: string, maxOutputTokens = 8_192, think = true): Promise<unknown> {
  const up = upstream();
  if (!up) throw new Error(`No model service is configured. ${LLM_HINT}`);

  /* A transport failure gets the service's name and address attached to it here,
     once, rather than reaching the screen as whatever `fetch` happened to throw.
     Undici says "fetch failed" for a refused connection, a dead host and a DNS
     miss alike, and that string travelled all the way to the assistant panel as
     the entire content of a failed turn: no service named, no address, nothing
     saying a model was even involved. Every caller comes through here, so this
     is the one place that knows what was being called and is the last one that
     still does.

     The abort is separated because it is the failure with a different answer. A
     local model that has not finished in `timeoutFor` is usually working and too
     slow rather than absent, and telling someone to start a service that is
     already running is the wrong instruction twice over. */
  let text: string;
  let stopped: string;
  try {
    ({ text, stopped } =
      up.kind === 'gemini'
        ? await geminiJson(up, prompt, maxOutputTokens, think)
        : await openaiJson(up, prompt, maxOutputTokens));
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    const where = up.kind === 'gemini' ? `Gemini (${up.model})` : `${up.model} on ${up.base}`;

    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new Error(`${where} did not answer within ${Math.round(timeoutFor(up) / 1000)} seconds.`);
    }
    throw new Error(`Could not reach ${where}: ${cause}.`);
  }

  /* Named rather than swallowed: hitting the cap and being blocked both arrive
     as "no usable text", and the fix for one is not the fix for the other. */
  if (!text) {
    throw new Error(
      capped(stopped)
        ? 'The model spent its whole output budget before writing anything. Raise the cap for this call.'
        : `The model returned an empty response${stopped ? ` (${stopped})` : ''}.`,
    );
  }

  // JSON mode is a request, not a guarantee — strip a fenced block if the model
  // wrapped the JSON in one.
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new Error(
      capped(stopped)
        ? 'The model hit its output cap part-way through, so the JSON it returned is incomplete.'
        : 'The model did not return usable JSON.',
    );
  }
}

/** The two names the same outcome goes by: Gemini's `MAX_TOKENS`, OpenAI's `length`. */
const capped = (stopped: string): boolean => stopped === 'MAX_TOKENS' || stopped === 'length';

async function geminiJson(
  up: Extract<Upstream, { kind: 'gemini' }>,
  prompt: string,
  maxOutputTokens: number,
  think: boolean,
): Promise<{ text: string; stopped: string }> {
  /* `thinkingConfig` belongs to one family of models, and sending it to any
     other is a 400 — the model is an env var here, so the field is gated on
     its name rather than assumed. Pro has no off switch; 128 is its floor. */
  const thinking =
    think || !/gemini-2\.5/i.test(up.model)
      ? {}
      : { thinkingConfig: { thinkingBudget: /pro/i.test(up.model) ? 128 : 0 } };

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(up.model)}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': up.apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.4, responseMimeType: 'application/json', maxOutputTokens, ...thinking },
      }),
      // A cold model can be slow; give up before the function times out.
      signal: AbortSignal.timeout(timeoutFor(up)),
    },
  );

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Gemini returned ${res.status}. ${detail.slice(0, 300)}`);
  }

  const payload = (await res.json()) as any;
  return {
    text: (payload?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p?.text ?? '').join(''),
    stopped: String(payload?.candidates?.[0]?.finishReason ?? ''),
  };
}

async function openaiJson(
  up: Extract<Upstream, { kind: 'openai' }>,
  prompt: string,
  maxOutputTokens: number,
): Promise<{ text: string; stopped: string }> {
  const res = await fetch(`${up.base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(up) },
    body: JSON.stringify({
      model: up.model,
      /* Some local gateways read this to pin which backend serves the request
         and strips it before forwarding; a server that does not know the field
         ignores it. Omitted entirely when unset, so nothing has to. */
      ...(up.provider ? { provider: up.provider } : {}),
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.4,
      max_tokens: maxOutputTokens,
      /* Asked for, not relied on: a small local model honours this
         inconsistently, which is why the fence stripping above stayed. */
      response_format: { type: 'json_object' },
    }),
    signal: AbortSignal.timeout(timeoutFor(up)),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`The model service returned ${res.status}. ${detail.slice(0, 300)}`);
  }

  const payload = (await res.json()) as any;
  return {
    text: String(payload?.choices?.[0]?.message?.content ?? ''),
    stopped: String(payload?.choices?.[0]?.finish_reason ?? ''),
  };
}
