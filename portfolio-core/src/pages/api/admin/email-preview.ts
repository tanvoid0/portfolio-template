import type { APIRoute } from 'astro';
import { json } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { previews } from '@profile/mail-template';

export const prerender = false;

/**
 * Every outbound message, rendered with invented data.
 *
 * The point is that it calls the same builders the send paths call, so what the
 * dashboard shows is the template itself rather than a mock-up of it. Nothing
 * is sent and nothing is read from the store — it is admin-only purely because
 * the dashboard is.
 *
 * Loaded on demand rather than folded into `/api/admin/overview`, which is
 * polled: the HTML is several kilobytes per message and would ride along on
 * every refresh for a panel that is usually closed.
 */
export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  return json({
    ok: true,
    previews: previews().map(({ id, label, description, mail }) => ({
      id,
      label,
      description,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    })),
  });
};
