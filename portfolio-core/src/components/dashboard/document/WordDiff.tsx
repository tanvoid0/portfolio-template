/**
 * A word-level diff of one field, coloured.
 *
 * `review.ts` diffs the document field by field, which answers "what did the
 * model touch". This answers the finer question the review panel actually gets
 * asked at a glance: of the words in this bullet, which ones did the second
 * draft change. Removed words from the record are struck through, added words
 * are underlined, and the untouched text between them carries neither, so a
 * one-word swap reads as a one-word swap rather than two paragraphs to compare
 * by eye.
 *
 * `diffWords` is from `diff`, already in the tree as a transitive dependency
 * and now promoted to a direct one. No second diff library.
 */

import { diffWords } from 'diff';

export function WordDiff({ before, after }: { before: string; after: string }) {
  const parts = diffWords(before, after);

  return (
    <p class="mt-1.5 whitespace-pre-wrap break-words rounded border border-line bg-void/60 p-2 font-mono text-[0.68rem] leading-relaxed text-ink-dim">
      {parts.map((part, index) =>
        part.added ? (
          <ins key={index} class="bg-signal/15 text-signal no-underline underline-offset-2 decoration-signal/60 [text-decoration-line:underline]">
            {part.value}
          </ins>
        ) : part.removed ? (
          <del key={index} class="bg-caution/10 text-ink-faint line-through decoration-caution/60">
            {part.value}
          </del>
        ) : (
          <span key={index}>{part.value}</span>
        ),
      )}
    </p>
  );
}
