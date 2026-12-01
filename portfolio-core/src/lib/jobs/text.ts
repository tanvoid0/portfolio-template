/** Coercions for untrusted input, and advert HTML to text. Only `toPlainText` is public, see `../jobs`. */

/**
 * `19/08/2026` to `2026-08-19`.
 *
 * An imported advert can carry a date in almost any format, or none — the
 * value is opaque to whatever wrote it, be it a capture, a script or a person
 * typing it in — so British order is tried first and anything else
 * unrecognised comes back as an empty string rather than as an `Invalid Date`
 * that renders as "NaN" three layers up.
 */
function isoDate(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  const uk = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (uk) return `${uk[3]}-${uk[2]}-${uk[1]}`;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10);
}

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

const line = (value: unknown, max = 240): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/**
 * Advert HTML to plain text.
 *
 * No parser dependency: this is a job advert, not a document format, and the
 * only structure worth keeping is where the line breaks and the bullets were.
 * Losing those is what turns a requirements list into one unreadable paragraph,
 * which the keyword extractor then reads as a single clause.
 */
export function toPlainText(html: string): string {
  /* Already text: an agent that read the advert itself, or the dashboard's own
     editor, where the advert is written as markdown. The squeeze below exists
     to undo HTML's own whitespace, and running it over markdown eats the
     indentation inside a fenced block. Anything carrying a tag still goes the
     long way round. */
  if (!/<[a-z!/]/i.test(html)) return html.replace(/\r/g, '').trim();

  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|li|h[1-6]|tr|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0*39;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCharCode(Number(code)))
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export { isoDate, num, str, line };
