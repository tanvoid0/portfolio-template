# ui

shadcn-style primitives, with no dependencies. Real shadcn/Radix does not fit here: the CSP blocks runtime
style injection, most dashboard routes are vanilla DOM scripts, and Preact has no react alias.

- `variants.ts`: `variants({ base, variants, defaultVariants })` and `cx()`. The API of shadcn's `cva`.
- `button.ts`, `badge.ts`, `alert.ts`, `empty.ts`, `field.ts`: class helpers. Use them from `el()` scripts.
- `Alert`, `Badge`, `Empty`, `Field`, `PageHeader` (`.astro`) and `Field`, `Badge` (`.tsx`): the same, as components.
- Import `.tsx` and `.astro` with the extension: `ui/Field` also matches `field.ts` on a case-insensitive disk.
- Class names the profile owns (`btn`, `annunciator`, `field`) stay; sizes and tones are utilities, so no profile
  needs a new rule. `!` beats `.btn`'s own padding and font size whichever layer a profile declares it in.
- Token aliases (`--primary`, `--border`, `--ring`...) are in `styles/chrome.css`, each a `var()` of the palette.
- Check: `pnpm test:ui`.
