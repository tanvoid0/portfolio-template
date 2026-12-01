import { clean } from '../format';
import type { ApplicationDocument, CvDocument, LetterDocument } from './types';

/* -------------------------------------------------------------------------- */
/* small helpers                                                               */
/* -------------------------------------------------------------------------- */

function esc(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* -------------------------------------------------------------------------- */
/* rendering                                                                   */
/* -------------------------------------------------------------------------- */

/** A4, and the white space around the text on every page. */
const PAGE = { width: 210, height: 297, padX: 16, padY: 15 };

/**
 * Print stylesheet.
 *
 * Two things are load-bearing.
 *
 * 1. `@page { margin: 0 }` in paginated mode. Chrome and Edge draw their
 *    header (document title and date) and footer (URL and page number) INSIDE
 *    the page margin. With no margin there is nowhere to draw them, so they
 *    disappear without the reader having to remember a checkbox in the print
 *    dialog. The margin comes back as padding on each `.page` box instead —
 *    padding on a single long flow would only apply to the first and last
 *    page, which is why the content is split into real page boxes.
 *
 * 2. The page-break rules:
 *    - `break-inside: avoid` on an *entry* keeps one job, one qualification or
 *      one certificate whole. It is NOT applied to the section, because a long
 *      experience section legitimately has to flow onto page two.
 *    - `break-after: avoid` on a heading stops a section title being stranded
 *      as the last line of a page.
 *    - `orphans`/`widows` stop a paragraph leaving a single line behind.
 *    They still matter in paginated mode: they are what the measuring pass
 *    reads, and they are the whole story in `flow` mode.
 */
const PRINT_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }

  body {
    font-family: Arial, Helvetica, "Liberation Sans", sans-serif;
    font-size: 10.5pt;
    line-height: 1.42;
    color: #000;
    orphans: 2;
    widows: 2;
  }

  /* Before pagination — and permanently, if scripting is off. */
  .flow {
    width: ${PAGE.width}mm;
    margin: 0 auto;
    padding: ${PAGE.padY}mm ${PAGE.padX}mm;
    background: #fff;
  }

  .page {
    width: ${PAGE.width}mm;
    height: ${PAGE.height}mm;
    padding: ${PAGE.padY}mm ${PAGE.padX}mm;
    margin: 0 auto;
    background: #fff;
    overflow: hidden;
  }
  /* A single block taller than one page: let the sheet grow rather than clip. */
  .page.tall { height: auto; min-height: ${PAGE.height}mm; overflow: visible; }

  @media screen {
    body { background: #f4f4f4; padding: 12px 0; overflow-x: auto; }
    .flow, .page { box-shadow: 0 1px 6px rgba(0,0,0,.25); }
    .page { margin-bottom: 12px; }
  }

  @media print {
    .flow, .page { box-shadow: none; margin: 0; }
    .page { break-after: page; page-break-after: always; }
    .page:last-child { break-after: auto; page-break-after: auto; }
  }

  h1 { font-size: 18pt; margin: 0 0 2pt; letter-spacing: .01em; }
  .role-line { font-size: 11pt; margin: 0 0 4pt; }
  .contact-line { font-size: 9.5pt; margin: 0; }

  h2 {
    font-size: 10.5pt;
    text-transform: uppercase;
    letter-spacing: .08em;
    margin: 15pt 0 6pt;
    padding-bottom: 2pt;
    border-bottom: 1pt solid #000;
    break-after: avoid;
    page-break-after: avoid;
  }

  .entry {
    margin-bottom: 9pt;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .entry:last-child { margin-bottom: 0; }

  .entry-head { font-weight: bold; }
  .entry-meta { font-size: 9.5pt; }

  ul { margin: 3pt 0 0; padding-left: 15pt; }
  li { margin-bottom: 2pt; break-inside: avoid; page-break-inside: avoid; }

  p { margin: 0 0 7pt; }
  p:last-child { margin-bottom: 0; }

  .kv { margin: 0 0 2pt; }
  .kv b { font-weight: bold; }

  /* Letters are prose — long runs must break freely, so no avoid rules here. */
  .letter p { margin: 0 0 9pt; text-align: left; }
  .letter .block { margin-bottom: 14pt; break-inside: avoid; }
`;

/**
 * Splits the flow into fixed A4 page boxes so each page carries its own
 * margin. Runs inside the generated document, because the same string is used
 * for the preview, for printing and for the downloaded file.
 *
 * Measurement uses a probe element sized in millimetres rather than a
 * hard-coded pixel constant — the mm-to-pixel ratio is the browser's to decide.
 */
const PAGINATE_SCRIPT = `
(function () {
  var flow = document.querySelector('.flow');
  if (!flow) return;

  var probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;height:${PAGE.height - PAGE.padY * 2}mm';
  document.body.appendChild(probe);
  var usable = probe.offsetHeight;
  probe.parentNode.removeChild(probe);
  if (!usable) return;

  // Anything the flow carries beyond "flow" is a document-kind class the page
  // boxes need too.
  var extra = flow.className.split(/\\s+/).filter(function (c) { return c && c !== 'flow'; }).join(' ');

  function outerHeight(node) {
    var cs = getComputedStyle(node);
    return node.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
  }

  var blocks = Array.prototype.slice.call(flow.children);
  var heights = blocks.map(outerHeight);

  var wrap = document.createElement('div');
  var page = null;
  var used = 0;

  function newPage() {
    page = document.createElement('div');
    page.className = 'page' + (extra ? ' ' + extra : '');
    wrap.appendChild(page);
    used = 0;
  }
  newPage();

  for (var i = 0; i < blocks.length; i++) {
    var h = heights[i];

    // A heading is worthless at the foot of a page — take it to the next one
    // together with whatever follows it.
    var isHeading = blocks[i].tagName === 'H2';
    var needed = isHeading ? h + Math.min(heights[i + 1] || 0, usable / 4) : h;

    if (used > 0 && used + needed > usable) newPage();

    page.appendChild(blocks[i]);
    used += h;

    // Taller than a whole page on its own: let this sheet grow and start fresh
    // afterwards rather than clipping the content away.
    if (h > usable) {
      page.className += ' tall';
      if (i < blocks.length - 1) newPage();
    }
  }

  flow.parentNode.replaceChild(wrap, flow);
})();
`.trim();

function page(title: string, body: string, mode: RenderMode, className = ''): string {
  // Paginated: no page margin, so the browser cannot draw its own header and
  // footer. Flow: normal margins, for Word and for printing without scripting.
  const pageRule =
    mode === 'paginated'
      ? `@page { size: A4; margin: 0; }`
      : `@page { size: A4; margin: ${PAGE.padY}mm ${PAGE.padX}mm; }`;

  const flowClass = ['flow', className].filter(Boolean).join(' ');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=820">
<title>${esc(title)}</title>
<style>${pageRule}
${PRINT_CSS}${mode === 'flow' ? `\n  @media print { .flow { width: auto; padding: 0; } }` : ''}</style>
</head>
<body><div class="${flowClass}">${body}</div>${mode === 'paginated' ? `\n<script>${PAGINATE_SCRIPT}</script>` : ''}</body>
</html>`;
}

function cvHtml(doc: CvDocument, mode: RenderMode): string {
  const contactBits = [doc.header.location, doc.header.phone, doc.header.email, doc.header.linkedin]
    .map(clean)
    .filter(Boolean);

  const section = (heading: string, inner: string): string =>
    inner ? `<h2>${esc(heading)}</h2>${inner}` : '';

  const parts = [
    `<h1>${esc(doc.header.name)}</h1>`,
    doc.header.title ? `<p class="role-line">${esc(doc.header.title)}</p>` : '',
    contactBits.length ? `<p class="contact-line">${contactBits.map(esc).join(' &nbsp;|&nbsp; ')}</p>` : '',

    section('Professional Summary', doc.summary ? `<p>${esc(doc.summary)}</p>` : ''),

    section(
      'Key Skills',
      doc.skills
        .map((g) => `<p class="kv"><b>${esc(g.label)}:</b> ${esc(g.items.join(', '))}</p>`)
        .join(''),
    ),

    section(
      'Work Experience',
      doc.experience
        .map((job) => {
          const dates = [job.start, job.end].filter(Boolean).join(' to ');
          const meta = [job.company, job.location].filter(Boolean).join(', ');
          return `<div class="entry">
<p class="entry-head">${esc(job.role)}${dates ? ` &nbsp;|&nbsp; ${esc(dates)}` : ''}</p>
${meta ? `<p class="entry-meta">${esc(meta)}</p>` : ''}
${job.bullets.length ? `<ul>${job.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
</div>`;
        })
        .join(''),
    ),

    /* After experience, before education: a reviewer who has read the roles is
       looking for evidence next, and the degree is what they check last. */
    section(
      'Projects',
      (doc.projects ?? [])
        .map((project) => {
          const head = [project.role, project.period].filter(Boolean).join(' | ');
          /* A pipe, not a hyphen: a spaced hyphen between two clauses reads as
             a dash, the one thing a generated document must never carry. Both
             renderers used a hyphen here, which agreed with each other and still
             broke the house rule; both now use the pipe the role/period line
             above already uses. */
          const meta = [project.stack.join(', '), project.url].filter(Boolean).join(' | ');
          return `<div class="entry">
<p class="entry-head">${esc(project.name)}${head ? ` &nbsp;|&nbsp; ${esc(head)}` : ''}</p>
${meta ? `<p class="entry-meta">${esc(meta)}</p>` : ''}
${project.bullets.length ? `<ul>${project.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
</div>`;
        })
        .join(''),
    ),

    section(
      'Education',
      doc.education
        .map(
          (e) => `<div class="entry">
<p class="entry-head">${esc(e.qualification)}${e.period ? ` &nbsp;|&nbsp; ${esc(e.period)}` : ''}</p>
<p class="entry-meta">${esc([e.institution, e.location].filter(Boolean).join(', '))}</p>
${e.note ? `<p class="entry-meta">${esc(e.note)}</p>` : ''}
</div>`,
        )
        .join(''),
    ),

    section(
      'Licences, Certifications and Training',
      doc.certifications.length
        ? `<ul>${doc.certifications
            .map((c) => `<li>${esc([c.title, c.issuer, c.date].filter(Boolean).join(', '))}</li>`)
            .join('')}</ul>`
        : '',
    ),

    section('Languages', doc.languages.length ? `<p>${esc(doc.languages.join('; '))}</p>` : ''),

    section(
      'Additional Information',
      doc.additional.map((a) => `<p class="kv"><b>${esc(a.label)}:</b> ${esc(a.value)}</p>`).join(''),
    ),
  ];

  return page(doc.filename, parts.filter(Boolean).join('\n'), mode);
}

function letterHtml(doc: LetterDocument, mode: RenderMode): string {
  const senderBlock = [doc.sender.name, ...doc.sender.addressLines, doc.sender.phone, doc.sender.email, doc.sender.linkedin]
    .map(clean)
    .filter(Boolean);

  const recipientBlock = [doc.recipient.name, doc.recipient.company, ...doc.recipient.addressLines]
    .map(clean)
    .filter(Boolean);

  // Deliberately flat: the paginator measures the flow's direct children, so a
  // single wrapper here would make the whole letter one indivisible block.
  const body = `<div class="block">${senderBlock.map((l) => `<p class="kv">${esc(l)}</p>`).join('')}</div>
${recipientBlock.length ? `<div class="block">${recipientBlock.map((l) => `<p class="kv">${esc(l)}</p>`).join('')}</div>` : ''}
${doc.date ? `<div class="block"><p class="kv">${esc(doc.date)}</p></div>` : ''}
${doc.subject ? `<p><b>${esc(doc.subject)}</b></p>` : ''}
${doc.greeting ? `<p>${esc(doc.greeting)}</p>` : ''}
${doc.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}
<div class="block" style="margin-top:14pt">
${doc.closing ? `<p class="kv">${esc(doc.closing)}</p>` : ''}
<p class="kv" style="margin-top:16pt">${esc(doc.signature)}</p>
</div>`;

  return page(doc.filename, body, mode, 'letter');
}

/**
 * `paginated` is what you print: explicit A4 page boxes and no page margin, so
 * the browser cannot print its own header and footer over the document.
 *
 * `flow` is one continuous document with conventional page margins. Use it
 * where the pagination script will not run — the .doc download opened in Word,
 * or any consumer that reads the HTML rather than renders it.
 */
export type RenderMode = 'paginated' | 'flow';

export function renderHtml(doc: ApplicationDocument, mode: RenderMode = 'paginated'): string {
  return doc.kind === 'cv' ? cvHtml(doc, mode) : letterHtml(doc, mode);
}
