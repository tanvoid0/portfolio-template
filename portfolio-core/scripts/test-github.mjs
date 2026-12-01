/**
 * Self-check for the GitHub import route's pure half.
 *
 * The network half is not tested — it is `fetch` behind a token, and a check
 * that mocks GitHub only proves the mock works. What is tested is everything
 * that decides what ends up in the record: which repositories are offered,
 * what a draft says, and the one rule that has a privacy consequence if it
 * regresses.
 *
 *   node scripts/test-github.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

const { slugify, firstProse, passesFilter, toDraft } = await import('../src/pages/api/admin/github.ts');
const { assetArch, assetPlatform, installCommands, isDownloadable, parseRepoUrl } = await import('../src/lib/github.ts');

/* -- paths out of a manifest ---------------------------------------------- */

const { repoPath } = await import('./lib/repo-path.mjs');
assert.equal(repoPath('docs/screenshots/home page.png'), 'docs/screenshots/home%20page.png');
assert.equal(repoPath('./.portfolio/logo.svg'), '.portfolio/logo.svg');
for (const path of ['../other/main/secret.yml?x=.svg', 'a/../../b.png', '/etc/a.png', 'a\\..\\b.png', 'a//b.png', '', 7]) {
  assert.equal(repoPath(path), null, `${path} leaves the repository`);
}
assert.equal(repoPath('a/%2e%2e/b.png'), 'a/%252e%252e/b.png', 'an encoded step is a file name, not a step');
assert.equal(repoPath('x.png?token=1#f'), 'x.png%3Ftoken%3D1%23f');

/* -- slugs ---------------------------------------------------------------- */

assert.equal(slugify('field-journal'), 'field-journal');
assert.equal(slugify('Birdsong — field notes & maps'), 'birdsong-field-notes-maps');
assert.equal(slugify('notes_web'), 'notes-web');
assert.ok(!slugify('--Weird--Name--').startsWith('-'), 'no leading separator in a slug');

/* -- README prose --------------------------------------------------------- */

const readme = `# Sample Service

[![build](https://img.shields.io/badge/build-passing-green)](https://example.com)

Small web service: opening hours for community buildings, with a page for each
and a calendar feed from the same process.

## Quick start
`;

const prose = firstProse(readme);
assert.ok(prose.startsWith('Small web service'), `the H1 and the badge row are skipped, got: ${prose}`);
assert.ok(!prose.includes('#'), 'a heading never becomes the tagline');
assert.ok(!prose.includes('!['), 'a badge never becomes the tagline');

assert.equal(firstProse('# Title only\n\n## Another\n'), '', 'a README with no prose yields nothing, not a heading');
assert.equal(firstProse('short\n'), '', 'a fragment too short to be a description is not one');
assert.equal(firstProse(''), '', 'an empty README is handled');
assert.equal(
  firstProse('| col | col |\n| --- | --- |\n\n<div>markup</div>\n'),
  '',
  'tables and raw HTML are not prose',
);

/* A command is long enough to pass every other test and describes nothing. */
assert.equal(
  firstProse('# Run Project\n\n`npm run dev -- --open`\n'),
  '',
  'a line that is only a backticked command is not a description',
);

assert.equal(
  firstProse('# Documentation Guide\n\nhttps://example.com/docs/how-to-document-an-api\n'),
  '',
  'a bare reference link is not a description either',
);

assert.equal(
  firstProse('# Bug\n\n- Language choice not remembered after the page is refreshed twice\n'),
  '',
  'a bullet is not a description, and an open defect is a bad tagline',
);
assert.equal(
  firstProse('1. Install the dependencies with pnpm before running anything else\n'),
  '',
  'a numbered step is not one either',
);

/* `tagline` is rendered as text, so markup that survives is printed literally. */
assert.equal(
  firstProse('Multi-format reader: PDF, EPUB, **Markdown**, plain text.\n'),
  'Multi-format reader: PDF, EPUB, Markdown, plain text.',
  'bold survives as its text, not as asterisks',
);
assert.ok(
  !firstProse('Reading list kept in **Markdown** and **SQLite**.\n').includes('*'),
  'no markdown character reaches the record',
);
assert.equal(
  firstProse('See the [integration guide](https://example.com/docs) for the whole wiring story.\n'),
  'See the integration guide for the whole wiring story.',
  'a link becomes its text, never its URL',
);

/* -- filtering ------------------------------------------------------------ */

const repo = (over = {}) => ({
  name: 'thing',
  owner: 'alex-sample',
  description: '',
  private: false,
  fork: false,
  archived: false,
  language: 'Rust',
  languages: [],
  topics: [],
  stars: 0,
  createdAt: '2026-07',
  pushedAt: '2026-08',
  sizeKb: 500,
  url: 'https://github.com/alex-sample/thing',
  license: 'MIT',
  homepage: '',
  openIssues: 0,
  defaultBranch: 'main',
  ...over,
});

/** Languages in the shape `fetchRepoLanguages` returns them. */
const langs = (...shares) => shares.map(([name, percent]) => ({ name, bytes: percent * 100, percent }));

const wideOpen = { since: '', minSizeKb: 0, includeArchived: true, includePrivate: true };

assert.ok(passesFilter(repo(), wideOpen));
assert.ok(!passesFilter(repo({ private: true }), { ...wideOpen, includePrivate: false }));
assert.ok(!passesFilter(repo({ archived: true }), { ...wideOpen, includeArchived: false }));
assert.ok(!passesFilter(repo({ sizeKb: 10 }), { ...wideOpen, minSizeKb: 50 }), 'a stub is filtered out by size');
assert.ok(!passesFilter(repo({ createdAt: '2019-03' }), { ...wideOpen, since: '2024-01' }), 'old repos drop out');
assert.ok(
  passesFilter(repo({ createdAt: '' }), { ...wideOpen, since: '2024-01' }),
  'an unknown creation date is kept rather than guessed away',
);

/* -- drafting ------------------------------------------------------------- */

const publicDraft = toDraft(
  repo({ description: 'A desktop reading list.' }),
  langs(['Rust', 70], ['Python', 30]),
  readme,
  42,
);

assert.equal(publicDraft.name, 'thing');
assert.equal(publicDraft.tagline, 'A desktop reading list.', "GitHub's description wins when there is one");
assert.equal(publicDraft.repoUrl, 'https://github.com/alex-sample/thing', 'a public repo keeps its link');
assert.deepEqual(publicDraft.stack, ['Rust', 'Python'], 'every detected language, not just the primary one');
assert.equal(publicDraft.commits, 42, 'the commit count travels with the draft as evidence');
assert.equal(publicDraft.languages.length, 2, 'and so does the full breakdown, unfiltered');

/* The stack is what a reader sees, and a stylesheet that came along for the ride
   is not part of it. The panel still gets the whole breakdown on `languages`. */
const trace = toDraft(repo(), langs(['Java', 96], ['CSS', 3], ['Shell', 1]), '');
assert.deepEqual(trace.stack, ['Java'], 'a trace language is not a stack entry');
assert.equal(trace.languages.length, 3, 'but nothing is hidden from the person deciding');
assert.equal(publicDraft.period, '2026', 'one year in and out reads as a single year');
assert.equal(toDraft(repo({ createdAt: '2025-01' }), [], '').period, '2025 — 2026');
assert.equal(toDraft(repo(), [], '').commits, -1, 'an unknown commit count is not a confident zero');

// The prose fields are never invented from a README. They come back blank and
// listed in `needsWriting`, which is the whole point of "propose, never write".
assert.equal(publicDraft.problem, '');
assert.equal(publicDraft.approach, '');
assert.deepEqual(publicDraft.outcome, []);
for (const field of ['problem', 'approach', 'outcome']) {
  assert.ok(publicDraft.needsWriting.includes(field), `${field} is flagged as unwritten`);
}

/* A description gets the same two filters as README prose: it is written by the
   same hand, in the same markdown, with the same dashes in it. */
const messy = toDraft(repo({ description: 'A **small** seed-swap tracker.' }), [], '');
assert.equal(messy.tagline, 'A small seed-swap tracker.');

const fallback = toDraft(repo(), [], readme);
assert.ok(fallback.tagline.startsWith('Small web service'), 'with no description, the README supplies the tagline');

const noProse = toDraft(repo(), [], '');
assert.ok(noProse.needsWriting.includes('tagline'), 'a draft with no tagline says so');

/* The rule with a privacy consequence: repoUrl is resolved at BUILD time by
   Projects.astro and baked into public HTML. A private repository's URL in the
   content record would publish its existence on the next deploy. */
const privateDraft = toDraft(repo({ private: true }), langs(['Java', 100]), '');
assert.equal(privateDraft.repoUrl, '', 'a private repository is never given a public link');
assert.ok(
  privateDraft.needsWriting.some((f) => f.startsWith('repoUrl')),
  'and the blank link is explained rather than left looking like an omission',
);
assert.equal(privateDraft.kind, 'side', 'a private repository is not described as open-source');

/* -- release assets ------------------------------------------------------- */

/* The label decides which button somebody clicks, so a wrong guess hands them a
   file that will not run on their machine. Extension is a fact and wins; a name
   hint is a convention and only answers when the extension does not. */
assert.equal(assetPlatform('page-turner-1.2.0-setup.exe'), 'windows');
assert.equal(assetPlatform('PageTurner.msi'), 'windows');
assert.equal(assetPlatform('page-turner_1.2.0_amd64.deb'), 'linux');
assert.equal(assetPlatform('Page.Turner-1.2.0.AppImage'), 'linux');
assert.equal(assetPlatform('page-turner-1.2.0.dmg'), 'macos');
assert.equal(assetPlatform('app-release.apk'), 'android');

assert.equal(assetPlatform('page-turner-win-x64.zip'), 'windows', 'a name hint answers when the extension cannot');
assert.equal(assetPlatform('page-turner.linux.tar.gz'), 'linux');
assert.equal(assetPlatform('page-turner-darwin-arm64.tar.gz'), 'macos');

assert.equal(assetPlatform('checksums.txt'), '', 'an unlabelled file is left unlabelled, never guessed');
assert.equal(assetPlatform('page-turner-1.2.0.jar'), '', 'a cross-platform artefact belongs to no platform');
assert.equal(assetPlatform('windowsill-notes.pdf'), '', 'a substring inside a word is not a platform hint');

/* The asset names a release tool produces. A checksum
   inherits the platform label of the archive it belongs to, so leaving them in
   offers the same program twice and one of the two does not run. */
assert.equal(isDownloadable('field-journal-server-x86_64-pc-windows-msvc.zip'), true);
assert.equal(isDownloadable('field-journal-server-x86_64-pc-windows-msvc.zip.sha256'), false);
assert.equal(isDownloadable('field-journal-server-aarch64-apple-darwin.tar.xz'), true);
assert.equal(isDownloadable('field-journal-server-aarch64-apple-darwin.tar.xz.sha256'), false);
assert.equal(isDownloadable('dist-manifest.json'), false);
assert.equal(isDownloadable('sha256.sum'), false);
assert.equal(isDownloadable('SHA256SUMS.txt'), false, 'a checksum manifest is not a program');
assert.equal(isDownloadable('SHA256SUMS'), false);
assert.equal(isDownloadable('SeedTracker-2.0.0.apk'), true, 'and the filter does not eat the app beside it');
assert.equal(isDownloadable('source.tar.gz'), false);
assert.equal(isDownloadable('release.sig'), false);
assert.equal(isDownloadable('field-journal-server-x86_64-pc-windows-msvc-update'), false, 'the self-updater is not the program');
assert.equal(isDownloadable('field-journal-updater.exe'), false);
assert.equal(isDownloadable('release.asc'), false);

// The shell one-liners ARE the download for a server, and a name that merely
// contains "source" is not a source archive.
assert.equal(isDownloadable('field-journal-server-installer.sh'), true);
assert.equal(isDownloadable('field-journal-server-installer.ps1'), true);
assert.equal(isDownloadable('opensource-tool-1.0.0.dmg'), true);

/* Tauri's vocabulary for the same noise: a signature per bundle, an update
   manifest, and the .app.tar.gz the updater unpacks. */
assert.equal(isDownloadable('TimerApp_3.4.0_x64-setup.exe'), true);
assert.equal(isDownloadable('TimerApp_3.4.0_x64-setup.exe.sig'), false);
assert.equal(isDownloadable('latest.json'), false, 'the update manifest is not a download');
assert.equal(isDownloadable('TimerApp_aarch64.app.tar.gz'), false, 'the updater bundle is what the .dmg installs');
assert.equal(isDownloadable('TimerApp_3.4.0_aarch64.dmg'), true);
assert.equal(isDownloadable('Page.Turner_1.1.0_x64_en-US.msi'), true);

/* -- architecture --------------------------------------------------------- */

/* Two files, one platform label, different machines. Without the arch the page
   offers a mac user two identical "macOS" buttons and one of them is wrong. */
assert.equal(assetArch('TimerApp_3.4.0_aarch64.dmg'), 'arm64');
assert.equal(assetArch('TimerApp_3.4.0_x64.dmg'), 'x86-64');
assert.equal(assetArch('field-journal-server-x86_64-unknown-linux-gnu.tar.xz'), 'x86-64');
assert.equal(assetArch('TimerApp_3.4.0_amd64.AppImage'), 'x86-64');
assert.equal(assetArch('Page.Turner_1.1.0_x64-setup.exe'), 'x86-64');
assert.equal(assetArch('app-i686.tar.gz'), 'x86');
assert.equal(assetArch('MyApp-universal.dmg'), 'universal');
assert.equal(assetArch('field-journal-server-installer.sh'), '', 'a script belongs to no architecture');

/* -- install one-liners --------------------------------------------------- */

const notes = [
  '## Install field-journal-server 2.0.0',
  '',
  '### Install prebuilt binaries via shell script',
  '',
  '```sh',
  "curl --proto '=https' --tlsv1.2 -LsSf https://github.com/o/r/releases/download/v2.0.0/installer.sh | sh",
  '```',
  '',
  '### Install prebuilt binaries via powershell script',
  '',
  '```sh',
  'powershell -ExecutionPolicy Bypass -c "irm https://github.com/o/r/releases/download/v2.0.0/installer.ps1 | iex"',
  '```',
].join('\n');

const commands = installCommands(notes);
assert.equal(commands.length, 2);
assert.equal(commands[0].shell, 'sh');
assert.ok(commands[0].command.startsWith('curl'));
assert.equal(commands[1].shell, 'powershell', 'the fence says sh; what is inside it says otherwise');

/* This puts a command in front of somebody to paste into a shell, and a release
   body is prose from a repository. Only fenced blocks, only https, only a known
   fetcher, only one line. */
assert.deepEqual(installCommands('```sh\nrm -rf ~\n```'), [], 'a block that fetches nothing is not an installer');
assert.deepEqual(installCommands('```sh\ncurl http://example.com/x | sh\n```'), [], 'plain http is not offered');
assert.deepEqual(installCommands('Run `curl https://example.com | sh` yourself'), [], 'prose is not a code fence');
assert.deepEqual(
  installCommands('```sh\ncurl https://a.example | sh\nrm -rf /\n```'),
  [],
  'a multi-line block is not a one-liner, and the second line is why that matters',
);
assert.equal(installCommands(notes, 1).length, 1, 'the cap is honoured');
assert.deepEqual(installCommands(''), []);

assert.deepEqual(parseRepoUrl('https://github.com/alex-sample/page-turner'), {
  owner: 'alex-sample',
  repo: 'page-turner',
});

console.log('github: ok');
