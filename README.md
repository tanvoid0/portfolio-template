# Portfolio template

Your own portfolio website, set up by talking to Claude. You do not need to know
how to code. Claude asks you a few questions, reads your CV if you have one,
arranges the pages to suit your kind of work, and can put the site online for you.

It also keeps a private area for things like your phone number, shared only
through links you send, and can help you check a job advert and draft a CV.

## Start here

**You need**

- The [Claude desktop app](https://claude.ai/download) with Claude Code, which
  needs a paid Claude plan.
- About half an hour, and your CV or LinkedIn profile if you have one.
- Later, only to go online: a free [Vercel](https://vercel.com/signup) account.

**Steps**

1. Get this project onto your computer. On this page press the green **Code**
   button, then **Download ZIP**, and unzip it somewhere you will find it again.
2. Open the Claude app, go to **Code**, and choose that unzipped folder.
3. Type this and press enter:

   ```
   /setup
   ```

4. Answer the questions. Claude asks before it installs anything.
5. When you like what you see, say **"put it online"**.

If you already use GitHub, press **Use this template** instead, make the copy
**private** (a Fork of a public project stays public), and open your copy.

## Things you can just say

| Say | What happens |
|---|---|
| "Set up my portfolio" (`/setup`) | First run |
| "This doesn't suit my job" (`/design-for-me`) | New sections, order and look for your kind of work |
| "Add my new job / course / project" (`/add-work`) | A few questions, then it is on the site |
| "Make it green", "use a different style" (`/restyle`) | Colours and type |
| "Add a section for my exhibitions" (`/add-section`) | A new list |
| "Show this as a chart" (`/add-visual`) | A chart or figures |
| "Put it online" (`/deploy`) | Publishes it, and later publishes your changes |
| "I want a private area" (`/dashboard`) | Phone number, documents and access links |
| "Should I apply for this job?" (`/job-hunt`) | Checks the advert and drafts a CV and letter |

## What it looks like for different work

Ready-made shapes for software, health and care, teaching, design and the arts,
business and marketing, hospitality and retail, research, and electrical and
installation trades. For anything else, Claude arranges the sections to fit.
Nothing is invented: what you have not told it stays empty and does not appear.

The example person in a fresh copy, Alex Sample, an events coordinator, is made
up, and so are the example people in each shape.

## What stays private

- Everything in the `instance` folder is **public** once you publish.
- Your phone number, address, salary and documents go in the private area, never
  in that folder. Claude will not ask you to type a password or key into the chat.
- Nothing is sent to other companies until you switch something on, apart from
  what Claude itself reads to help you.

Read the site's privacy page before you publish. It is not legal advice. See
`SECURITY.md` for more, and to report a problem.

## For developers

Node 22.23.4 or newer and pnpm (`corepack enable`).

```bash
pnpm install
pnpm portfolio init --name "Your Name" --email you@your.example
pnpm dev                 # http://localhost:4333, no settings needed
pnpm check && pnpm build && pnpm test
pnpm guard               # private files, credentials, image metadata
```

| Folder | What it holds |
|---|---|
| `instance/` | You: content, layout, settings and pictures. See its README |
| `packs/` | Shapes for kinds of work |
| `site/` | Pages, styles and the shape of the data |
| `portfolio-core/` | Shared server, admin API, dashboard and scripts |
| `browser-automation-extension/` | Optional Chrome extension |
| `.claude/` | Skills and agents for Claude Code |
| `docs/` | Admin API, blog, project showcase, scheduler |

Settings for the dashboard, mail, models and the rest are in `site/.env.example`.
`pnpm setup:secrets` writes the sign-in values and `pnpm deploy:env` copies your
settings to Vercel without printing them.

The browser extension is optional and powerful: it acts in your signed-in
browser. Read **Before you install** in its README first.

`pnpm guard` cannot recognise your name or address, so read what you commit.

## Licence

MIT, see `LICENSE`. Fonts and logos keep their own terms, see
`THIRD-PARTY-NOTICES.md`.
