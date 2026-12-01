/**
 * Application documents — CV and cover letter.
 *
 * Two things live here:
 *
 *  1. The document *model*. A plain, boring, single-column structure. It is
 *     deliberately not the site content shape: a CV needs different emphasis
 *     per job, so it is a separate, editable object.
 *
 *  2. The *renderers*. `renderHtml` produces a standalone A4 document that the
 *     browser prints to PDF, and `renderText` produces the plain-text form you
 *     paste into an application form.
 *
 * ATS rules the template obeys, and why:
 *   - one column, no tables, no text boxes, no headers/footers — multi-column
 *     and floated layouts are the single most common cause of a CV parsing
 *     into nonsense.
 *   - conventional section headings ("WORK EXPERIENCE", not "MY JOURNEY").
 *   - real <ul>/<li> bullets and a plain system font.
 *   - dates on the same line as the role they belong to.
 *   - no icons, no images, no colour — nothing that carries meaning visually
 *     but disappears in a text extraction.
 */

// Callers have always reached for these through this module; keep that true.
export { monthLabel, slug } from './format';

/* -------------------------------------------------------------------------- */
/* baseline builders — no AI involved                                          */
/* -------------------------------------------------------------------------- */

/**
 * The content-to-CV mapping is the profile's own — see `@profile/cv`. Re-exported
 * here so every caller keeps importing its documents from one module.
 */
export { buildBaselineCv, buildBaselineLetter } from '@profile/cv';

/* The rest lives one seam per file under ./documents: the document shapes, the
   application record and its pipeline, what the model is given, coercing what it
   hands back, the renderers, and the ATS checks. None of those files may import
   this one, or the barrel becomes a cycle. */
export * from './documents/types';
export * from './documents/application';
export * from './documents/source';
export * from './documents/coerce';
export * from './documents/render';
export * from './documents/ats';
