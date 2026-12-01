import { variants } from './variants';

/**
 * The status pill. `annunciator` and its three tones are each profile's own
 * CSS; `danger` has no profile class, so it is utilities. Replaces the inline
 * `style="color: var(--color-caution); border-color: ..."` the shell wrote by
 * hand.
 */
export const badge = variants({
  base: 'annunciator',
  variants: {
    tone: {
      neutral: '',
      ok: 'annunciator-ok',
      active: 'annunciator-active',
      idle: 'annunciator-idle',
      danger: 'text-caution border-caution/45',
    },
  },
  defaultVariants: { tone: 'neutral' },
});
