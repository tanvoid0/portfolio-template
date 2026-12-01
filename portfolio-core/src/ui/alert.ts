import { variants } from './variants';

/** A boxed message. `sm` is a line of text, `md` is room for a titled block of its own. */
export const alert = variants({
  base: 'border',
  variants: {
    tone: {
      error: 'border-caution/40 bg-caution/10 text-caution',
      notice: 'border-amber/40 bg-amber/10 text-amber',
    },
    size: { sm: 'px-3 py-2 text-sm', md: 'p-4' },
  },
  defaultVariants: { tone: 'error', size: 'sm' },
});
