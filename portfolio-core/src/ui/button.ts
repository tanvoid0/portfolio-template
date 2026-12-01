import { variants } from './variants';

/**
 * Class string for a button or a link that looks like one, shadcn's
 * `buttonVariants` for this design system.
 *
 * `btn` and `btn-primary` are each profile's own CSS (`.btn` in its global.css);
 * everything else is a Tailwind utility, so no profile needs a new rule. The
 * `!` is deliberate: `.btn` sets padding, font size and hover colours, and the
 * override has to win whichever layer a profile declares it in.
 */
export const button = variants({
  base: 'btn',
  variants: {
    variant: {
      primary: 'btn-primary',
      secondary: '',
      ghost: '!bg-transparent hover:!bg-hull-2 hover:!text-ink',
      danger: 'hover:!border-caution hover:!text-caution',
    },
    size: {
      sm: '!gap-2 !px-3 !py-1.5 !text-[0.7rem]',
      md: '',
      icon: '!px-2.5 !py-1.5 !text-[0.7rem]',
    },
    busy: { true: 'cursor-progress', false: '' },
  },
  defaultVariants: { variant: 'secondary', size: 'md', busy: false },
});
