/**
 * Laying text out again without writing it again.
 *
 * One mechanism, no subject of its own: a job advert, a summary, a project
 * description or anything else somebody pasted in as a wall of text. A model is
 * good at putting structure back and, left unwatched, equally good at tightening
 * a sentence while it is in there — which is a different text from the one that
 * was stored, arriving under the word "formatting".
 *
 * So the answer is checked rather than trusted. `verifyFormat` is the whole
 * guarantee, and it is arithmetic:
 *
 *  - **markdown** — every word of the input appears in the output, exactly as
 *    often, and no word appears that was not sent. Markers, blank lines and
 *    capitalisation are free, because none of them is a word.
 *  - **plain** — stricter still: everything but whitespace must be identical,
 *    character for character. Nothing but the line breaks can have moved.
 *
 * Which mode a caller wants follows from what renders the result. The dashboard
 * renders an imported advert as markdown, so an advert can carry headings and
 * bullets. Public copy renders as text, so `##` there would be printed to a
 * visitor as `##` — those fields get `plain`.
 *
 * `scripts/test-jobs.mjs` exercises it.
 */

/** `markdown` may add structure; `plain` may only move whitespace. */
export type FormatMode = 'markdown' | 'plain';

/**
 * An advert's words, counted.
 *
 * Punctuation and markup are deliberately not words. A heading marker, a
 * bullet, a table pipe and a run of blank lines are layout, and layout is the
 * one thing the formatter is allowed to change. Everything a person actually
 * reads is a token here, lowercased so that a heading gaining a capital is not
 * mistaken for a rewrite.
 *
 * "Node.js" splits into two tokens and "C++" into one. That loses nothing: both
 * sides are counted the same way, and what is under test is whether anything
 * went missing or appeared, not how a term was spelled.
 */
export function wordBag(text: string): Map<string, number> {
  const bag = new Map<string, number>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    bag.set(word, (bag.get(word) ?? 0) + 1);
  }
  return bag;
}

/**
 * What a reformat changed, in words rather than in characters.
 *
 * This is the guarantee, and it is arithmetic rather than a promise made to a
 * model in a prompt: a formatted advert must contain every word the original
 * did, exactly as often, and not one word more. A dropped requirement, an
 * invented benefit, a paraphrase, a helpful summary, an answer cut off by the
 * output cap — each of them shows up here as a missing or an added word, and
 * the route refuses the result rather than showing it.
 *
 * Both lists are capped: what the caller needs is enough to say what went
 * wrong, not the whole diff.
 */
export function reworded(before: string, after: string): { missing: string[]; added: string[] } {
  const a = wordBag(before);
  const b = wordBag(after);
  const missing: string[] = [];
  const added: string[] = [];

  for (const [word, count] of a) {
    const seen = b.get(word) ?? 0;
    if (seen < count) missing.push(count - seen > 1 ? `${word} (×${count - seen})` : word);
  }
  for (const [word, count] of b) {
    const had = a.get(word) ?? 0;
    if (count > had) added.push(count - had > 1 ? `${word} (×${count - had})` : word);
  }
  return { missing: missing.slice(0, 8), added: added.slice(0, 8) };
}

/**
 * The prompt that lays a text out again without writing it again.
 *
 * `what` is what the text is — "job advert", "profile summary" — and it is in
 * the prompt for one reason: a model told what it is holding puts the headings
 * where that kind of document has headings. It is never licence to write like
 * one.
 *
 * The rules are worth more than the request. A model asked to "tidy" a job
 * advert will, unprompted, drop a repeated sentence, merge two requirements it
 * finds similar, or improve the wording of a benefit — every one of which is a
 * different text, and none of which was asked for. `verifyFormat` is what
 * actually enforces this; the rules are here so that the honest attempt comes
 * back on the first call rather than the third.
 */
export function formatPrompt(text: string, mode: FormatMode, what = 'text'): string {
  const structure =
    mode === 'markdown'
      ? `3. Structure only, in markdown. You may:
   - make a line that is plainly a section label into a "## " heading
   - make a line that is plainly a list item into a "- " item
   - put paragraph breaks back between paragraphs
   - mark with ** ** a label the ${what} itself already emphasises
   Keep list markers as "- ". Do not number an unnumbered list.`
      : `3. Whitespace only. You may put back paragraph breaks and line breaks and
   nothing else. Add no markdown, no "#", no "-", no "*", no bullet characters:
   this text is shown to a reader exactly as you return it, markers and all.
   Every character that is not a space, a tab or a newline must survive
   untouched and in the same order.`;

  return `You lay out a ${what} again. You do not write it again.

ABSOLUTE RULES
1. Every word of the input must appear in the output, exactly as often. Change
   no wording. Do not summarise, paraphrase, translate, correct, shorten,
   expand, deduplicate or improve anything. A repeated sentence stays repeated.
2. Add no word of your own. No commentary, no headings you invented, no
   introduction, no closing line, no "Note:", no links.
${structure}
4. Symbols stay as they are: "&" does not become "and", "5+" does not become
   "five or more".
5. Return ONLY this JSON object, no markdown fence around it:
   { "text": "the ${what}, laid out" }

INPUT
"""
${text}
"""

Return only the JSON object described in rule 5.`;
}

/** Everything that is not whitespace, in order. What `plain` mode may not change. */
const spineOf = (text: string): string => text.replace(/\s+/g, '');

/**
 * Whether a formatted text is the same text.
 *
 * Returns the reason it is not, ready to be shown to whoever pressed the
 * button: what was dropped, what was invented. A caller that gets a reason back
 * must throw the answer away — this is the check, not a warning.
 */
export function verifyFormat(before: string, after: string, mode: FormatMode): string | null {
  if (mode === 'plain') {
    return spineOf(before) === spineOf(after)
      ? null
      : 'the text itself changed, not only its line breaks';
  }

  const { missing, added } = reworded(before, after);
  if (!missing.length && !added.length) return null;

  return [missing.length ? `dropped ${missing.join(', ')}` : '', added.length ? `added ${added.join(', ')}` : '']
    .filter(Boolean)
    .join(' and ');
}
