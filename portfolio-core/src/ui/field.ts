import { variants } from './variants';

/**
 * The parts of a labelled control, as class strings: the caption above it, the
 * label that wraps it, and an optional line of help under it.
 *
 * `Field.astro` and `Field.tsx` render these; a script that builds its DOM with
 * `el()` applies them directly. The control keeps its own `field` class (each
 * profile's input look), so the caption owns nothing but its own text.
 */
export const fieldClass = {
  root: 'block',
  label: 'placard text-[0.56rem]',
  hint: 'mt-1.5 block text-xs leading-snug text-ink-faint',
};

/**
 * The control itself: a text box, a select or a textarea, in the profile's own
 * `field` look. `row` is for one that sits in a line of controls instead of
 * under a caption, where the gap a stacked form leaves above it has to go.
 */
export const input = variants({
  base: 'field',
  variants: { row: { true: '!mt-0', false: '' } },
});
