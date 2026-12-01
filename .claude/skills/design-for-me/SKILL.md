---
name: design-for-me
description: Shape the portfolio to the owner's job or role - which sections it shows, in what order, which lists it keeps, the look and the accent colour - for any kind of work. Use when the user types /design-for-me, says the site does not suit their job, wants it laid out or designed for their role, or has changed career. Also used by /setup.
---

# Design it for their work

Their entries are never lost by a design change: it only decides what is shown,
in what order, and how it looks. Talk in plain words, and decide for them where
they have no opinion.

## 1. Work out what matters

From what they do (ask only if you do not know), answer three things yourself:

- What does someone hiring them check **first**? That goes near the top.
- What **proof** do they have? A registration or ticket, pictures of work,
  figures, publications, references.
- What must stay **private**? Patients, pupils, clients, certificate numbers.

## 2. Start from a ready-made shape if one is close

`pnpm portfolio packs`, then `pnpm portfolio design <name>`. Adjust it afterwards.
Chefs, carers, drivers, volunteers and students are usually close to one of these
with its lists renamed.

## 3. Or write one

Write a file outside this folder, then `pnpm portfolio design --file <full path>`.
Any part may be left out:

```json
{
  "look": "clean",
  "colors": { "light": { "amber": "#7c2d92", "amberDim": "#581c6b" }, "dark": { "amber": "#d8b4fe", "amberDim": "#e9d5ff" } },
  "collections": {
    "events": {
      "label": "Events I have run",
      "fields": [
        { "key": "title", "label": "Event", "type": "text" },
        { "key": "detail", "label": "What I did", "type": "text" },
        { "key": "year", "label": "Year", "type": "date" }
      ],
      "items": []
    }
  },
  "layout": {
    "home": [{ "block": "hero" }, { "block": "intro" }, { "block": "cards", "source": "events" }, { "block": "work" }, { "block": "skills" }, { "block": "contact" }],
    "experience": [{ "block": "education" }, { "block": "references" }]
  }
}
```

- **Blocks for the fixed record**: `hero`, `intro`, `stats`, `work`, `skills`,
  `education`, `practices`, `references`, `projects`, `diagram`, `contact`. Any of
  them may go on either page. `projects` and `diagram` suit software; for other
  work use a list of their own.
- **Blocks for a list of their own**: `cards`, `table`, `timeline`, `tiles`,
  `gallery`, `bars`, `line`, `matrix` (see `/add-visual` for charts).
- Field types: `text`, `number`, `date`, `url`, `image`, `list`.
- Pictures go in `instance/public/work/`; the field holds `/work/<file name>`.
  Only their own work or work they may show. Remind them a photo can show a face,
  an address or a screen they did not mean to publish.
- A section with nothing in it does not appear, so offering one costs nothing.
- The second page is called Experience in the menu: put `work` on it, even when
  the home page shows work too.
- Entries of their own lists also appear on the CV.
- **Looks**: `editorial` (stone paper, blue, serif; writing, teaching, arts, research),
  `clean` (white, teal, sans; health, business, services, trades), `technical`
  (slate, monospace headings; software and engineering).
- One accent colour of their own is `amber` and `amberDim` in `colors`, for light
  and dark. The tool refuses a colour that cannot be read; pick a darker one for
  light and a paler one for dark, and try again.
- Something no block can draw goes in `instance/blocks/` (see `/add-visual`).

## 4. Collect what it needs

For each new list, ask for the real entries and add them
(`pnpm portfolio add collections.<name>.items --file <file>`). No examples or
placeholders in their record.

## 5. Show and adjust

`pnpm gen:images`, then restart the site (a new look is only read at start) and
open it. Describe what they are looking at, section by section, in everyday
words. Then ask what they would change, offering the likely choices with
AskUserQuestion: the colour, the order, something to add or remove, or keep it.
Repeat until they say it is right. Check light and dark yourself, then save
(`git status` shows no documents, `git add -A`, `git commit -m "New design"`).
