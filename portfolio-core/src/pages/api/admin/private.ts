import type { APIRoute } from 'astro';
import { fail, ok, json, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { requireAdmin } from '../../../lib/auth';
import { getPrivateData, setPrivateData } from '../../../lib/private-data';
import { isPrivateData } from '../../../lib/backup';
import { notifyHook } from '../../../lib/hooks';
import type { PrivateData } from '@profile/data/private-default';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;
  return json({ ok: true, data: await getPrivateData() });
};

export const PUT: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('admin', clientId(request), LIMITS.admin);
  if (!limit.allowed) return fail(429, 'Slow down.');

  const body = await readJsonBody<{ data?: PrivateData }>(request, 1024 * 1024);
  const data = body?.data;

  // Shape check — enough to stop a malformed save wiping the record.
  if (!isPrivateData(data)) {
    return fail(400, 'Payload does not match the expected private-record shape.');
  }

  await setPrivateData(data);
  /* Every fit verdict is cached against the record, so a record edit is the
     one event that can un-park a row. The scheduler re-screens on it. */
  notifyHook('private.updated');
  return ok({ updatedAt: new Date().toISOString() });
};
