---
name: add-work
description: Add a project, job, qualification or certification to the portfolio by asking a few questions. Use when the user types /add-work or says they want to add or update something they did.
---

# Add something you did

1. Ask which: a project, a job, a qualification, or a certification. If they
   already said, do not ask again. Their site may have lists of its own
   (training, registrations, pieces of work): see `pnpm portfolio get
   collections` and add to the one that fits with
   `pnpm portfolio add collections.<name>.items --file <file>`.
2. Read its shape: `pnpm portfolio schema projects` (or `employment`,
   `education`, `certifications`).
3. Ask only for the required fields you cannot take from what they have told
   you or from a link they give. For a project: what it was for, what they did,
   what came of it. Do not invent an outcome or a figure.
4. Write the entry to a JSON file outside the repository, then
   `pnpm portfolio add <section> --file <file>`. To change an entry:
   `pnpm portfolio get projects`, then `set projects.<n>.<field> …`.
5. Order matters. The first project is the one the home page's button opens. Only
   `status: "live"` projects are listed anywhere on the site.
6. Pictures, if they have them: copy into `instance/public/projects/<slug>/`,
   then set the project's `icon` and `screenshots` to `/projects/<slug>/…`.
   Check the pictures show nothing private. For a public GitHub repository,
   `pnpm sync:showcase <slug>` pulls them instead.
7. `pnpm portfolio check`, then open the page you changed and look.
