/**
 * `variants()` is shadcn's `cva` (class-variance-authority) at the size this
 * codebase needs: a base, named variant groups, defaults, and a `class` to
 * append. It returns a plain class string, so the same helper serves an Astro
 * template, a vanilla `el()` script and a Preact island.
 *
 * No `tailwind-merge`. A class passed in `class` is appended, not reconciled, so
 * it must not fight a variant on the same property; use `!` for a real override.
 */

type ClassValue = string | false | null | undefined;

/** Joins the truthy parts with a space. */
export const cx = (...parts: ClassValue[]): string => parts.filter(Boolean).join(' ');

type Groups = Record<string, Record<string, string>>;

/** What a caller may pass: a key of each group, or a boolean for a `true`/`false` group. */
type Picked<G extends Groups> = {
  [K in keyof G]?: keyof G[K] extends 'true' | 'false' ? boolean : keyof G[K];
};

export function variants<G extends Groups>(config: {
  base?: string;
  variants: G;
  defaultVariants?: NoInfer<Picked<G>>;
}) {
  const { base, variants: groups, defaultVariants = {} } = config;
  const fallback: Record<string, unknown> = defaultVariants;

  return ({ class: extra, ...props }: Picked<G> & { class?: ClassValue } = {}): string => {
    const given: Record<string, unknown> = props;
    return cx(base, ...Object.keys(groups).map((key) => groups[key]?.[String(given[key] ?? fallback[key])]), extra);
  };
}
