import type { APIRoute } from 'astro';
import { CRON_SECRET } from 'astro:env/server';
import { fail, ok } from '../../../lib/http';
import { timingSafeEqual } from '../../../lib/crypto';
import { exportBackup, backupFilename, DEFAULT_PARTS } from '../../../lib/backup';
import { sendMail, ownerAddress, mailConfigured } from '../../../lib/mail';
import { backupEmail } from '@profile/mail-template';

export const prerender = false;

/**
 * The weekly snapshot, mailed to the owner.
 *
 * The database holds the only copy of the private record AND the hash of every issued
 * access link. Losing it does not just lose data: every link already in an
 * agency's inbox stops working, with no way to tell those recipients apart
 * afterwards. A manual "download a backup" button covers that only for as long
 * as somebody remembers to press it.
 *
 * The mailbox is the storage. That is a deliberate trade — the file carries the
 * full private record, so it is only ever sent to `OWNER_EMAIL`, which is the
 * owner's own inbox, and the message says plainly how sensitive it is. Anywhere
 * else would mean a second place to secure.
 *
 * Vercel calls this on the schedule in `vercel.json`, with `CRON_SECRET` as a
 * bearer token. Without that variable set the route refuses outright rather
 * than exposing an unauthenticated export of everything.
 */
export const GET: APIRoute = async ({ request }) => {
  const expected = CRON_SECRET;
  if (!expected || expected.length < 32) return fail(503, 'CRON_SECRET needs 32 characters or more.');

  const supplied = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!supplied || !timingSafeEqual(supplied, expected)) return fail(401, 'Not authorised.');

  const owner = ownerAddress();
  if (!mailConfigured() || !owner) return fail(503, 'Mail is not configured, nowhere to send the backup.');

  const backup = await exportBackup([...DEFAULT_PARTS]);
  const content = JSON.stringify(backup, null, 2);
  const filename = backupFilename();

  // Unlike every other send in the app, a failure here is the whole point of
  // the request — report it so a failing schedule is visible in the logs.
  const delivered = await sendMail({
    to: owner,
    ...backupEmail({
      filename,
      bytes: Buffer.byteLength(content, 'utf8'),
      parts: backup.parts,
      tokens: backup.tokens?.length ?? 0,
    }),
    attachments: [{ filename, content, contentType: 'application/json' }],
  });

  if (!delivered) return fail(502, 'The backup could not be sent.');
  return ok({ sent: true, filename, parts: backup.parts });
};
