/** Self-check for guard.mjs: each kind of problem is caught, a clean file is not. */

import assert from 'node:assert/strict';
import { imageMetadata, inspect } from './guard.mjs';

const none = Buffer.from('nothing to see');
assert.deepEqual(inspect('src/app.ts', none), []);
assert.deepEqual(inspect('site/.env.example', none), [], 'the example file is meant to be committed');
for (const path of ['.env', 'site/.env.local', '.data/store.json', 'instance/private/record.json', 'JOB/cv.txt', 'a/cv.pdf', 'site/portfolio-backup-2026-01-01.json']) {
  assert.equal(inspect(path, none).length, 1, `${path} is private`);
}

for (const path of ['My CV.docx', 'Nia CV.pdf', 'chef-cv.txt', 'resume.txt', 'LinkedInDataExport_01.zip', 'Positions.csv', 'PhoneNumbers.csv', 'docs/screenshots/dashboard-02.png']) {
  assert.equal(inspect(path, none).length, 1, `${path} is somebody's document`);
}
assert.deepEqual(inspect('instance/public/work/brochure.pdf', none), [], 'what is meant to be public may be a PDF');

/* Built from parts so that this file does not itself look like it holds one. */
const key = 'sk-ant-' + 'a'.repeat(24);
assert.equal(inspect('notes.md', Buffer.from(`key = ${key}`)).length, 1, 'a model key is caught');
for (const prefix of ['pfa_', 'pfb_']) {
  assert.equal(inspect('notes.md', Buffer.from(`token = ${prefix}${'A1'.repeat(22)}`)).length, 1, `a ${prefix} secret is caught`);
}
const url = 'mongodb+srv://' + 'user:hunter2@cluster.example.net';
assert.equal(inspect('notes.md', Buffer.from(url)).length, 1, 'a database password is caught');
assert.deepEqual(inspect('.env.example', Buffer.from('DATABASE_URI="mongodb+srv://<user>:<password>@host"')), []);

const chunk = (type, size = 0) => {
  const out = Buffer.alloc(12 + size);
  out.writeUInt32BE(size, 0);
  out.write(type, 4, 'latin1');
  return out;
};
const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
assert.deepEqual(imageMetadata(Buffer.concat([signature, chunk('IHDR', 13), chunk('IEND')])), []);
assert.deepEqual(imageMetadata(Buffer.concat([signature, chunk('IHDR', 13), chunk('eXIf', 4), chunk('IEND')])), ['eXIf']);

const jpeg = (marker) => Buffer.from([0xff, 0xd8, 0xff, marker, 0x00, 0x04, 0x00, 0x00, 0xff, 0xda]);
assert.deepEqual(imageMetadata(jpeg(0xe1)), ['EXIF/XMP']);
assert.deepEqual(imageMetadata(jpeg(0xe0)), [], 'a plain JFIF header is not metadata');

const webp = (type) => {
  const out = Buffer.alloc(24);
  out.write('RIFF', 0, 'latin1');
  out.write('WEBP', 8, 'latin1');
  out.write(type, 12, 'latin1');
  out.writeUInt32LE(4, 16);
  return out;
};
assert.deepEqual(imageMetadata(webp('EXIF')), ['EXIF']);
assert.deepEqual(imageMetadata(webp('VP8 ')), []);

console.log('test-guard: ok');
