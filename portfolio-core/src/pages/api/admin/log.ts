import type { APIRoute } from 'astro';
import { json } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { readAccessLog } from '../../../lib/tokens';
import { isMissingStoreOnVercel } from '../../../lib/store';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  return json({
    ok: true,
    entries: await readAccessLog(),
    // Surfaced in the UI so a missing database binding is obvious rather than silent (only matters on Vercel — the dev file store is expected locally).
    persistent: !isMissingStoreOnVercel(),
  });
};
