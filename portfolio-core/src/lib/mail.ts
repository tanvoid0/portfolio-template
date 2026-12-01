/**
 * Outbound mail over Gmail SMTP.
 *
 * Volume here is a handful of messages a week — one verification code per
 * agency, one notification per first open — so a transactional provider with
 * its own domain and DNS records would be all setup and no benefit. Gmail's
 * outbound infrastructure also lands in corporate inboxes more reliably than a
 * cold sending domain would.
 *
 * Authentication is an app password, which requires 2-Step Verification on the
 * account. That credential can send as the whole mailbox, so it belongs in the
 * environment and nowhere else.
 *
 * Every send is optional: if the credentials are absent the app runs exactly as
 * it did before, minus the features that need mail.
 */

import { getSecret } from 'astro:env/server';
import type { Transporter } from 'nodemailer';

/**
 * `getSecret` rather than the generated bindings: `mailConfigured()` has to
 * reflect the environment as it stands at the moment of the call, not as it
 * stood when the module first loaded.
 */
const env = (name: string): string | undefined => getSecret(name);

/**
 * Google displays app passwords as four space-separated groups. Pasting them
 * verbatim is the obvious thing to do, so strip whitespace rather than fail
 * authentication over it. Also collapses a whitespace-only value to empty, so
 * a placeholder like `GMAIL_APP_PASSWORD=" "` reads as "not configured".
 */
function appPassword(): string {
  return (env('GMAIL_APP_PASSWORD') ?? '').replace(/\s+/g, '');
}

export function mailConfigured(): boolean {
  return Boolean(env('GMAIL_USER')?.includes('@') && appPassword());
}

/** Where operational notices go. Falls back to the sending account. */
export function ownerAddress(): string | undefined {
  return env('OWNER_EMAIL') || env('GMAIL_USER');
}

let cached: Transporter | null = null;

async function transport(): Promise<Transporter> {
  if (cached) return cached;
  const { createTransport } = await import('nodemailer');
  cached = createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: env('GMAIL_USER')!, pass: appPassword() },
  });
  return cached;
}

export interface Mail {
  to: string;
  subject: string;
  text: string;
  /** Optional. Sent alongside `text`, never instead of it — a client that
   *  refuses HTML must still get a readable message. */
  html?: string;
  /** Only the scheduled backup uses this. Nodemailer's own attachment shape. */
  attachments?: { filename: string; content: string; contentType?: string }[];
}

/**
 * Sends and reports whether it worked. Callers decide what a failure means:
 * a verification code that cannot be delivered must fail the request, whereas a
 * notification to the owner must never break a legitimate agency's access.
 */
export async function sendMail(mail: Mail): Promise<boolean> {
  if (!mailConfigured()) return false;
  try {
    const from = env('GMAIL_USER')!;
    await (await transport()).sendMail({ from, replyTo: ownerAddress(), ...mail });
    return true;
  } catch {
    return false;
  }
}
