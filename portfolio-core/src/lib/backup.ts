/**
 * Backup / restore.
 *
 * One versioned envelope carries every slice of state the dashboard owns, so a
 * download is a complete snapshot and an upload puts the site back exactly as
 * it was — including the token hashes, without which previously issued access
 * links would stop working.
 *
 * The envelope is versioned rather than free-form: `parseBackup` refuses a file
 * from a newer build, and walks older ones forward through `MIGRATIONS` before
 * anything is validated or written. That is what makes an old export still
 * restorable after the data shape changes.
 */

import { contentProblems } from '@profile/data/schema';
import {
  clearPublicContent,
  readApplications,
  readPrivateRecord,
  readPublicContent,
  writePrivateRecord,
  writePublicContent,
} from './records';
import { listMedia, MEDIA_SOURCES, saveMedia, sniffImage, type MediaSource } from './blog/media';
import { listPosts, restorePost, viewCount } from './blog/store';
import type { Post } from './blog/types';
import { PV_COUNT } from './count';
import { getStore, KEYS } from './store';
import { listTokens, readAccessLog, replaceAccessLog, writeToken } from './tokens';
import type { Application } from './documents';
import type { AccessLogEntry, AccessToken } from './tokens';
import type { PrivateData } from '@profile/data/private-default';
import type { SiteContent } from '@profile/data/types';
import * as theme from '@profile/theme';

export const BACKUP_FORMAT = 'pf-portfolio-backup';
export const BACKUP_VERSION = 1;

export const BACKUP_PARTS = ['private', 'content', 'tokens', 'log', 'applications', 'posts', 'media'] as const;
export type BackupPart = (typeof BACKUP_PARTS)[number];
/** What an export holds unasked, and what the cron mails. Images would not fit an attachment. */
export const DEFAULT_PARTS: readonly BackupPart[] = BACKUP_PARTS.filter((p) => p !== 'media');

/** A post and its view count, which is kept outside it. */
export type BackupPost = Post & { views?: number };
export interface BackupMedia {
  source: MediaSource;
  /** Base64. The id is the hash of these bytes, so it is worked out again on the way in. */
  data: string;
}

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  /** Which slices this file carries — a part absent here is left untouched. */
  parts: BackupPart[];
  private?: PrivateData;
  /** `null` means "no override stored", i.e. serve the content built into the repo. */
  content?: SiteContent | null;
  tokens?: AccessToken[];
  log?: AccessLogEntry[];
  /** Saved applications, with their tailored CV and letter. */
  applications?: Application[];
  /** Blog posts. Left out of `parts` where there are none. */
  posts?: BackupPost[];
  media?: BackupMedia[];
}

/* -------------------------------------------------------------------------- */
/* shape checks — shared with the individual admin routes                       */
/* -------------------------------------------------------------------------- */

/** Which sections a private record must carry is the profile's own question. */
export const isPrivateData = theme.content.isPrivateData;

/**
 * Which arrays a restore must carry is a question about the content shape, so
 * the profile answers it. Re-exported because every caller here treats content
 * validation as part of the backup module.
 */
export const isSiteContent = theme.content.isSiteContent;

function isAccessToken(value: unknown): value is AccessToken {
  const t = value as AccessToken;
  return (
    !!t &&
    typeof t === 'object' &&
    typeof t.id === 'string' &&
    typeof t.hash === 'string' &&
    t.hash.length > 0 &&
    Array.isArray(t.scopes)
  );
}

function isLogEntry(value: unknown): value is AccessLogEntry {
  const e = value as AccessLogEntry;
  return !!e && typeof e === 'object' && typeof e.at === 'string' && typeof e.outcome === 'string';
}

/**
 * Only the fields an application has always had.
 *
 * Everything in the pipeline half — status, dates, source, notes — arrived
 * after applications already existed, so a record from before is still a valid
 * record and must not be rejected here.
 */
function isApplication(value: unknown): value is Application {
  const a = value as Application;
  return (
    !!a &&
    typeof a === 'object' &&
    typeof a.id === 'string' &&
    typeof a.company === 'string' &&
    typeof a.role === 'string'
  );
}

/** A published post's html reaches the public page, and its slug an address and a counter key. */
function isPost(value: unknown): value is BackupPost {
  const p = value as BackupPost;
  return (
    !!p &&
    typeof p.id === 'string' &&
    typeof p.slug === 'string' &&
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.slug) &&
    typeof p.createdAt === 'string' &&
    typeof p.updatedAt === 'string' &&
    typeof p.draft?.title === 'string' &&
    Array.isArray(p.draft.tags) &&
    typeof p.source === 'object' &&
    Array.isArray(p.thread) &&
    (!p.published || (typeof p.published.html === 'string' && typeof p.published.publishedAt === 'string'))
  );
}

function isMedia(value: unknown): value is BackupMedia {
  const m = value as BackupMedia;
  return (
    !!m && MEDIA_SOURCES.includes(m.source) && typeof m.data === 'string' && !!sniffImage(Buffer.from(m.data, 'base64'))
  );
}

/* -------------------------------------------------------------------------- */
/* export                                                                      */
/* -------------------------------------------------------------------------- */

export async function exportBackup(parts: BackupPart[]): Promise<Backup> {
  const backup: Backup = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    parts,
  };

  if (parts.includes('private')) {
    // Read the record directly rather than through getPrivateData(), so
    // exporting never seeds the store as a side effect.
    backup.private = (await readPrivateRecord<PrivateData>()) ?? undefined;
    if (!backup.private) backup.parts = backup.parts.filter((p) => p !== 'private');
  }
  if (parts.includes('content')) {
    backup.content = await readPublicContent<SiteContent>();
  }
  if (parts.includes('tokens')) {
    // Through listTokens rather than raw keys, so the exported `views` is the
    // counter's answer and not the mirror on the record, which lags it.
    backup.tokens = await listTokens();
  }
  if (parts.includes('log')) {
    backup.log = await readAccessLog();
  }
  if (parts.includes('applications')) {
    backup.applications = await readApplications();
  }
  if (parts.includes('posts')) {
    const posts = await listPosts();
    // Dropped when empty, so a site with no blog exports what it always did.
    if (posts.length) backup.posts = await Promise.all(posts.map(async (p) => ({ ...p, views: await viewCount(p.slug) })));
    else backup.parts = backup.parts.filter((p) => p !== 'posts');
  }
  if (parts.includes('media')) {
    backup.media = (await listMedia()).map(({ source, bytes }) => ({ source, data: bytes.toString('base64') }));
  }

  return backup;
}

/* -------------------------------------------------------------------------- */
/* migration                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * `n` upgrades a v`n` envelope to v`n+1`. Add an entry here whenever
 * BACKUP_VERSION goes up; leaving a gap makes the restore fail loudly rather
 * than writing half-converted data.
 */
const MIGRATIONS: Record<number, (backup: any) => any> = {
  // 1: (b) => ({ ...b, version: 2, /* … */ }),
};

/**
 * Wraps a file that is not an envelope at all. Covers the two bare JSON shapes
 * a user plausibly already has on disk: the public-content blob copied out of
 * the dashboard editor, and a hand-kept private record.
 */
function adopt(raw: any, notes: string[]): Backup | null {
  if (isSiteContent(raw)) {
    notes.push('Recognised a bare public-content file and wrapped it as a content-only backup.');
    return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), parts: ['content'], content: raw };
  }
  if (isPrivateData(raw)) {
    notes.push('Recognised a bare private-record file and wrapped it as a record-only backup.');
    return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), parts: ['private'], private: raw };
  }
  return null;
}

export type ParseResult = { backup: Backup; notes: string[] } | { error: string };

export function parseBackup(raw: unknown): ParseResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'That file is not a JSON object.' };
  }

  const notes: string[] = [];
  let backup = raw as any;

  if (backup.format === undefined) {
    const adopted = adopt(backup, notes);
    if (!adopted) {
      return { error: 'Unrecognised file: it is neither a backup envelope nor a bare content/record file.' };
    }
    backup = adopted;
  }

  if (backup.format !== BACKUP_FORMAT) {
    return { error: `Wrong backup format: expected "${BACKUP_FORMAT}", got "${String(backup.format)}".` };
  }

  const version = Number(backup.version);
  if (!Number.isInteger(version) || version < 1) {
    return { error: `Backup version is missing or invalid ("${String(backup.version)}").` };
  }
  if (version > BACKUP_VERSION) {
    return {
      error: `This file was written by a newer version of the site (v${version}, this build reads v${BACKUP_VERSION}). Deploy the newer build before restoring.`,
    };
  }

  // Walk forward one version at a time.
  let current = version;
  while (current < BACKUP_VERSION) {
    const step = MIGRATIONS[current];
    if (!step) return { error: `No migration from backup v${current} to v${current + 1}.` };
    backup = step(backup);
    current = Number(backup.version);
    if (!Number.isInteger(current)) return { error: `Migration from v${version} produced an invalid version.` };
  }
  if (version < BACKUP_VERSION) notes.push(`Migrated from backup v${version} to v${BACKUP_VERSION}.`);

  // Parts list — tolerate an older/hand-edited file that omits it.
  const declared: BackupPart[] = Array.isArray(backup.parts)
    ? backup.parts.filter((p: unknown): p is BackupPart => (BACKUP_PARTS as readonly string[]).includes(p as string))
    : BACKUP_PARTS.filter((p) => backup[p] !== undefined);

  if (declared.length === 0) return { error: 'The backup contains no restorable sections.' };

  // Validate every declared part before anything is written.
  if (declared.includes('private') && !isPrivateData(backup.private)) {
    return { error: 'The private record in this backup does not match the expected shape.' };
  }
  if (declared.includes('content') && backup.content !== null) {
    const problems = contentProblems(backup.content);
    if (problems.length) {
      return { error: `The public content in this backup does not match the expected shape: ${problems.slice(0, 5).join('; ')}` };
    }
  }
  if (declared.includes('tokens')) {
    if (!Array.isArray(backup.tokens) || !backup.tokens.every(isAccessToken)) {
      return { error: 'The access-link section in this backup is malformed.' };
    }
  }
  if (declared.includes('log')) {
    if (!Array.isArray(backup.log) || !backup.log.every(isLogEntry)) {
      return { error: 'The access-log section in this backup is malformed.' };
    }
  }
  if (declared.includes('applications')) {
    if (!Array.isArray(backup.applications) || !backup.applications.every(isApplication)) {
      return { error: 'The applications section in this backup is malformed.' };
    }
  }
  if (declared.includes('posts')) {
    if (!Array.isArray(backup.posts) || !backup.posts.every(isPost)) {
      return { error: 'The blog posts section in this backup is malformed.' };
    }
  }
  if (declared.includes('media')) {
    if (!Array.isArray(backup.media) || !backup.media.every(isMedia)) {
      return { error: 'The blog images section in this backup is malformed.' };
    }
  }

  return { backup: { ...backup, version: BACKUP_VERSION, parts: declared } as Backup, notes };
}

/* -------------------------------------------------------------------------- */
/* restore                                                                     */
/* -------------------------------------------------------------------------- */

export type RestoreMode = 'merge' | 'replace';

export interface RestoreReport {
  private?: 'restored';
  content?: 'restored' | 'cleared';
  tokens?: { written: number; removed: number };
  log?: { entries: number };
  applications?: { entries: number };
  /** `skipped` are slugs another post holds. */
  posts?: { written: number; skipped: string[] };
  media?: { entries: number };
}

/**
 * `merge` (default) writes the backup's tokens alongside any that exist now;
 * `replace` first deletes every token that is not in the backup, so the store
 * ends up as an exact copy. Single-value sections are overwritten either way.
 * Posts and images are only ever added or overwritten, never deleted.
 */
export async function restoreBackup(
  backup: Backup,
  options: { mode?: RestoreMode; dryRun?: boolean } = {},
): Promise<RestoreReport> {
  const mode = options.mode ?? 'merge';
  const dryRun = options.dryRun ?? false;
  const store = getStore();
  const report: RestoreReport = {};

  if (backup.parts.includes('private') && backup.private) {
    // Written raw so `updatedAt` stays as it was at export time.
    if (!dryRun) await writePrivateRecord(backup.private);
    report.private = 'restored';
  }

  if (backup.parts.includes('content')) {
    if (backup.content === null || backup.content === undefined) {
      if (!dryRun) await clearPublicContent();
      report.content = 'cleared';
    } else {
      if (!dryRun) await writePublicContent(backup.content);
      report.content = 'restored';
    }
  }

  if (backup.parts.includes('tokens') && backup.tokens) {
    const incoming = backup.tokens;
    let removed = 0;

    if (mode === 'replace') {
      const keep = new Set(incoming.map((t) => t.hash));
      const existing = await store.keys(KEYS.tokenPrefix);
      for (const key of existing) {
        const hash = key.slice(KEYS.tokenPrefix.length);
        if (keep.has(hash)) continue;
        if (!dryRun) {
          await store.del(key);
          // The view counter is a separate key and would otherwise survive the
          // link it belongs to.
          await store.del(KEYS.tokenViews(hash));
        }
        removed += 1;
      }
    }

    if (!dryRun) {
      for (const token of incoming) await writeToken(token);
    }
    report.tokens = { written: incoming.length, removed };
  }

  if (backup.parts.includes('log') && backup.log) {
    if (!dryRun) await replaceAccessLog(backup.log);
    report.log = { entries: backup.log.length };
  }

  if (backup.parts.includes('applications') && backup.applications) {
    // One key holding the whole list, so this is a replace either way — there
    // is no per-application identity to merge on that the dashboard exposes.
    if (!dryRun) await store.set(KEYS.applications, backup.applications);
    report.applications = { entries: backup.applications.length };
  }

  // Before the posts, so a cover is there when its post comes back.
  if (backup.parts.includes('media') && backup.media) {
    if (!dryRun) for (const image of backup.media) await saveMedia(Buffer.from(image.data, 'base64'), image.source);
    report.media = { entries: backup.media.length };
  }

  if (backup.parts.includes('posts') && backup.posts) {
    const holder = new Map((await listPosts()).map((p) => [p.slug, p.id]));
    const skipped: string[] = [];
    for (const { views, ...post } of backup.posts) {
      if ((holder.get(post.slug) ?? post.id) !== post.id) {
        skipped.push(post.slug);
        continue;
      }
      holder.set(post.slug, post.id);
      if (dryRun) continue;
      await restorePost(post);
      // Never lowered: views counted since the export are real ones.
      if (Number(views) > (await viewCount(post.slug))) await store.set(`${PV_COUNT}/blog/${post.slug}`, Number(views));
    }
    report.posts = { written: backup.posts.length - skipped.length, skipped };
  }

  return report;
}

/** `portfolio-backup-2026-07-28.json` */
export function backupFilename(at = new Date()): string {
  return `portfolio-backup-${at.toISOString().slice(0, 10)}.json`;
}
