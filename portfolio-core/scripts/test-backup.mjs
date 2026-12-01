/**
 * Self-check for the backup envelope: parsing, version gating, migration and
 * restore. Uses the development file store, so run it from a scratch directory
 * (it writes `.data/store.json` under the current working directory).
 *
 *   node scripts/test-backup.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Lets the extensionless relative imports inside `src/` resolve under plain node.
register('./ts-resolve.mjs', import.meta.url);

const cwd = process.cwd();
const scratch = await mkdtemp(join(tmpdir(), 'backup-check-'));
process.chdir(scratch);

const { parseBackup, restoreBackup, exportBackup, BACKUP_FORMAT, BACKUP_VERSION } = await import(
  new URL('../src/lib/backup.ts', import.meta.url).href
);

// The active profile's own seed data, rather than a hand-written shape. That
// makes this a check on something worth checking: whatever a profile ships as
// its defaults must survive its own backup validator.
const { defaultPrivateData } = await import('@profile/data/private-default');
const { defaultContent } = await import('@profile/data/site');

const { withFullName } = await import('../src/lib/records.ts');

const privateRecord = defaultPrivateData;
const siteContent = defaultContent;
const envelope = {
  format: BACKUP_FORMAT,
  version: BACKUP_VERSION,
  exportedAt: '2026-07-28T00:00:00.000Z',
  parts: ['private', 'content', 'tokens', 'log'],
  private: privateRecord,
  content: siteContent,
  tokens: [{ id: 't1', hash: 'abc', label: 'L', scopes: ['contact'] }],
  log: [{ at: '2026-07-28T00:00:00.000Z', tokenId: 't1', label: 'L', outcome: 'granted', agent: '', country: '' }],
};

/* --- rejection paths -------------------------------------------------- */

assert.ok('error' in parseBackup(null), 'null is rejected');
assert.ok('error' in parseBackup({ nope: 1 }), 'unrecognised object is rejected');
assert.ok('error' in parseBackup({ ...envelope, format: 'something-else' }), 'wrong format is rejected');
assert.match(
  parseBackup({ ...envelope, version: BACKUP_VERSION + 1 }).error,
  /newer version/,
  'a future version is refused rather than half-read',
);
assert.match(
  parseBackup({ ...envelope, private: { contact: {} } }).error,
  /private record/i,
  'a malformed section is caught before anything is written',
);

/* --- acceptance paths ------------------------------------------------- */

const ok = parseBackup(envelope);
assert.ok(!('error' in ok), 'a well-formed envelope parses');
assert.deepEqual(ok.backup.parts, ['private', 'content', 'tokens', 'log']);

const bare = parseBackup(siteContent);
assert.deepEqual(bare.backup.parts, ['content'], 'a bare content file is adopted');
assert.equal(bare.notes.length, 1, 'adoption is reported as a note');

const bareRecord = parseBackup(privateRecord);
assert.deepEqual(bareRecord.backup.parts, ['private'], 'a bare private record is adopted');

/* --- dry run writes nothing ------------------------------------------- */

await restoreBackup(ok.backup, { dryRun: true });
let snapshot = await exportBackup(['private', 'content', 'tokens', 'log']);
assert.equal(snapshot.private, undefined, 'dry run left the private record untouched');
assert.equal(snapshot.tokens.length, 0, 'dry run wrote no tokens');

/* --- real restore round-trips ----------------------------------------- */

const report = await restoreBackup(ok.backup, { mode: 'replace' });
assert.equal(report.private, 'restored');
assert.deepEqual(report.tokens, { written: 1, removed: 0 });

snapshot = await exportBackup(['private', 'content', 'tokens', 'log']);
/* The export carries `fullName`, the seed does not: it is derived on every read
   rather than stored, so an exported envelope is the record AS READ. That is
   deliberate — it keeps an envelope human-readable, and it means one taken after
   the split still restores onto code that predates it. */
assert.deepEqual(snapshot.private, withFullName(privateRecord), 'the record round-trips byte for byte');
assert.deepEqual(snapshot.content, siteContent);
assert.equal(snapshot.tokens[0].hash, 'abc', 'the token hash survives, so issued links keep working');
assert.equal(snapshot.log.length, 1);

/* --- replace prunes, merge does not ----------------------------------- */

const extra = { ...envelope, tokens: [{ id: 't2', hash: 'def', label: 'L2', scopes: ['logbook'] }] };
await restoreBackup(parseBackup(extra).backup, { mode: 'merge' });
snapshot = await exportBackup(['tokens']);
assert.equal(snapshot.tokens.length, 2, 'merge keeps links that are not in the file');

await restoreBackup(parseBackup(extra).backup, { mode: 'replace' });
snapshot = await exportBackup(['tokens']);
assert.deepEqual(
  snapshot.tokens.map((t) => t.hash),
  ['def'],
  'replace prunes links that are not in the file',
);

/* --- content: null reverts to the built-in version -------------------- */

await restoreBackup(parseBackup({ ...envelope, parts: ['content'], content: null }).backup, {});
snapshot = await exportBackup(['content']);
assert.equal(snapshot.content, null, 'a null content section clears the override');


/* --- applications round-trip ------------------------------------------- */

// The part that made the Redis-to-Mongo migration lossless: without it, saved
// applications and their tailored documents do not cross.
const application = {
  id: 'a1',
  company: 'Test Ltd',
  role: 'Engineer',
  reference: 'REQ-1',
  jobAd: 'advert text',
  cv: null,
  letter: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const withApps = parseBackup({ ...envelope, parts: ['applications'], applications: [application] });
assert.ok('backup' in withApps, 'an applications-only backup parses');

const appReport = await restoreBackup(withApps.backup, { mode: 'replace' });
assert.deepEqual(appReport.applications, { entries: 1 });
assert.deepEqual(
  (await exportBackup(['applications'])).applications,
  [application],
  'a saved application round-trips whole, tailored documents included',
);

assert.ok(
  'error' in parseBackup({ ...envelope, parts: ['applications'], applications: [{ id: 'a1' }] }),
  'a malformed applications section is refused rather than written',
);

/* --- the blog --------------------------------------------------------- */

const { DEFAULT_PARTS } = await import(new URL('../src/lib/backup.ts', import.meta.url).href);
const { getStore } = await import(new URL('../src/lib/store.ts', import.meta.url).href);

assert.ok(DEFAULT_PARTS.includes('posts'), 'posts travel by default');
assert.ok(!DEFAULT_PARTS.includes('media'), 'images are opt-in: the cron mails the default parts');
assert.deepEqual((await exportBackup(['content', 'posts'])).parts, ['content'], 'no posts, no posts section');
assert.deepEqual(
  parseBackup({ ...envelope, parts: ['content', 'from-a-later-build'] }).backup.parts,
  ['content'],
  'an unknown section is ignored, which is why a new one needs no version bump',
);

const post = {
  id: 'p1',
  slug: 'hello',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  draft: { title: 'Hello', description: '', markdown: 'x', category: '', tags: [] },
  source: { mode: 'manual', input: '' },
  thread: [],
};
const png = Buffer.alloc(24);
png.write('\x89PNG\r\n\x1a\n', 'latin1');
png.write('IHDR', 12);
png.writeUInt32BE(2, 16);
png.writeUInt32BE(2, 20);
const image = { source: 'upload', data: png.toString('base64') };
const blog = parseBackup({ ...envelope, parts: ['posts', 'media'], posts: [{ ...post, views: 7 }], media: [image] }).backup;

await restoreBackup(blog, { dryRun: true });
assert.deepEqual((await exportBackup(['posts', 'media'])).media, [], 'dry run wrote no image');

await restoreBackup(blog);
const restored = await exportBackup(['posts', 'media']);
assert.deepEqual(restored.posts, [{ ...post, views: 7 }], 'a post and its view count round-trip');
assert.deepEqual(restored.media, [image], 'an image round-trips');

await getStore().incr('pv:count:/blog/hello', null);
await restoreBackup(blog);
assert.equal((await exportBackup(['posts'])).posts[0].views, 8, 'a restore never lowers a view count');

const clash = parseBackup({ ...envelope, parts: ['posts'], posts: [{ ...post, id: 'p2' }] }).backup;
assert.deepEqual((await restoreBackup(clash)).posts, { written: 0, skipped: ['hello'] }, 'a taken slug is skipped');

assert.ok('error' in parseBackup({ ...envelope, parts: ['posts'], posts: [{ ...post, slug: '../x' }] }));
assert.ok('error' in parseBackup({ ...envelope, parts: ['media'], media: [{ source: 'upload', data: 'PHN2Zz4=' }] }));

process.chdir(cwd);
await rm(scratch, { recursive: true, force: true });
console.log('backup self-check: all assertions passed');
