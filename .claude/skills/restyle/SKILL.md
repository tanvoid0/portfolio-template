---
name: restyle
description: Change the look of the portfolio: colours, type, accent and favicon mark. Use when the user types /restyle or asks for a different design, theme or colour.
---

# Change the look

Three looks: `editorial` (stone paper, blue, serif), `clean` (white, teal,
sans-serif), `technical` (slate, green, monospace headings, prompt mark).

```bash
pnpm portfolio set settings.look clean
```

An accent of their own, for both themes:

```bash
pnpm portfolio design --file <file>
```

```json
{ "colors": { "light": { "amber": "#7c3aed", "amberDim": "#5b21b6" }, "dark": { "amber": "#c4b5fd", "amberDim": "#ddd6fe" } } }
```

`amber` is the accent whatever its colour. Other tokens are in
`site/src/profile/looks.mjs`. Text and accent must contrast at least 4.5 to 1
with the background in both themes. `design` refuses a colour that does not: say
so in plain words and offer a darker or paler shade of it. To change what the
pages show, not only the colours, use `/design-for-me`.

`pnpm portfolio set settings.mark initials` (or `prompt`) changes the favicon.

Then **restart the dev server** (the look is read at start), run
`pnpm gen:images`, and look at the home page in light and dark.

Larger design changes are code in `site/src/profile/`. Say that it is code, and
that updating from the template may then need merging.
