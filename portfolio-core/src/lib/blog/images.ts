/**
 * Generated cover images: Gemini's image models, or a local OpenAI-compatible
 * image server. Either hands back a data URL that is stored nowhere: the owner
 * looks at it first, and keeping it goes through the same upload as a file.
 */

import { GEMINI_API_KEY, GEMINI_IMAGE_MODEL, IMAGE_BASE_URL, IMAGE_MODEL } from 'astro:env/server';
import { privateHost } from '../chat/tools';
import { sniffImage } from './media';

const environment = () => ({
  key: GEMINI_API_KEY,
  geminiModel: GEMINI_IMAGE_MODEL,
  base: IMAGE_BASE_URL?.replace(/\/+$/, ''),
  localModel: IMAGE_MODEL,
  hosted: Boolean(process.env.VERCEL),
});

export interface ImageSource {
  id: 'gemini' | 'local';
  /** Why it cannot be used, when it cannot. */
  reason?: string;
}

export function imageSources(env = environment()): ImageSource[] {
  const gemini = env.key && env.geminiModel ? undefined : 'Set GEMINI_API_KEY and GEMINI_IMAGE_MODEL.';
  let local = env.base && env.localModel ? undefined : 'Set IMAGE_BASE_URL and IMAGE_MODEL.';
  if (!local && env.hosted && (!URL.canParse(env.base!) || privateHost(new URL(env.base!).hostname))) {
    local = 'IMAGE_BASE_URL is a local address, which the live site cannot reach.';
  }
  return [
    { id: 'gemini', ...(gemini ? { reason: gemini } : {}) },
    { id: 'local', ...(local ? { reason: local } : {}) },
  ];
}

/** The bytes in either service's reply, as a data URL typed by what they are. */
export function imageData(payload: unknown): string {
  const reply = payload as {
    candidates?: { content?: { parts?: { inlineData?: { data?: string } }[] }; finishReason?: string }[];
    data?: { b64_json?: string }[];
  };
  const base64 =
    reply?.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)?.inlineData?.data ??
    reply?.data?.[0]?.b64_json;
  const type = base64 && sniffImage(Buffer.from(base64.slice(0, 32), 'base64'));
  if (!type) {
    const why = reply?.candidates?.[0]?.finishReason;
    throw new Error(`The image service returned no usable image${why ? ` (${why})` : ''}.`);
  }
  return `data:${type};base64,${base64}`;
}

export async function generateImage(source: unknown, prompt: string, env = environment()): Promise<string> {
  const found = imageSources(env).find((s) => s.id === source);
  if (!found) throw new Error('Unknown image source.');
  if (found.reason) throw new Error(found.reason);

  const gemini = found.id === 'gemini';
  const response = await fetch(
    gemini
      ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.geminiModel!)}:generateContent`
      : `${env.base}/images/generations`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(gemini ? { 'x-goog-api-key': env.key! } : {}) },
      body: JSON.stringify(
        gemini
          ? {
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '16:9' } },
            }
          : { model: env.localModel, prompt, n: 1, response_format: 'b64_json' },
      ),
      signal: AbortSignal.timeout(env.hosted ? 55_000 : 120_000),
    },
  );
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`The image service returned ${response.status}. ${detail.slice(0, 300)}`);
  }
  return imageData(await response.json());
}
