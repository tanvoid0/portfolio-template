/**
 * A very small markdown reader for the dashboard assistant's answers.
 *
 * It parses to a tree of plain objects and stops there. The dashboard turns
 * that tree into DOM nodes itself, which is the whole security argument: no
 * step in the chain ever hands a string to `innerHTML`, so HTML written by the
 * model — or by whoever wrote the job advert the model just read — arrives as
 * text and stays text. A markdown library plus a sanitiser would be two
 * dependencies to reach the same place by a longer road.
 *
 * What it covers is what the assistant actually writes: headings, bullet and
 * numbered lists, `code`, **weight**, links, fenced blocks and pipe tables.
 * Everything it does not recognise falls through to a paragraph rather than
 * disappearing, because an answer rendered plainly is better than an answer
 * partly eaten.
 *
 * Partial input is normal, not an error case: the panel re-renders on every
 * chunk of a streaming answer, so half a fence and an unclosed `**` are what
 * this sees most of the time.
 *
 * `scripts/test-chat.mjs` exercises it.
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong'; v: Inline[] }
  | { t: 'em'; v: Inline[] }
  | { t: 'link'; v: Inline[]; href: string };

export type Block =
  | { t: 'p'; v: Inline[] }
  | { t: 'h'; level: number; v: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: Inline[][] }
  | { t: 'pre'; lang: string; v: string }
  | { t: 'quote'; v: Inline[] }
  | { t: 'hr' }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] };

/* -------------------------------------------------------------------------- */
/* inline                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Schemes a link may carry.
 *
 * A model can write `javascript:` as easily as `https:`, and so can a page it
 * was asked to read. Anything not on this list is rendered as the literal text
 * the model wrote, which is both safe and honest — the owner sees exactly what
 * came back rather than a link that quietly does not work.
 */
const SAFE_HREF = /^(?:https?:\/\/|mailto:|\/(?![\/\\])|#)/i;

/* Order matters: code first so backticks protect what is inside them, then the
   two-character emphasis markers before the one-character ones. */
const INLINE =
  /`([^`]+)`|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|\*([^*\n]+)\*|_([^_\n]+)_|\[([^\]\n]*)\]\(([^)\s]+)\)/;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let rest = src;

  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) {
      out.push({ t: 'text', v: rest });
      break;
    }
    if (m.index > 0) out.push({ t: 'text', v: rest.slice(0, m.index) });

    if (m[1] !== undefined) out.push({ t: 'code', v: m[1] });
    else if (m[2] !== undefined) out.push({ t: 'strong', v: parseInline(m[2]) });
    else if (m[3] !== undefined) out.push({ t: 'strong', v: parseInline(m[3]) });
    else if (m[4] !== undefined) out.push({ t: 'em', v: parseInline(m[4]) });
    else if (m[5] !== undefined) out.push({ t: 'em', v: parseInline(m[5]) });
    else {
      const href = (m[7] ?? '').trim();
      if (SAFE_HREF.test(href)) out.push({ t: 'link', v: parseInline(m[6] ?? ''), href });
      else out.push({ t: 'text', v: m[0] });
    }

    // Every alternative above needs at least two characters, so this always
    // advances — which is the only thing standing between a stray marker and
    // a loop that never ends.
    rest = rest.slice(m.index + m[0].length);
  }

  return out.filter((n) => n.t !== 'text' || n.v !== '');
}

/* -------------------------------------------------------------------------- */
/* blocks                                                                      */
/* -------------------------------------------------------------------------- */

const FENCE = /^```\s*([A-Za-z0-9+#._-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const NUMBER = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const RULE = /^\s{0,3}([-*_])\s*(?:\1\s*){2,}$/;

/** The `| --- | :--: |` line that turns the row above it into a table header. */
const DELIM = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

/** Whether a line ends the paragraph running into it. */
function startsBlock(line: string, next: string): boolean {
  return (
    FENCE.test(line) ||
    RULE.test(line) ||
    HEADING.test(line) ||
    BULLET.test(line) ||
    NUMBER.test(line) ||
    QUOTE.test(line) ||
    (line.includes('|') && DELIM.test(next))
  );
}

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r/g, '').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i]!)) body.push(lines[i++]!);
      i++; // the closing fence — or, mid-stream, the end of one that has not arrived
      blocks.push({ t: 'pre', lang: fence[1] ?? '', v: body.join('\n') });
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ t: 'hr' });
      i++;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ t: 'h', level: heading[1]!.length, v: parseInline(heading[2]!) });
      i++;
      continue;
    }

    if (line.includes('|') && DELIM.test(lines[i + 1] ?? '')) {
      const head = cells(line).map(parseInline);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) {
        rows.push(cells(lines[i++]!).map(parseInline));
      }
      blocks.push({ t: 'table', head, rows });
      continue;
    }

    const quote = QUOTE.exec(line);
    if (quote) {
      const body: string[] = [quote[1]!];
      i++;
      for (let m = QUOTE.exec(lines[i] ?? ''); i < lines.length && m; m = QUOTE.exec(lines[i] ?? '')) {
        body.push(m[1]!);
        i++;
      }
      blocks.push({ t: 'quote', v: parseInline(body.join('\n')) });
      continue;
    }

    const ordered = NUMBER.test(line);
    if (ordered || BULLET.test(line)) {
      const start = ordered ? Number(NUMBER.exec(line)![1]) : 1;
      const items: Inline[][] = [];

      while (i < lines.length) {
        const m = ordered ? NUMBER.exec(lines[i]!) : BULLET.exec(lines[i]!);
        if (!m) break;
        items.push(parseInline((ordered ? m[2] : m[1]) ?? ''));
        i++;
      }
      blocks.push({ t: 'list', ordered, start, items });
      continue;
    }

    /* A paragraph runs to the next blank line or block start. The current line
       cannot itself be a block start — every test above just failed on it — so
       this always consumes at least one line. */
    const body: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!, lines[i + 1] ?? '')) {
      body.push(lines[i++]!);
    }
    blocks.push({ t: 'p', v: parseInline(body.join('\n')) });
  }

  return blocks;
}
