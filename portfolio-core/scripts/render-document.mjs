#!/usr/bin/env node
/**
 * Renders a saved application's CV or cover letter to files.
 *
 * The dashboard renders these in the browser: print to PDF, or download the
 * `.doc`. That is the right place when a person is sitting there, and no use at
 * all from a terminal, from a queue, or from an agent driving an application
 * form. Both call the same `renderHtml`, so what this writes is what the
 * dashboard would have produced.
 *
 *   node scripts/render-document.mjs <application-id> [--kind cv|letter] [--out DIR]
 *   node scripts/render-document.mjs --file path/to/document.json [--out DIR]
 *
 * Run from the SITE directory, not from this package: `@profile` resolves from
 * the working directory, and `documents.ts` reaches the site's own CV settings
 * through it.
 *
 * Three files, because an application portal will ask for all three: `.html` to
 * print to PDF, `.doc` for the portals that refuse a PDF, and `.txt` for the
 * paste-your-CV box, which is usually the copy that actually gets indexed.
 *
 * They go to `JOB/out` unless `--out` says otherwise, and that default is the
 * point rather than a tidiness preference. A rendered CV carries the phone
 * number and the postal address off the private record, `JOB/` is gitignored,
 * and the working tree it would otherwise land in has a public remote. The root
 * `.gitignore` does carry a rule for this, but it names `cv.pdf`, and nothing
 * here is called that: the files come out as `Alex_Sample_CV_Globex`. So
 * the rule that stops a CV reaching GitHub is this line, not that one.
 * `apply-pack.mjs` defaults to the same place for the same reason.
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

/* The same line every self-check here opens with. Without it `DATABASE_URI` is
   unset, the store silently falls back to its on-disk stand-in, and this reads
   an empty list while the dashboard shows a full one. */
if (existsSync('.env')) process.loadEnvFile('.env');

const core = pathToFileURL('./node_modules/@portfolio/core/').href;
register(`${core}scripts/ts-resolve.mjs`);

const { renderHtml, renderText, extractionFindings } = await import(`${core}src/lib/documents.ts`);

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};

const out = flag('out', 'JOB/out');
const file = flag('file');
const kind = flag('kind', 'cv');
const id = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1]?.startsWith('--') !== true);

let doc;

if (file) {
  doc = JSON.parse(readFileSync(file, 'utf8'));
} else {
  if (!id) {
    console.error('Give an application id, or --file with a document JSON.');
    process.exit(1);
  }
  /* Read through the store rather than the HTTP route: this runs beside the
     app, and the route would want a session cookie this has no way to hold. */
  const { getStore, KEYS } = await import(`${core}src/lib/store.ts`);
  const applications = (await getStore().get(KEYS.applications)) ?? [];
  const application = applications.find((a) => a.id === id);

  if (!application) {
    console.error(`No application with id "${id}". Saved ids: ${applications.map((a) => a.id).join(', ') || 'none'}`);
    process.exit(1);
  }

  doc = application[kind];
  if (!doc) {
    console.error(`Application "${id}" has no ${kind}. Generate one first.`);
    process.exit(1);
  }
}

mkdirSync(out, { recursive: true });
/* The name comes from a record a token holder can write, so it stays a name:
   no folders, nothing a shell reads. */
const name = String(doc.filename ?? '').replace(/[\\/:*?"<>|&;$`%^]+/g, '-').replace(/^[.\s-]+/, '') || kind;
const base = `${out}/${name}`;

writeFileSync(`${base}.html`, renderHtml(doc, 'paginated'), 'utf8');
writeFileSync(`${base}.doc`, renderHtml(doc, 'flow'), 'utf8');
writeFileSync(`${base}.txt`, renderText(doc), 'utf8');

console.log(`${base}.html  open and print to PDF`);
console.log(`${base}.doc   for a portal that refuses PDFs`);
console.log(`${base}.txt   for the paste box`);

/**
 * `--pdf` prints the HTML through Chrome, because a portal wants a PDF.
 *
 * "Open it and print to PDF" is the instruction two lines above, and it is a
 * person sitting at a browser. LinkedIn's Easy Apply, and every ATS behind it,
 * takes PDF, DOC or DOCX; the `.doc` written here is HTML under a .doc name,
 * which Word opens and a CV parser is entitled to reject. So an application
 * driven from a terminal had no attachable file at all.
 *
 * Chrome rather than a PDF library: it is already installed on any machine
 * running the browser extension, it is the same engine the dashboard's own
 * print button uses, so the page comes out looking like what was reviewed, and
 * it costs no dependency. `CHROME_PATH` overrides the guesses.
 *
 * ponytail: not the default, and a missing Chrome is a warning rather than a
 * failure. The three files above are the deliverable; this is a fourth for the
 * portals that insist.
 */
if (args.includes('--pdf')) {
  const chrome =
    [
      process.env.CHROME_PATH,
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
    ].find((path) => path && existsSync(path)) ?? '';

  if (!chrome) {
    console.warn('No Chrome found for --pdf. Set CHROME_PATH, or print the .html yourself.');
  } else {
    /* Absolute, and through a file: URL: Chrome resolves neither a relative
       path nor a Windows drive letter as a page to load. */
    const { resolve } = await import('node:path');
    const { pathToFileURL } = await import('node:url');

    execFileSync(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--no-pdf-header-footer',
      `--print-to-pdf=${resolve(`${base}.pdf`)}`,
      pathToFileURL(resolve(`${base}.html`)).href,
    ]);

    console.log(`${base}.pdf   for the portal that wants one attached`);

    /* And then read it back out, which is the only check in this repo that
       looks at the file an employer receives rather than at the model it was
       rendered from. The dashboard's own check reads the model: it catches a
       missing contact block and a character that mangles, and it cannot catch
       a PDF that prints beautifully and extracts as half a CV.
       `pdftotext` is poppler's, it ships with git-for-windows and most Linux
       distributions, and a missing one is a warning rather than a failure for
       the same reason a missing Chrome is: the deliverable is the files. */
    let extracted = '';
    try {
      extracted = execFileSync('pdftotext', ['-q', resolve(`${base}.pdf`), '-'], { encoding: 'utf8' });
    } catch {
      console.warn('No pdftotext, so the PDF was not read back. Install poppler to check what a parser gets.');
    }

    if (extracted) {
      const findings = extractionFindings(doc, extracted);
      if (!findings.length) {
        console.log('\nRead back out of the PDF: everything a parser sorts on is there.');
      } else {
        console.log('\nRead back out of the PDF:');
        for (const finding of findings) console.log(`  ${finding.level === 'fix' ? '!' : '-'} ${finding.what}`);
      }
    }
  }
}

/* Explicit, because reading the store opens a mongoose connection and an open
   connection keeps the event loop alive: without this the script prints its
   three lines and then hangs until something kills it. */
process.exit(0);
