---
name: add-visual
description: Show numbers or relationships from the record as a chart, figure tiles, a matrix, a diagram or a custom visual that fits the user's field. Use when the user types /add-visual or asks for a chart, graph, diagram or visualisation.
---

# Add a visual

Start from what the figures are for, not from a chart type.

| The point is | Use | Needs |
|---|---|---|
| A few headline numbers | `tiles` | a text field and a number field |
| How much, across kinds | `bars` | a text field and a number field |
| A few periods where every figure matters | `bars` | the period as the text field |
| A trend over many points | `line` | a date field and a number field |
| Two ways of sorting at once | `matrix` | `fields.title` (rows), `fields.group` (columns), a number |
| How parts connect | the `diagram` block | `systems[0].diagram` nodes and edges |
| Things to look at | `gallery` | an `image` field |

If one number says it, use `tiles`, not a chart. One measure per chart: two
measures with different scales are two charts. A few headline figures on the
home page already have a place: the `stats` section reads `stats`
(`pnpm portfolio schema stats`), so no new collection is needed.

**Only real figures.** Ask where each number comes from. Do not estimate, fill
gaps or round up. If they have no figures, say a visual is not worth it.

Add the data and the section as in `/add-section`, then look at the page in both
light and dark (the half-moon button in the header switches).

## When no block fits

Write `instance/blocks/<Name>.astro` and add
`{ "block": "custom", "component": "<Name>", "title": "…" }`. It receives
`content` and `section`.

- Render at build time: HTML or inline SVG. The security policy blocks scripts
  you write inline, and anything loaded from another site.
- Colours from the tokens (`var(--color-amber)` is the accent, `--color-ink`
  for text), so it follows the look and dark mode. Values stay in ink.
- Say the figures in text too (a label, a table or an `aria-label`).
- Restart the dev server after adding a new file, or it is not found.
