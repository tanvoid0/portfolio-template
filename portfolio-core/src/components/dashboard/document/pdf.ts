/**
 * Reading the printed PDF back, in the browser.
 *
 * The one file the employer receives is a PDF the owner printed from the
 * preview, and until now nothing read it back in the dashboard: the ATS gate
 * checked the model's document, not the file. This extracts the text layer
 * from that PDF so `extractionFindings` can report on the file itself.
 *
 * `pdfjs-dist` is about a megabyte, so this module is imported dynamically from
 * `store.ts` only when a file is actually dropped in. The worker is emitted as
 * a normal asset through `new URL(..., import.meta.url)`, which Vite rewrites to
 * a same-origin `/_astro/` URL: `script-src 'self'` holds and no CDN or blob
 * worker is ever loaded. A PDF never leaves the browser.
 */

import * as pdfjs from 'pdfjs-dist';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

/** The text an extractor gets out of the file, page by page, joined with newlines. */
export async function extractPdfText(file: File): Promise<string> {
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  const pdf = await task.promise;
  const pages: string[] = [];
  try {
    for (let n = 1; n <= pdf.numPages; n += 1) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
    }
  } finally {
    await task.destroy();
  }
  return pages.join('\n');
}
