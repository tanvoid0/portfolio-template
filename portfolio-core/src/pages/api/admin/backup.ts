import type { APIRoute } from 'astro';
import { fail, json, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { requireAdmin } from '../../../lib/auth';
import {
  BACKUP_FORMAT,
  BACKUP_PARTS,
  BACKUP_VERSION,
  DEFAULT_PARTS,
  backupFilename,
  exportBackup,
  parseBackup,
  restoreBackup,
  type BackupPart,
  type RestoreMode,
} from '../../../lib/backup';

export const prerender = false;

/* Room for a file carrying blog images. Vercel itself stops a body at 4.5 MB, so
   a large one is restored through a local server on the same database. */
const MAX_BACKUP_BYTES = 64 * 1024 * 1024;

function requestedParts(value: string | null): BackupPart[] {
  if (!value) return [...DEFAULT_PARTS];
  const wanted = new Set(value.split(',').map((p) => p.trim()));
  return BACKUP_PARTS.filter((p) => wanted.has(p));
}

/**
 * GET  /api/admin/backup[?parts=private,content,tokens,log,applications,posts,media]
 *   Downloads a versioned snapshot. Defaults to everything but `media`.
 *
 * POST /api/admin/backup[?mode=merge|replace][&dryRun=1]
 *   Restores one. `dryRun=1` validates and reports what *would* change without
 *   writing, which is what the dashboard calls before asking for confirmation.
 */

export const GET: APIRoute = async ({ request, url }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const parts = requestedParts(url.searchParams.get('parts'));
  if (parts.length === 0) return fail(400, `No valid sections requested. Valid: ${BACKUP_PARTS.join(', ')}.`);

  const backup = await exportBackup(parts);

  // Content-Disposition makes `curl -OJ` and a plain link both land a file.
  return json(backup, 200, {
    'Content-Disposition': `attachment; filename="${backupFilename()}"`,
  });
};

export const POST: APIRoute = async ({ request, url }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const limit = await rateLimit('admin', clientId(request), LIMITS.admin);
  if (!limit.allowed) return fail(429, 'Slow down.');

  const mode: RestoreMode = url.searchParams.get('mode') === 'replace' ? 'replace' : 'merge';
  const dryRun = url.searchParams.get('dryRun') === '1';

  const body = await readJsonBody<unknown>(request, MAX_BACKUP_BYTES);
  if (body === null) return fail(400, 'Body is not valid JSON, or is larger than 64 MB.');

  // A restore may be posted either as the backup file itself or wrapped as
  // `{ backup: … }`, so a hand-written client cannot get it subtly wrong.
  const candidate =
    body && typeof body === 'object' && 'backup' in (body as Record<string, unknown>)
      ? (body as { backup: unknown }).backup
      : body;

  const parsed = parseBackup(candidate);
  if ('error' in parsed) return fail(400, parsed.error);

  const report = await restoreBackup(parsed.backup, { mode, dryRun });

  return json({
    ok: true,
    dryRun,
    mode,
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: parsed.backup.exportedAt,
    parts: parsed.backup.parts,
    notes: parsed.notes,
    report,
  });
};
