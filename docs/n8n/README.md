# The scheduler

Three n8n workflows that call the app's own routes on a clock. They hold no
judgement: every decision is a route (`/api/admin/jobs`, `/generate`,
`/critique`), and the workflow's only job is to call the next one, wait, and
say what happened. This file is
what to do.

| File | Trigger | What it does |
| --- | --- | --- |
| `discover.json` | nightly 02:00 | Imports the watched boards, assesses every unassessed row one model call at a time, sends a digest. |
| `draft.json` | weekdays 07:00, or `POST /webhook/portfolio-draft` | Takes the top three shortlisted adverts, writes the CV, reads it back, answers the findings, reads it back again, writes the letter, saves everything as `draft`, sends the list. |
| `sweep.json` | Monday 08:00, and `POST /webhook/portfolio` from the app | Sets a follow-up date on applications that went quiet, lists interviews within three days, reports health. On a `private.updated` event it re-screens every parked row. |

Nothing here submits, uploads, creates an account or drives a browser. The
routes those would need take no agent token, and the workflows carry none.

## Setting it up

1. **n8n.** Install n8n 2.x. Set the
   environment variable `N8N_LISTEN_ADDRESS=127.0.0.1`, start it with
   `n8n start` and open `http://127.0.0.1:5678`. **The two webhooks take no
   authentication**: anyone who can reach n8n can start a drafting run or a
   re-screen, so keep it bound to this machine, and note that anything running on
   the machine can still call them. To keep it running, add a Task Scheduler job
   at logon running the same command, with the variable set for it.
2. **The dev server**, on the same machine, with `DATABASE_URI` pointing at the
   production database and `LLM_BASE_URL` at the local model. That is the
   zero-cost path: local models, production data. Every workflow's first two
   nodes refuse to run against a server that is down or one on the JSON file
   store, so pointing at the wrong thing fails loudly rather than screening a
   private inbox nobody reads.
3. **Tokens.** Dashboard, Agent tokens, issue one per role with `Expires in`
   set to 30 days (left blank it is 7, or 90 for a standing token, and 90 is
   the most). That is a lifetime rather than a date: every use slides the
   expiry out to 30 days from that use, so a token the workflows touch at least
   monthly keeps going, and one nobody uses lapses after 30 idle days. Leave
   **Keep until I revoke it** ticked, which is the default: a standing token has
   no ceiling. Without it, the one limit that does not slide is 180 days from
   creation:

   | Credential name in n8n | Scopes |
   | --- | --- |
   | `Portfolio Sourcer` | `jobs` |
   | `Portfolio Assessor` | `jobs`, `private:read`, `content:read` |
   | `Portfolio Writer` | `documents`, `private:read`, `jobs`, `content:read` |
   | `Portfolio Recruiter` | `documents`, `private:read`, `jobs` |
   | `Portfolio Registrar` | `jobs`, `private:read`, `content:read` |

   Each is a **Header Auth** credential in n8n: name `Authorization`, value
   `Bearer pfa_...`. The names above are what the workflow files reference;
   on import n8n asks you to pick the credential for each node, so a different
   name works too.
4. **Telegram.** A bot token from BotFather as a Telegram credential named
   `Telegram bot`, and your chat id in each workflow's Settings node. Delete
   the Telegram nodes if you would rather read the execution log.
5. **Import** the three files: Workflows, Import from file. Open each one's
   **Settings** node and check `base`, the boards, the match terms.
6. **The webhook back.** In the site's `.env`,
   `N8N_WEBHOOK_URL="http://127.0.0.1:5678/webhook/portfolio"`, then restart
   the dev server. The app POSTs `{ event, at, ... }` when the private record
   changes and when an application changes status.

## What it costs

As a guide, a fit read on a local `gemma4` model is
eighteen seconds, a tailoring run about twenty. Discover over thirty new
adverts is about ten minutes of work for a local model. Draft is at most twelve
model calls a morning, capped by `perRun` in its Settings node.

Pointing `base` at the production URL runs the same workflows against Gemini
and spends money per call. That is the week-away fallback, not the default.

## Things that fail quietly, and how they are made loud

- **The token lapses.** Idle for its lifetime (30 days as issued above, 7 if
  the field was left blank), or, for a token that is not standing, 180 days
  after creation however busy it is.
  `/api/admin/agents` takes no agent token, so a workflow cannot check its own.
  Put a reminder in the calendar for day 170, or watch for the digest going
  silent. **Refresh** on the token's card restarts its clock and keeps the
  secret, so the n8n credential needs no edit; it works on a token that has
  only just lapsed, not on a revoked one.
- **Nothing to do.** A workflow whose shortlist is empty produces no items, so
  the loop and the digest never run and no message is sent. Silence on a
  weekday morning means nothing was shortlisted, not that n8n is down: the
  Monday sweep always sends.
- **A route answers 5xx.** Every HTTP node continues on error and the digest
  says which board or row failed; nothing is retried in the same run, and the
  next run picks the row up again because it still has no verdict.
- **The model is slow.** The HTTP timeout is 130 seconds, above the app's own
  120, so the app's answer arrives before n8n gives up.

## Editing

Edit in n8n, then export over the file here so the repository copy is the
one that runs. The files were generated once and are not regenerated; the
JSON is the source now.
