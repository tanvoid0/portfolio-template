/**
 * Fails when the repository is about to publish something it should not.
 *
 *   node scripts/guard.mjs
 *
 * Three checks over every file git would commit: private paths, strings shaped
 * like credentials, and metadata inside images (a photo can carry where it was
 * taken and by whom). It cannot know your name or your address, so read what
 * you commit as well.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PRIVATE_PATHS = [
  /(^|\/)\.env($|\.(?!example$))/,
  /(^|\/)\.data\//,
  /(^|\/)instance\/private\//,
  /(^|\/)JOB\//,
  /(^|\/)backup-before-split-.*\.json$/,
  /(^|\/)portfolio-backup[^/]*\.json$/,
  /(^|\/)cv\.pdf$/i,
  /^(?!instance\/public\/).*\.(pdf|docx?|rtf|odt|pages)$/i,
  /(^|\/)([^/]*[ _-])?(cv|resume)([ _-][^/]*)?\.txt$/i,
  /LinkedInDataExport/i,
  /^(?!instance\/public\/).*\.csv$/i,
  /^docs\/screenshots\//,
  /\.(pem|key|p12|pfx)$/i,
];

const SECRETS = [
  ['agent token or pairing secret', /\bpf[ab]_[A-Za-z0-9_-]{40,}/],
  ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI-style key', /\bsk-(proj-)?[A-Za-z0-9]{32,}/],
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[bpas]-[0-9]{8,}-[A-Za-z0-9-]+/],
  ['database URL with a password', /\bmongodb(\+srv)?:\/\/[^\s:/'"<>$]+:[^\s@/'"<>$]+@/],
  ['private key', /-----BEGIN ([A-Z]+ )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=]{20}/],
];

/** Names the metadata blocks an image carries, empty when it carries none. */
export function imageMetadata(bytes) {
  const found = [];
  if (bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47) {
    for (let at = 8; at + 12 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) {
      const type = bytes.toString('latin1', at + 4, at + 8);
      if (['eXIf', 'tEXt', 'zTXt', 'iTXt'].includes(type)) found.push(type);
    }
  } else if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    /* Segments up to the start of scan. E1 is EXIF or XMP, ED is IPTC, FE a comment. */
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda; ) {
      const marker = bytes[at + 1];
      if (marker === 0xe1) found.push('EXIF/XMP');
      if (marker === 0xed) found.push('IPTC');
      if (marker === 0xfe) found.push('comment');
      at += 2 + bytes.readUInt16BE(at + 2);
    }
  } else if (bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    for (let at = 12; at + 8 <= bytes.length; ) {
      const type = bytes.toString('latin1', at, at + 4);
      const size = bytes.readUInt32LE(at + 4);
      if (type === 'EXIF' || type === 'XMP ') found.push(type.trim());
      at += 8 + size + (size % 2);
    }
  }
  return found;
}

/** What is wrong with one file, as sentences. */
export function inspect(path, bytes) {
  if (PRIVATE_PATHS.some((pattern) => pattern.test(path))) return ['is a private path and must not be committed'];
  if (/\.(png|jpe?g|webp)$/i.test(path)) {
    const metadata = imageMetadata(bytes);
    return metadata.length ? [`carries image metadata (${metadata.join(', ')}): strip it`] : [];
  }
  const text = bytes.toString('latin1');
  return SECRETS.filter(([, pattern]) => pattern.test(text)).map(([name]) => `looks like it holds a ${name}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { maxBuffer: 64 * 1024 * 1024 })
    .toString('utf8')
    .split('\0')
    .filter(Boolean);

  const problems = [];
  for (const path of new Set(files)) {
    let bytes;
    try {
      bytes = readFileSync(path);
    } catch {
      continue; // listed by git, deleted on disk
    }
    for (const problem of inspect(path, bytes)) problems.push(`${path} ${problem}`);
  }

  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`guard: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`guard: clean, ${new Set(files).size} files`);
}
