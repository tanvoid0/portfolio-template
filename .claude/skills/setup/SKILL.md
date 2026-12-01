---
name: setup
description: First run of a new portfolio, written for someone who does not code. Installs what is missing, asks a few plain questions, fills the site from their CV or their answers, shapes it to their job and shows it running. Use when the user types /setup, asks to set up or start their portfolio or website, or when `pnpm portfolio check` says it is still the demo person.
---

# Set up a new portfolio

The goal: their own site on their screen, shaped for their job, today. Putting it
online and everything else comes after.

## How to talk

Assume they have never used a terminal.

- **You run the commands.** Ask them to do only what you cannot: sign in, type a
  password, press a button in another program, approve something.
- Plain words. Not "repository", "environment variable", "dependency", "build" or
  "schema": say "your copy", "a setting", "what the site needs to run",
  "prepare the site", and nothing at all about the shape of data.
- Say what you are about to do in one line before something slow.
- One small group of questions at a time. "Skip" and "I don't know" are always
  fine, and you carry on.
- Never show them an error and stop. Fix it, or say in plain words what you need.

## 1. Get the computer ready

Check `node --version` (22.23.4 or newer), `git --version` and `pnpm --version`.
If something is missing or old, say what it is for in a sentence, ask once to
install it, then install it:

| Missing | Windows | macOS |
|---|---|---|
| Node | `winget install OpenJS.NodeJS.LTS` | `brew install node`, or the installer from nodejs.org |
| Git | `winget install Git.Git` | `xcode-select --install` |
| pnpm | `corepack enable`, or `npm install -g pnpm` | the same |

A newly installed program may not be found until the Claude app is closed and
opened again. If so, ask them to do that and type `/setup` once more.

Then `pnpm install` at the top of the folder, and `pnpm portfolio check`. If it
does **not** say this is the demo person, the site is already set up: say so,
offer to add or change something, and stop. Never run `init` with `--force`
unless they ask for their record to be erased.

A downloaded ZIP has no history yet. If `git rev-parse --git-dir` fails, run
`git init` now and make the first save once you have their name and email (step
2): `git config user.name "…"`, `git config user.email "…"` for this folder
only, then `git add -A` and `git commit -m "Start"`. Changes can then be undone.
Before every save, `git status`: no CV, certificate or export may be listed. If
one is in this folder, move it to `instance/private/` first.

## 2. Ask

First, in one plain message:

1. Your name, as the site should show it.
2. What you do, or want to do. ("Staff nurse", "I fix lifts", "recent business
   graduate.")
3. An email address visitors can use. It will be public.
4. Town and country, if you want them shown.
5. About how many years you have done this work.

Then ask with AskUserQuestion (at most four questions a time):

- **What have you got?** (several may apply) A CV file, a LinkedIn download,
  a GitHub account, or nothing written yet.
- **Where are you looking for work?** United Kingdom (`--locale en-GB
  --currency GBP --region uk`), United States (`--locale en-US --currency USD`),
  or somewhere else (ask the country and work out the locale and currency).
- **Do you want help applying for jobs too**, or just the website?

## 3. Pick the shape

`pnpm portfolio packs` lists ready-made shapes for kinds of work. Pick the one
that fits what they do and tell them in a sentence what their site will show, for
example "your registration and training will be easy to find". Software work uses
no pack (`--look technical`). If none fits, start without a pack and follow
`design-for-me` after step 4.

If they want to see before choosing: `pnpm portfolio demo <pack>`, start the site,
show them the made-up person.

```bash
pnpm portfolio init --name "…" --email "…" --headline "…" --city "…" --country "…" --years 4 --locale en-GB --currency GBP --region uk --pack health
```

Leave out any flag they skipped. `init` removes a preview's entries.

## 4. Fill it in

Read whatever they gave, then write with `pnpm portfolio`. Look at a section's
shape before writing it (`pnpm portfolio schema employment`). Write each entry to
a file in a temporary folder outside this one and pass `--file` with its full
path. A new job or project needs only what is known: text and lists you leave
out are saved empty.

```bash
pnpm portfolio add employment --file <temp>/job.json
pnpm portfolio add collections.training.items --file <temp>/course.json
```

- **CV or LinkedIn**: ask them to drag the file into the chat or tell you where
  it is. For a LinkedIn download, ask them to unzip it, then read
  `Positions.csv`, `Education.csv`, `Skills.csv`, `Projects.csv`,
  `Languages.csv`. Read files where they are. If one must be in this folder, put
  it in `instance/private/`, which is never saved to their copy.
- **GitHub**: `gh repo list <name> --source --visibility public --json name,description,url,pushedAt`.
  Show the list and let them pick.
- **Nothing written**: interview them, newest first: the job or course they are
  in now, then the one before, then what they are good at. Ask as you would in
  conversation ("what do you actually do in a normal week?"), and stop when they
  say that is enough.
- **The pack's questions** (`pnpm portfolio packs`) are part of what you ask.
- **Where things go**: skills are `stackGroups`; spoken languages are
  `profile.languagesSpoken` (a name is enough, ask how well they speak it);
  things they are proud of are `achievements`, shown with education.

Rules, which matter more than a full page:

- Only what the source or the person says. No invented figures, dates, skills,
  levels or achievements. Leave it empty and say so.
- Dates are `yyyy-mm`. Ask for the month; if they only know the year, save the
  year alone (`"2021"`). Never add a month yourself.
- A required choice is a question, not a guess. For a project's `status`, say
  what it does: only `live` (finished and worth showing) appears on the site.
- A skill group needs a `label` in their words and `kind` `other` unless it is
  clearly something else. Skill levels and years are theirs to state.
- `summary` and `shortSummary` are drafted from those facts, shown to them, and
  saved only when they agree. Say where each appears: the short one (one or two
  sentences) on the home page, the longer one (40 to 130 words) on the CV.
- Where a pack has its own list for something (registrations, tickets), use it
  and do not repeat the entry in `certifications`.
- Work done for a client is shown only if they say it may be. Never a patient's,
  pupil's or customer's name or anything that identifies one.
- Never put a phone number, home address, date of birth, salary or visa detail in
  `instance/`, even if the CV has them. Say those go in the private area later.

## 5. Show it

```bash
pnpm gen:images
pnpm portfolio check
```

Fix every `problem:` line. Then start the site (`preview_start` with
`portfolio-dev`, or `pnpm dev` in the background) and open
<http://localhost:4333>. Look at the home page and `/experience` yourself before
saying it works. If it "failed to start within 30s", run it again: the first
start is slow. In an agent session `pnpm dev` may return and leave the site
running: `pnpm -C site exec astro dev stop` stops it.

## 6. Make it theirs

Follow `design-for-me` from "Show and adjust": ask what they would change about
what they see. Colour, order and what is shown are quick to change.

## 7. Hand over

Save their work: `git status` (no documents listed), `git add -A`,
`git commit -m "My portfolio"`.

Say what is filled in and what is still empty (the `empty` line from `check`, in
plain words). Then offer **putting it online** (`/deploy`) first, and the others
in a line each:

- `/add-work` to add something they did.
- `/design-for-me` or `/restyle` to change what it shows and how it looks.
- `/job-hunt` to check a job advert against their record and draft a CV or letter.
- `/dashboard` for a private area: phone number and documents, shared only
  through links they send.
