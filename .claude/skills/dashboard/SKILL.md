---
name: dashboard
description: Turn on the private dashboard locally, for private details, access links, editing in the browser and the job assistant. Use when the user types /dashboard or asks to sign in, add private details or use the assistant.
---

# Turn on the dashboard

1. **The owner runs this themselves.** In plain words: open the terminal panel
   in the Claude app (it starts in this folder), paste this line, press enter and
   type a password of 12 characters or more twice. Nothing shows while typing:

   ```bash
   pnpm setup:secrets
   ```

   It asks for a password without showing it and writes `site/.env`. Do not run
   it for them, do not ask what the password is, and do not read `site/.env`.
2. Restart the dev server. They sign in at <http://localhost:4333/dashboard>.
3. They type their private details (phone, address, work authorisation, notice,
   salary) on the Private record tab. Locally these are kept in `site/.data/`,
   which is never committed.
4. The assistant in the browser needs a model (`/job-hunt` in Claude Code does
   not). They add to `site/.env` themselves either
   `GEMINI_API_KEY` and `GEMINI_MODEL`, or `LLM_BASE_URL` and `LLM_MODEL` for an
   OpenAI-compatible server. `site/.env.example` explains each variable.
5. For you to work with the running app, they run `pnpm agent-token` from
   `site/`. Then see the `portfolio-api` skill.

6. To offer access links on the public site (they need a database once
   deployed): `pnpm portfolio set settings.accessLinks true`.

Once the dashboard saves public content, that saved record wins over
`instance/content.json`. Use `pnpm portfolio pull` to bring it back into the
files.
