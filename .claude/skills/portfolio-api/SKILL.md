---
name: portfolio-api
description: Read and edit a portfolio site's content, private record, access links, audit log or translations through the app's own admin HTTP API. Use whenever a task means changing what a site says — rewriting copy, reviewing wording, checking translation gaps, inspecting the dashboard's overview — instead of touching MongoDB directly.
---

# The portfolio admin API

Full reference: [docs/admin-api.md](../../../docs/admin-api.md). Read it before
the first write of a session.

## Use the API, not the database

`instance/content.json` is the starting record. Once something has been saved,
the stored record wins and editing the file changes nothing. Going straight to
MongoDB skips the schema check, the rate limits and the audit log. Use the HTTP
routes.

## Getting access: ask for an agent token

Needs a running dev server (`preview_start` with `portfolio-dev`, port 4333).

**Run `pnpm agent-token` first.** It is a one-time step that stays: it asks the
token already in `.env` what it is (no password), and when that token works, holds
the copy editing and job hunt scopes, and is standing, it prints
`already set up: <label>, <n> days left` and you carry on. Do not ask for the
password, and do not ask for a session cookie.

If it stops at a password prompt, you cannot answer it. Ask the user to run the
same command once:

> In the site directory, run `pnpm agent-token`. It asks for the password in your
> terminal, then either adds the missing scopes to the token already in `.env` (the
> same secret keeps working) or issues a standing token in its place and writes it
> into `.env` as `PORTFOLIO_TOKEN`. A standing token renews every time it is used,
> so this should not come up again. The secret is never printed, so it never
> passes through this chat.
>
> Or: Dashboard → **Agent tokens** → label it, tick the scopes below, leave **Keep
> until I revoke it** ticked, Generate, and put the `pfa_…` value in `.env` as
> `PORTFOLIO_TOKEN="pfa_…"`.

To see what a token may do without provoking a 403, `GET /api/admin/whoami` answers
any live token with its scopes, whether it is standing and when it ends.

Do not rely on `export`: each shell call you make starts fresh, so a variable set
in one call is gone in the next. The token lives in the site's `.env`. The `pnpm`
scripts (`pack:apply`, `apply:status`, `recheck`, `backfill:applications`) read it
from there themselves, and for a `curl` read it in the same call:

```bash
TOKEN=$(sed -n 's/^PORTFOLIO_TOKEN=//p' .env | tr -d '"\r')
curl -s http://localhost:4333/api/admin/content -H "Authorization: Bearer $TOKEN"
```

Every call is then one header and no CSRF dance. A `401` whose message says
`Not authenticated` on a route that takes a token usually means the variable came
out empty.

**The owner's standing agent token is set up once and stays.** `pnpm agent-token`
checks `.env` first and does nothing if the token there still works, so never ask
for a new one because a session started. It already holds content, jobs,
documents and `private:read`.

**For any other token, ask for the narrowest scopes the task needs**, and say
which and why when you ask. Reading and rewriting copy is `content:read` + `content:write` — that is
the common case and it cannot publish, cannot touch the private record, and
cannot read a backup. Ask for `publish` only when the user has already said they
want the change live. Ask for `private:read` only when the task is genuinely
about the private record.

A 403 naming a missing scope means exactly that. It lists every scope the call
lacked, in the message and as a `missing` array, so ask for all of them at once.
Say which you need and why, and ask the user to add them: scopes can be edited after the fact from
Dashboard, **Agent tokens**, **Edit scopes**, which keeps the same secret
working, so you do not need a new token or a re-paste. A retry without that
change fails identically. Never work around it by asking for the password
instead.

A 403 saying the route is not reachable with an agent token is a different
answer and no scope fixes it. `/api/admin/tokens`, `/api/admin/backup` and
`/api/admin/agents` are absent from the route table by design, so a wildcard
token is refused there exactly as a narrow one is. Hand those back to the user.

Three routes refuse every agent token regardless of scope — `/api/admin/tokens`,
`/api/admin/backup`, `/api/admin/agents`. If a task needs one of those, hand it
back to the user rather than looking for another way in.

Every request is written into the dashboard's agent log under the token's label,
so assume the user can see exactly what was called.

### The old cookie route

Still works, still documented, and is now the wrong answer for an agent: it is
unscoped, lasts eight hours, and cannot be revoked without rotating
`SESSION_SECRET` — which would sign out every recruiter holding a live access
link. Use it only if the user explicitly declines to issue a token.

## Editing content

`PUT /api/admin/content` **replaces the whole document**. Always:

1. `GET /api/admin/content`, keep `.content` whole in a file.
2. Change the one path.
3. `PUT` the entire object back as `{"content": …}`.
4. `GET` that path again to confirm.

Before writing a text field, check whether it currently holds a plain string or a
`{ en: …, de: … }` locale map. Writing a string over a map drops every other
language.

## Do not publish without being asked

Saving does not change the live site — the public pages are static, and only a
rebuild republishes them. `?publish=1` on the content PUT, and
`POST /api/admin/fix {"action":"publish"}`, both trigger a deploy. Confirm with
the user first.

Same for the destructive ones: `DELETE /api/admin/content` throws away every
stored edit, `POST /api/admin/backup?mode=replace` overwrites the live records
(dry-run it first), and the secret from `POST /api/admin/tokens` is shown exactly
once and grants access to the private record.

## The blog

`/api/admin/blog` and `/api/admin/blog-media`, on a site with the blog on. Read
the Blog section of [docs/admin-api.md](../../../docs/admin-api.md) first.
`PUT /api/admin/blog` saves a draft; `{id, draft}` merges, so there is no need to
send the whole post. Here `?publish=1` is live at once with no rebuild, and
`DELETE` has no undo: ask before either. `POST` spends model credit.

## The private record

`/api/admin/private` holds a home address, a date of birth and a phone number.
Open it only when the task is actually about it.
