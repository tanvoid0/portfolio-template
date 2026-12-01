---
name: add-section
description: Add, move or remove a section of the portfolio, including a new kind of list such as publications, licences, exhibitions or hours. Use when the user types /add-section or wants the site to show something it does not show yet, or in a different order.
---

# Change what the pages show

`instance/layout.json` lists each page's sections in order. Read both before
changing anything: `pnpm portfolio get layout.home` and
`pnpm portfolio get layout.experience`.

## Move or remove

`pnpm portfolio remove layout.home.3` takes a section out.
`pnpm portfolio add layout.home.1 --file <file>` puts one in at position 1.
Removing a section keeps its data.

## Add something new

1. Ask what they want to show, and for the entries themselves. Real ones only.
2. A fixed part of the record (jobs, projects, skills, education, references)
   already has a block of the same purpose: `pnpm portfolio schema layout`.
3. Anything else is a collection. Write it to a file outside the repository:

   ```json
   {
     "label": "Exhibitions",
     "fields": [
       { "key": "title", "label": "Title", "type": "text" },
       { "key": "venue", "label": "Venue", "type": "text" },
       { "key": "year", "label": "Year", "type": "date" }
     ],
     "items": []
   }
   ```

   `pnpm portfolio set collections.exhibitions --file <file>` (this also works
   for the first list). Its entries also appear on the CV.
   Entries: `pnpm portfolio add collections.exhibitions.items --file <file>`.
   Field types: `text`, `number`, `date` (`yyyy` or `yyyy-mm`), `url`, `image`
   (a path under `instance/public/`), `list`.
4. Draw it. A section names the block and the collection:
   `{ "block": "timeline", "source": "exhibitions" }`. Blocks: `cards`,
   `table`, `timeline`, `tiles`, `gallery`, and the charts (see `/add-visual`).
   Add `fields` when the guess is wrong, for example
   `{ "title": "title", "date": "year" }`.
5. `pnpm portfolio check`, then open the page and look.

A section with no entries does not appear.
