import { N8N_WEBHOOK_URL } from 'astro:env/server';

/**
 * Outbound events, for a scheduler that wants to know when something changed.
 *
 * The app cannot loop: a Vercel function ends at 55 seconds and there is no
 * queue. The loops live in n8n (see `docs/n8n/`),
 * and n8n's only ways in are a clock and a webhook. This is the webhook. One
 * POST per event, `{ event, id, at }`, fire and forget: a hook that is down
 * must never make a save fail, so the reply is not read and a throw is
 * swallowed.
 *
 * Unset, nothing is sent, which is production's state unless a tunnel is
 * wanted. The dashboard never calls n8n itself; the CSP forbids it and should.
 *
 * Same pattern as `deployHook` in `./content`: the app tells the outside world
 * a thing happened and takes no interest in what it does about it.
 */
export type HookEvent = 'private.updated' | 'application.status';

export function notifyHook(event: HookEvent, payload: Record<string, unknown> = {}): void {
  const url = N8N_WEBHOOK_URL;
  if (!url) return;

  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event, at: new Date().toISOString(), ...payload }),
    signal: AbortSignal.timeout(3_000),
  }).catch(() => undefined);
}
