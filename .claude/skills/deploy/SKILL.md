---
name: deploy
description: Put the portfolio online on Vercel, doing everything that can be done for the owner. Use when the user types /deploy, asks to publish, host, go live, share their site, or update the site that is already online.
---

# Put it online

You do the work. They do three things: make a Vercel account and sign in, say yes
to publishing, and (only for the private area) type their own password. Talk in
plain words, as in `/setup`.

Already online (`.vercel/project.json` exists)? Do step 1, then
`vercel deploy --prod --yes`, then step 5.

## 1. Check quietly

`pnpm portfolio check` (no `problem:` lines, no demo warning), then
`pnpm check && pnpm build && pnpm test && pnpm guard`. Fix what fails. Only
mention it if you cannot.

## 2. The one yes

Open the local site. In a few lines say what anyone will be able to see: their
name, the sections, the email address, any pictures, and a CV made from the same
facts. The privacy page is written from what is switched on, so read it on the
live site (the local one lists counting that a site without a database does not
do); say it is not legal advice. Then ask
once: "Shall I publish this?" Nothing goes online before a yes. Ask in the same
message what the address should be, suggesting `firstname-lastname`.

## 3. Their Vercel account

- `vercel --version`. If missing or old, say it is the tool that publishes, and
  after a yes `npm install -g vercel@latest`.
- `vercel whoami`. If signed out: they create a free account at
  <https://vercel.com/signup> themselves, then run `vercel login` and ask them to
  approve in the browser window. If it needs typing in a terminal, ask them to open the
  terminal panel in the Claude app, which starts in this folder, and type
  `vercel login` there. Never handle their password or a code for them.
- The free plan has terms about commercial use. If the site sells their services,
  tell them to read those terms.

## 4. Publish

Run `vercel project ls` first. If a project already has the name you are about
to use, it may be a site they have now: `link` would join it and the deploy
would replace it. Ask, or choose another name.

```bash
vercel link --yes --project <name>
pnpm deploy:env
vercel deploy --prod --yes
```

Run these at the top of the folder. With more than one team, `link` asks for
`--scope`. `deploy:env` sends what the build needs, and later any settings in
`site/.env`, without showing their values. If the build fails, read the log
(`vercel inspect <url> --logs`), fix the cause and deploy again. A message that the Node version is not supported
means choosing 24.x in the project's settings.

The command ends by printing the address that stays the same between deploys
(`Aliased`, or `Production URL`). Use exactly what it prints. Never guess it from
the name: if the name was taken, that address belongs to someone else. The site
already uses it in its links and share cards. Only for a domain of their own,
run `pnpm portfolio set settings.siteUrl https://…` and deploy again.

The upload leaves out private files (`.vercelignore`); do not remove lines from it.
On a slow connection uploads can time out file by file: add `--archive=tgz` to
send them as one.

## 5. Check and hand over

Open the address yourself. Look at the home page, `/experience` and `/privacy`.
Give them the link, say what you confirmed and what you could not, and that
`/deploy` again publishes later changes.

Save their work in Git with a plain message, so a mistake can be undone.

## Only if they want it: a private copy on GitHub

A backup, and changes then publish on their own. They need a GitHub account and
the `gh` tool (after a yes: `winget install GitHub.cli` or `brew install gh`).
If `git remote get-url origin` is the template, rename it to `upstream`. Then,
with their yes: `gh repo create <name> --private --source . --push` (they sign in
with `gh auth login` if asked) and `vercel git connect`. After the next push,
confirm a new deployment appeared before saying it is automatic.

## Only if they want it: the private area

For a phone number and documents shared through links, editing in the browser and
view counts. It needs a database.

1. `vercel integration add mongodbatlas --no-env-pull`. They accept the terms and
   pick the plan themselves. Tell them to check the price shown is zero before
   agreeing. If it cannot be done this way, they create a free cluster at
   mongodb.com and put the connection line in `site/.env` as `DATABASE_URI`.
2. They run `pnpm setup:secrets` in their own terminal and choose a password. Do
   not run it for them, ask what it is, or read `site/.env`.
3. `pnpm deploy:env --dry-run` to see the names, then `pnpm deploy:env`. Values
   are sent without being shown.
4. `pnpm portfolio set settings.accessLinks true`, then deploy again.
5. Read `/privacy` again with them: it now lists the database. If they are in the
   UK or EU, ask who a visitor can complain to
   (`settings.privacy.authority`).
6. They sign in at `/dashboard` on the live address.

Email notices, a model for the browser assistant and the rest are in
`site/.env.example`; add them one at a time, then `pnpm deploy:env`.

## Page views

Off unless they ask. If they do, they switch Web Analytics on in the Vercel
project and you run `pnpm portfolio set settings.pageViews true`.
