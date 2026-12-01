# The admin API

Every portfolio site exposes the same HTTP API. The dashboard at `/dashboard` is
just a browser client for it, and nothing it can do is unavailable here.

This is the surface to use for reading and editing content — not the database.
The records moved from Redis to MongoDB without a single route changing, because
`src/lib/records.ts` sits between the two, and validation, shape checks, rate
limits and the audit log all live on this side of that seam. A write that goes
round it skips all of them.

- Routes: `portfolio-core/src/pages/api/`
- Shared helpers: `portfolio-core/src/lib/http.ts`, `.../auth.ts`
- Storage seam: `portfolio-core/src/lib/records.ts`

## Base URLs

In development the site is at `http://localhost:4333` (`pnpm dev` in `site/`, or
the `portfolio-dev` launch config). In production the base URL is the site's own
domain: the same routes, against real data, so prefer dev unless the intent is
specifically to change what is live.

## Authenticating

Two credentials, for two different kinds of caller. Pick by what you are.

| | Agent token | Password session |
| --- | --- | --- |
| For | A program: an assistant, a script, a scheduled job | A person on the dashboard |
| Sent as | `Authorization: Bearer pfa_…` | `__Host-pf_session` cookie + `X-CSRF-Token` |
| Scope | Only what was ticked when it was issued | Everything |
| Lifetime | Set at issue (7 days if left blank, 90 at most). Each use slides expiry out by that same lifetime, so an idle token lapses after it; the hard ceiling is 180 days from creation. A **standing** token has no ceiling (see below) | 8 hours |
| Revoke | One click, effective on the next request | Rotate `SESSION_SECRET` — which signs every recipient's grant cookie too |
| Audited | Every request, allowed or refused | No |

**If you are a program, use an agent token.** Pasting a dashboard session cookie
into a script hands it everything the password does, for eight hours, with no way
to take it back that does not also sign out every recruiter mid-read.

### Agent tokens

Issue one at **Dashboard → Agent tokens**, or from the site directory with
`pnpm agent-token`. That is a **one-time step that stays**: it first asks the
token already in `.env` what it is (`GET /api/admin/whoami`, no password), and when
that token is live, holds every scope asked for, and is standing or has a month
left, it prints `already set up: <label>, <n> days left` and stops. Otherwise it
asks for the password in your terminal with the echo off, then either adds the
missing scopes to the token in place (the same secret keeps working) or issues a
standing token, revokes only the one it replaces, and writes the
new one into `.env` as `PORTFOLIO_TOKEN` without printing it. A secret is shown
once and stored only as a hash. An agent can run it as a check, but cannot answer
the password prompt: when it stops there, the owner runs the same command once.

| Flag | Default | |
| --- | --- | --- |
| `--scopes a,b` | the `copy-edit` and `job-hunt` presets together | A token that already holds them is left alone; one that holds fewer is widened, never narrowed |
| `--label` | `claude` | A re-mint replaces the live token with this exact label, so runs do not pile up |
| `--days N` | `90` | Days the token stays valid after its last use |
| `--no-standing` | | Keep the 180 day ceiling and the one week of grace |
| `--force` | | Replace the token even when it already passes |

Then:

```bash
export PORTFOLIO_TOKEN='pfa_…'
curl -s http://localhost:4333/api/admin/content \
  -H "Authorization: Bearer $PORTFOLIO_TOKEN"
```

An `export` lasts as long as that shell. A caller that runs one command at a time,
as an agent's shell tool does, loses it between calls, so keep the token in `.env`
(`pnpm agent-token` puts it there) and let the `pnpm` scripts read it from there.

**Standing tokens.** Ticking **Keep until I revoke it** at issue (the default on
the dashboard, and what `pnpm agent-token` issues) marks a token standing. Each
use still slides its expiry out by its lifetime, but with no 180 day ceiling, so a
token that is used at least once in its lifetime never has to be re-issued. Its
record is kept 30 days after it lapses rather than 7, so **Refresh** still works
after a long idle gap. It is still a credential with an end date: left unused for
its whole lifetime it lapses, and revoking it still ends it on the next request.
Only the dashboard login can mark one standing, because minting is password-only
and an agent token cannot reach it at any scope. A token without the flag, which
is every token issued before it existed, behaves exactly as it always did.

**What am I?** `GET /api/admin/whoami` tells any live credential its own kind,
scopes, whether it is standing and when it ends, and needs no scope, so a program
can find out what it may do instead of provoking a 403. See below.

No CSRF token, on any verb. A bearer header is not a credential the browser
attaches by itself, so the attack CSRF defends against does not exist for it —
the same reasoning `/api/admin/ingest` and `/api/cron/backup` already run on.

**Scopes.** Everything is off unless ticked at issue.

| Scope | Opens |
| --- | --- |
| `content:read` | `GET` content, access log |
| `content:write` | `PUT`/`DELETE` content — saves a draft, does not publish |
| `publish` | `?publish=1`, and `/api/admin/fix` |
| `private:read` | `GET` the private record — address, date of birth, phone |
| `private:write` | `PUT` it |
| `documents` | `email-preview`; plus `generate` and `translate` **with `private:read`** |
| `jobs` | `jobs` search/inbox, `applications`, `sponsors`, `recheck`; the fit assessment (`POST /jobs`), `apply` and reading `applications` (saved documents carry contact details) also need `private:read` |
| `repos` | `github` |
| `captures` | `GET`/`DELETE` on `ingest` |
| none needed | `GET /api/admin/whoami`: what this credential is and how long it lasts. Open to any live token, whatever it holds |
| `*` | Every row above, **and every scope added after the token was issued** |

**The `*` grant is stored as `*`, not as the list above.** That is the point of
it: an expanded list is a snapshot of today's vocabulary, so a token minted as
"everything" would quietly stop meaning everything the next time a scope is
added, and the agent holding it would start failing on one route with no way to
widen itself. Send `{"scopes":["*"]}` and anything else in the array is dropped —
the wildcard supersedes it. It is bounded by the section below: a wildcard widens
scopes, never routes.

**Some routes need two scopes, and the reason is disclosure, not caution.**
`generate` returns a CV and cover letter built from the private record, so the
response carries the full name, phone number and letterhead address. `translate`
hands back private fields to be translated. `overview` reports every document's
title and expiry date. `POST /jobs` ships the whole record to the model as
context. Each therefore demands `private:read` on top of its obvious scope — a
scope whose name does not describe what it discloses is worse than no scope,
because it is a wrong answer to the only question the person ticking it is
asking. `/api/admin/overview` needs `content:read` **and** `private:read`.

`scripts/test-agents.mjs` asserts this as a rule over a list of the verbs that
read the record, so a fourth route added later fails the check rather than
leaking quietly.

**Three routes no token can reach, at any scope:**

- `/api/admin/tokens` — issuing access links to the private record
- `/api/admin/backup` — a full export, private record included, and restore
- `/api/admin/agents` — issuing another agent token

Each is a path from a limited credential to an unlimited one, so each needs a
dashboard login. That is not a policy you can override by ticking something:
those paths are absent from the scope table in
`portfolio-core/src/lib/agent-tokens.ts`, and **anything absent from that table
is refused**. A route added to the API next year is refused too, until somebody
goes there and decides otherwise. `scripts/test-agents.mjs` pins all of it,
including that a token holding every scope — and one holding `*` — still gets a
403 on all three.

Saving is still not publishing: `content:write` writes a draft, and `?publish=1`
demands `publish` on top of it.

### Password session

Two values, both handed out by one login.

1. **The session cookie** `__Host-pf_session` — signed, `HttpOnly`, 8-hour TTL.
2. **A CSRF token** — required on every verb except `GET` and `HEAD`, sent as
   the `X-CSRF-Token` header and compared against the value inside the cookie.

From the site's own directory, which prompts with the echo off so the
password reaches neither `argv` nor shell history, and verifies the cookie
before printing it:

```bash
pnpm session
```

By hand, against any server:

```bash
curl -s -D /tmp/h -X POST http://localhost:4333/api/auth/login \
  -H 'Content-Type: application/json' \
  --data-binary @- <<'JSON'
{"password":"YOUR-ADMIN-PASSWORD"}
JSON
```

The response body is `{"ok":true,"csrf":"…"}` and the headers carry
`Set-Cookie: __Host-pf_session=…`.

**Do not use `curl -c`/`-b` cookie jars against dev.** The cookie is marked
`Secure`, so curl will not send it back over plain `http://localhost` and every
request reads as unauthenticated. Take the value out and pass it as a header
instead:

```bash
COOKIE="__Host-pf_session=<value from Set-Cookie>"
curl -s http://localhost:4333/api/admin/content -H "Cookie: $COOKIE"
```

The CSRF token is recoverable from the cookie alone, so only the cookie needs
keeping:

```bash
curl -s http://localhost:4333/api/auth/session -H "Cookie: $COOKIE"
# {"ok":true,"configured":true,"csrf":"…","expiresAt":1755…}
```

Log out with `DELETE /api/auth/session`.

### Failure modes worth recognising

| Response | Cause |
| --- | --- |
| `401 {"error":"Not authenticated. Sign in at /dashboard…"}` | No cookie, expired, or the jar swallowed it. Sign in, or run `pnpm session`. On a route that takes a token it also points at `pnpm agent-token` |
| ``401 {"error":"Invalid, expired or revoked agent token. Run `pnpm agent-token` for a new one…"}`` | The bearer failed. One message for all three, on purpose: the dashboard log distinguishes them, a prober should not. Run `pnpm agent-token`: it asks `GET /api/admin/whoami` about the token in `.env` first and only prompts for the password (at a terminal, which an agent cannot do) when there is something to fix. A standing token that lapsed can also be brought back for 30 days with **Refresh** on its card |
| `403 {"error":"This token is missing the scopes \"…\", \"…\". Edit its scopes…","missing":["…","…"]}` | Valid token, short of scopes. `missing` lists every scope the call lacked, not just the first. Scopes are editable: **Edit scopes** on the token's card (Dashboard → Agent tokens) changes them in place and the same secret keeps working, and so does `pnpm agent-token --scopes …`, which adds them to the token in `.env` without replacing it. `GET /api/admin/whoami` shows what a token holds |
| `403 {"error":"This route is not reachable with an agent token…"}` | `tokens`, `backup`, `agents`, or a route not in the scope table. No scope fixes it: it needs a session |
| `403 {"error":"Invalid CSRF token. Send the session's csrf value…"}` | Non-GET without a matching `X-CSRF-Token` |
| `403 {"error":"Cross-origin request rejected."}` | An `Origin` header not matching `Host` |
| `429` | Rate limited; `Retry-After` on login, `retryAfter` seconds in the body elsewhere |
| `503 {"error":"Dashboard is not configured…"}` | `ADMIN_PASSWORD_HASH` or `SESSION_SECRET` unset, or `SESSION_SECRET` shorter than 32 characters |

curl sends no `Origin` by default, which passes the same-origin check. Set one
only to test that it is rejected.

Login is limited to **8 attempts per 15 minutes** per client and 60 across all
clients, and the response reports `remaining`. A run of failed logins locks the
window for everyone, so do not brute-force a forgotten password here.

## Conventions

Every route answers JSON with an `ok` boolean: `{"ok":true, …}` or
`{"ok":false,"error":"…"}`. All responses are `no-store` and `noindex`.

Request bodies are size-capped, and a body over the cap is rejected as if it were
malformed — `400`, not `413`:

| Route | Cap |
| --- | --- |
| `POST /api/auth/login` | 8 KB |
| `PUT /api/admin/content` | 2 MB |
| `PUT /api/admin/private`, `PUT /api/admin/applications`, `PUT /api/admin/jobs` | 1 MB |
| `POST /api/admin/generate`, `POST /api/admin/jobs` | 256 KB |
| `POST /api/admin/github`, `POST /api/admin/translate` | 64 KB |
| `POST /api/admin/tokens` | 16 KB |
| `POST /api/admin/fix` | 4 KB |
| `POST /api/admin/backup` | 64 MB (Vercel itself stops at 4.5 MB) |
| `PUT /api/admin/blog` | 512 KB |
| `POST /api/admin/blog` | 256 KB |
| `PUT /api/admin/blog-media` | 4 MB |

Rate limits, by bucket: `admin` 120/min, `generate` 20 per 5 min, `github` 30 per
5 min, `jobs` 60 per 5 min. The model, GitHub and job-board buckets exist to cap
a bill, a token budget and a free third party's patience, not to stop an
attacker — but they will still refuse you.

## Routes

### Content — `/api/admin/content`

The public site content. This is the one to reach for when reviewing or
rewriting copy.

**`GET`** → `{ok, content, isOverride, deployHookConfigured}`.
`content` is the stored record, or the bundled `instance/content.json` when
nothing has been saved yet; `isOverride` tells you which of the two you got.
`?path=profile.summary` returns just that sub-tree as `{ok, path, value}`, `404`
when nothing is there. Segments are dotted, and a list member is named by its
position or its `id`: `projects.0.name`, `projects.my-project.name`.

**`PUT`** with `{"content": { …whole document… }}`.

The write **replaces the entire document** — there is no partial update. Read,
change one path, send it all back. A payload that fails the site's shape check
is refused with `400` and nothing is written; the check requires a `profile`
object plus the arrays the site cannot render without (here:
`employment`, `stackGroups`, `projects`).

`?publish=1` additionally pings the Vercel deploy hook. Saving alone changes
nothing a visitor can see — the public pages are static HTML and only a rebuild
republishes them. **Treat `publish=1` as a deploy**, and leave it off unless the
intent is to push the change live.

**`DELETE`** discards the stored record and reverts to the bundled
`instance/content.json`. Destructive: every dashboard edit since the last one is gone.

### Private record — `/api/admin/private`

**`GET`** → `{ok, data}`. **`PUT`** with `{"data": {…}}`, whole-document, same
as content.

This record holds a home address, a date of birth and a phone number. Read it
only when the task genuinely concerns it, and never paste it somewhere it does
not belong.

**`contact.fullName` is derived, not stored.** `firstName` and `lastName` are
the fields; the full name is joined from them on every read and stripped again
on every write, so the two can never disagree. A `PUT` may carry the `fullName`
it was given back — a `GET`-mutate-`PUT` round trip does — and it is discarded,
not written. To change the name, send the parts. A `propose_edit` aimed at
`contact.fullName` is refused for the same reason: it would apply, show a
convincing diff, be approved, and vanish. A record that has never held the two
parts is split on its first write, last space wins.

### Translation — `/api/admin/translate`

**`GET`** → the coverage report: `{ok, baseLocale, locales, missing, engines}`,
where `missing[].content` and `missing[].private` count fields that are still a
plain string rather than a locale map for that language.

**`POST`** with `{target, scope, engine?, paths?}` — `scope` is `'content'` or
`'private'`, `engine` is `'ai'` (Gemini) or `'google'`, and `paths` restricts the
run to specific dotted paths instead of every gap. Returns drafts; it does not
save them.

A translatable field is `string | Record<localeCode, string>`. A plain string
shows in every language, which is why a monolingual site needs no locale maps at
all. **Overwriting a locale map with a plain string silently drops every other
language** — when editing a field, check which of the two shapes it currently
holds.

### Documents — `/api/admin/generate`

**`POST`** with `{kind, jobAd?, company?, role?, reference?, notes?, selection?,
importId?}` where `kind` is `'cv'` or `'letter'`. Without `jobAd` it builds the
untailored version straight from the record; with one, it tailors to the advert.
Needs `GEMINI_API_KEY` and `GEMINI_MODEL`, and costs money per call.

`importId` is the id of a capture from `/api/admin/ingest`. It is read alongside
the record and fenced in the prompt as untrusted data — it steers emphasis and
wording, never facts, and loses every disagreement with the record. An id that
no longer resolves is ignored rather than refused, so the reply carries
`usedCapture` to say whether it actually reached the model.

A `cv` reply also carries **`unsupported`**: advert terms this document claims
that the record cannot evidence. The prompt already forbids introducing one, but
an instruction inside a prompt is not a guard: a term named in the advert and
found nowhere in the record can still turn up in the document. So the route scores its own output on the way out, with the same
deterministic, model-free arithmetic the dashboard runs, and reports what it
finds. **Read it.** Each entry is a sentence in a document going to an employer
with nothing behind it, and it is what gets asked about in the interview: remove
the claim, or add the evidence to the record first. Empty is the normal case,
and it is always empty for `kind: 'letter'`.

### Reading a document back — `/api/admin/critique`

The other half of the pair above, and a separate call for a reason: `generate`
writes, this reads what was written and tries to find what is wrong with it. A
writer marking its own homework is not a review, even with the instruction
forbidding invented claims already in the prompt.

**`POST`** with `{id?, kind?, document?, jobAd?, requirements?}`. Supply `id` to
read an application's stored document and file the answer back onto that row
under `critique.cv` or `critique.letter`; supply `document` to read one that is
not saved yet. Both together is the dashboard's case: read what is on screen,
file it if the row exists. The reply carries **`filed`** so a caller knows which
happened. `jobAd` falls back to the application's, and is required: a critique is
against one advert, never in general.

`requirements` is the `requirements` array from a fit verdict, passed in rather
than read from the job inbox: whatever asked for a critique has just run the
assessment that produced these, so fetching the advert to derive them again buys
nothing. Omit it and the critique is weaker, not refused.

An agent token needs `documents` + `private:read` + `jobs`. The third is there
because `id` reads a saved application's document and advert and files the
verdict back onto that row, which is the store `/api/admin/applications` guards
with `jobs`. A document supplied inline touches no row and still needs it, since
the scope table decides per route rather than per request body.

The reply is `{critique: {findings, reasoned, at, reason?}, filed, blocking?}`.
Each finding is `{kind, blocking, where, problem, fix}`:

| `kind` | Blocking | Found by |
| --- | --- | --- |
| `unsupported` | yes | `scoreCv`, plus what the model reasons out beyond term matching |
| `dash` | yes | a regular expression, per field, never the model |
| `missed` | no | the model, against the fit requirements |
| `cost` | no | the model |

`where` is a `reviewFields` id (`summary`, `experience.0.bullets`) wherever one
fits, so a finding is addressable by the same handle the change-review screen
edits by.

Three things this route will not do. It never edits: `fix` says what a fix has to
achieve and never supplies the sentence. The model cannot raise a `dash` finding,
because that is decided by arithmetic that cannot be wrong about a character.
And `blocking` is derived from `kind`, never read from the model's answer, so a
stylistic note cannot stop a document going out.

The mechanical pass runs **before** the rate limit and before any model call, so
with no `GEMINI_API_KEY` the route still answers with the unsupported claims and
the dashes, and `reasoned: false` says that is what you are looking at.

### Captures — `/api/admin/ingest`

Where the Page Relay browser extension
(`browser-automation-extension/`) puts a page it has read. The extension is
parked for applying, which is done by hand from the Apply panel (see
`/api/admin/apply`); it stays for reading pages a server cannot fetch.

**`POST`** with `{source, url?, data}` — **bearer key, not the session cookie**.
This is the only write route in the app reachable without a login, because the
caller is an extension on a different origin and `__Host-` cookies are
`SameSite=Strict`. It presents `Authorization: Bearer $INGEST_API_KEY`, which
the route refuses if it is unset or under 32 characters. `sameOriginOk` is
deliberately not applied here: it guards against a third-party page riding an
*ambient* credential, and a bearer key is not one.

`source` is a slug (`linkedin`), `url` must be http(s) if present, and `data` is
a non-empty object stored verbatim — its shape is per-source and unvalidated by
design. Body cap 256KB. Replies `{ok:true, id, source}`.

A capture whose `source` is `linkedin-job` is also written to the job inbox, and
the reply then carries `job` — the id of the row. The extension had already
parsed the advert before it sent it, so relaying one is the whole of importing
it; nothing has to promote it afterwards. The row goes through the same
`coerceJob` trust boundary and the same 200-row cap as `PUT /api/admin/jobs`,
and failing to write it does not fail the capture. Other sources are stored and
nothing more: a profile is not an advert, and a generic page read does not know
what it is looking at.

**`GET`** lists captures newest-first without their payloads, or returns one in
full with `?id=`. Filter with `?source=`, cap with `?limit=`.

**`DELETE`** with `?id=` drops one.

`GET` and `DELETE` need the normal admin session and are **not** reachable with
the ingest key — a key sitting in an extension's storage should buy the ability
to add a capture, never to read the pile back or delete from it.

Captures are staging data. Nothing renders them; a human decides what graduates
into the record.

### Browser commands — `/api/admin/commands`

A work queue the Page Relay extension polls. Parked for applying: the acting
verbs are no longer how an application is filled in. The server cannot reach into a
browser, and the browser is the only thing holding your logged-in sessions, so
control is inverted: the extension asks for work, does it locally, and posts the
answer back.

**Six verbs, in two classes.** Reading: `navigate`, `read` (store the page as a
capture), `extract` (hand its text straight back), `wait`. Acting: `click`,
`type`.

The split is the point. Reading a page you may already read is recoverable;
clicking is how an application gets submitted, a message sent, an offer
accepted. So the acting verbs are fenced three times over — the extension keeps
a **second, separate host allowlist** for them, it refuses to type into a
password, payment or one-time-code field on any host at all, and the dashboard
asks you before queueing one. Only the first of those survives a leaked
`COMMAND_API_KEY`, which is why it is the one that lives in the browser.

**`GET`** takes the oldest pending command and marks it taken, atomically — two
browsers polling at once must not be handed the same job. **`POST`** with
`{id, ok, result?, error?}` records the outcome. Both need
`Authorization: Bearer $COMMAND_API_KEY`, which is **not** `INGEST_API_KEY`:
the ingest key writes captures, while this one takes queued commands, with the
text they are to type, and reports their results. It cannot queue any. Two keys
means one leaking does not grant the other.

**`PUT`** with `{action, target?, text?, ms?}` queues a command; `?list=1`
returns the queue. `target` is the URL for `navigate` and a CSS selector for
`click`, `type` and `extract`; `text` is what a `type` enters and is cleared for
every other verb. **`DELETE`** clears finished entries. Both require a **dashboard
password** and are absent from the scope table, so no agent token reaches them
at any scope — whoever fills this queue can read any page the browser is
authenticated for, which is the same escalation boundary `backup`, `tokens` and
`agents` sit behind.

A queued `navigate` is checked to be `http(s)` — a `javascript:` target would be
script execution in whatever page the browser has open.

**The server does not decide where the browser may go.** The extension holds its
own host allowlists and checks them inside the page, and an empty list runs
nothing. Pairing proposes the read list and never the click and type list. If
`COMMAND_API_KEY` leaks, its holder can read queued commands, including text to
be typed, and forge the results the assistant reads. Rotate it.

### Browser pairing — `/api/admin/pair`

How a browser extension gets set up, and stays set up. One pasted string
replaced six typed fields: the server URL, both API keys and two host lists.

**`POST`** with `{label}` mints a pairing and returns
`{pairing, record}`. `pairing` is `<origin, base64url>.<secret>` — the origin
rides inside it because the extension has nowhere else to learn where to call
home. Shown once. **Password only.**

**`PUT`** with `Authorization: Bearer <device secret>` is the exchange, and the
only verb here a browser calls. It returns
`{server, ingestKey, commandKey, readHosts, actHosts}` and takes an optional
`{reported: {readHosts, actHosts, polling, version}}` — the browser's self-report,
which the dashboard renders and nothing enforces.

The extension calls it at pairing time and again whenever a key it holds returns
401, which is what makes **rotating `INGEST_API_KEY` or `COMMAND_API_KEY` a
redeploy and nothing else**. It also calls it every five minutes while its queue
is on, which is what the Assistant tab's Connected/Asleep readout is reading.

**`GET`** lists the paired browsers with their last-seen time and last report.
**`PATCH`** with `{id}` unpairs one; **`DELETE`** removes the record. All three
are **password only**.

**The whole route is absent from the scope table**, so no agent token reaches it
at any scope. A pairing exchanges for both API keys and signs in to the
assistant, which can run steps in a paired browser. That sits behind the same
boundary as `backup`, `tokens`, `agents` and `commands`. For a lost device,
unpair it **and** rotate both keys: unpairing does not cancel copied keys.

**A device secret is worth both keys**, and there is no honest way to describe it
as narrower. What it buys over pasting the raw keys into every browser is
revocation: one click unpairs one laptop and bites on its next exchange, where
rotating an environment variable signs every browser out at once and needs a
redeploy.

Pairing refuses outright — `503`, before minting anything — when either key is
missing, shorter than 32 characters, or when both hold the same value. A browser
that paired against a half-configured server looks connected and silently never
runs anything.

**`readHosts` is a proposal, not a setting.** It is written into the extension
once, on the deliberate first exchange, and Chrome's own permission prompt names
every host before granting it. The automatic refresh rewrites keys and never
touches the lists, so the asymmetry `/api/admin/commands` depends on survives:
this API still cannot widen what a browser will visit.

### Assistant — `/api/admin/chat`

The dashboard's chat panel, and the Page Relay extension's side panel. Absent
from the scope table, so **no agent token reaches it at any scope**: it reads
the private record and can describe an edit to any part of it, which is wider
than any single scope.

Two credentials do reach it, and they get different assistants.

| caller | credential | may read | may propose |
|---|---|---|---|
| dashboard | password session + CSRF | everything, plus any public https page | edits, deletions, adverts, browser steps |
| extension side panel | `Authorization: Bearer pfb_…` (the device secret) | `content`, `applications`, `jobs`, `captures` | browser steps only |

`check_fit` sits outside that table deliberately: it needs the private record to
answer at all, so it reads it on the server and returns a verdict rather than
the record. Nothing of the private half crosses the wire.

`fetch_url` is the other one outside it. It reads a page rather than a record —
a server-side GET of a public **https** address, returned as text — so an advert
behind a link becomes a row without the extension being installed. Local and
private addresses are refused before the request and again on the address the
response actually came from, because a public URL that redirects to
`169.254.169.254` is the oldest trick there is. A site that blocks servers
answers with an error naming `browser_open` as the way in.

The panel's half is narrower on purpose. A device secret exchanges for the
ingest key and the command key and nothing else, so a panel that could read the
private record or the access log would quietly make a pairing — and a stolen one
— worth far more than the two keys it hands out. `propose_edit`, `propose_delete`
and `propose_job` are not offered to it at all rather than failing on approval:
applying an approved edit goes through `PUT /api/admin/content` and an approved
advert through `PUT /api/admin/jobs`, neither of which a device secret can
reach, so the card would be a button that could not work. `fetch_url` is
withheld for a different reason: the panel sits beside a browser whose hosts the
owner allowlisted, and a server-side fetch obeys no allowlist at all. A revoked
pairing answers `401`.

**`POST`** with `{messages: [{role, text}], approved?: {steps},
instructions?: string}`. The conversation is held by the client and sent whole;
the server keeps no session.

`instructions` is the caller's standing instructions, appended to the system
prompt for that turn and truncated at 2000 characters. It is held by the client
so each paired browser can carry its own, and it is fenced where it lands: the
model is told plainly that it sets tone and priorities and cannot widen what
may be read, proposed or done to a page. Nothing on the server reads the string
when deciding any of those, so that is a description of the code rather than a
promise made to a prompt.

The reply is **`text/event-stream`**, not JSON. A turn here runs up to eight
rounds and can drive a browser between them, so the wait is tens of seconds and
the answer arrives as it is written. Each frame is one `data:` line holding a
JSON object with a `t`:

| `t` | carries | meaning |
|---|---|---|
| `text` | `v` | the next fragment of the answer; concatenate them in order |
| `tool` | `i`, `name`, `args`, then `result`/`error` and `done` | one lookup, sent twice — once when it starts, once when it returns, both under the same `i` |
| `proposal` | `v` | a change to approve, described below. Ends the turn |
| `error` | `v` | the turn failed; nothing further follows |
| `done` | `usage` (`input`, `output`, `thinking`, `cached`, `rounds`) | the turn finished. **Its absence means it did not** |

The **last of those rounds is spent answering**: the tools are withheld on it
and the model is told so. A turn that spent every round calling tools used to
end with a canned apology in place of everything it had just read, which is a
worse reply than the one the model could have written from what it had. Running
out of *time* rather than rounds still ends that way and says so — there is no
round left to answer in.

Rejections that happen before the turn starts — cross-origin, no session, a
revoked pairing, rate limited, no API key — answer in JSON with the usual
`{ok: false, error}`. Tell the two apart by the response's content type, not by
the status. Rate limiting is keyed per pairing for the panel and per address for
the dashboard.

- `proposal` is the important half. **This route never writes.** A model asking
  to change something sends a `{kind: "edit", changes, next}` — a per-field line
  diff plus the complete document the change would produce — or a
  `{kind: "delete", resource, id, preview}`, a `{kind: "job", job, preview}`, or
  a `{kind: "browser", steps}`. Nothing is saved. The panel renders the diff,
  and an approval sends `next` through `PUT /api/admin/content`,
  `PUT /api/admin/private`, the advert through `PUT /api/admin/jobs`, or the
  collection's own `DELETE` — the same routes, and the same validation, the
  hand-driven tabs use.
- `{kind: "job"}` is the one proposal that creates rather than changes. `job` is
  a whole advert, already through `coerceJob` — the same door the extension's
  captures and an agent's job-board tool come through — so the id is derived the
  same way and re-proposing an advert already in the inbox updates that row
  instead of stacking a duplicate. There is still no way to create an
  application, an access link or a capture from a conversation.
- `check_fit` is the one tool that reads across the boundary in the table above.
  It scores an advert against the whole record, private half included, and
  returns only the verdict — a score, two lists of the advert's own terms, and
  a sentence. It is deterministic and calls no model, so it costs a round
  rather than a request, and both callers get it.
- `approved.steps` is the one thing that comes back in: a browser sequence the
  human has just said yes to. The server runs it, then asks the model to explain
  what happened. The model can compose an action and it can describe one; it is
  never what starts one.
- The conversation is stored, by the route below, under whichever of the two
  credentials asked. This route itself holds nothing between turns: the history
  it is sent arrives in the request.

Needs `GEMINI_API_KEY` and `GEMINI_MODEL`, and answers `503` without them.

### Conversations — `/api/admin/chats`

Where the transcripts belonging to `/api/admin/chat` are kept. Absent from the
scope table for the same reason that route is: a transcript quotes whatever the
assistant read, so a token that could list conversations would be a
`private:read` token wearing a different name.

The same two credentials reach it, and each sees its own history and nobody
else's. A dashboard session gets the dashboard's, a device secret gets that
pairing's, and there is no verb here that returns a conversation without naming
an owner.

| verb | what |
|---|---|
| `GET` | the list, `{ok, chats:[{id, title, at}]}`, newest first, no transcripts |
| `GET ?id=…` | one conversation, `{ok, chat:{id, title, at, turns}}` |
| `PUT` | `{chat:{id, title, at, turns}}`, upserted by `id`, the whole thing each time |
| `DELETE ?id=…` | one |
| `DELETE ?all=1` | every conversation this caller owns |

`at` is epoch milliseconds from the client, and is what the list sorts on.
`turns` is stored as it arrives and handed back untouched: the dashboard and the
side panel keep different turn shapes, and nothing on the server reads inside
one.

An upsert names the owner as well as the id, so a conversation cannot be taken
over by another caller that guesses its uuid. The insert collides and answers
`409`, rather than quietly writing over it.

A `PUT` carrying an `at` older than the stored one answers `409` too. Two
clients on one conversation would otherwise mean the second save silently
replacing the turns the first one added, since every save sends the whole
transcript. `at` is the client's clock rather than a server counter, which is
enough for what it guards against, the same person in two windows, and would
not be for anything adversarial. Equal timestamps write, so a retry inside the
same millisecond is not treated as a conflict.

There is no push channel from the server and this deployment cannot hold one:
it is serverless, so a socket would mean a second always-on service, and
`connect-src 'self'` would have to be widened on the page that reads the private
record. Two dashboard tabs tell each other over a same-origin `BroadcastChannel`
carrying no content, only "the list moved". Everything the channel cannot reach,
the side panel included, catches up when somebody looks: the dashboard re-reads
the list when its tab comes back to the front, and the panel re-reads it every
time it opens or the history is shown. A conversation whose `at` has moved is
fetched again when it is next opened, and the one on screen is not replaced
under the reader: it is told, and offered the newer version.

Thirty conversations are kept per caller, and older ones fall off as newer ones
arrive. Sending the whole conversation on every save is what makes a retried
save safe after a failure whose outcome is unknown.

Both clients treat a failed save as a stop rather than something to carry on
past: the turns the server did not take are outlined on screen, the composer
closes, and the message from here is what the reader is shown. So the messages
this route returns are read by people, and a storage failure answers `503` with
one rather than throwing.

Storage is MongoDB and nothing else. A deployment with no `DATABASE_URI` gets
`503` saying exactly that, rather than a second store that would have to be kept
in step. Conversations are not part of the backup envelope, deliberately: they
are working material, they quote the private record, and `GET /api/admin/backup`
produces a file that gets mailed.

### Jobs — `/api/admin/jobs`

There is no job board here, and there is one search. Adverts arrive from the
browser extension's capture pipeline, from an agent holding a job-board tool of
its own, pasted by hand into the CV panel, or fetched from a named employer's
public board on Greenhouse, Lever, Ashby or Workable — the one case where this route goes
and looks rather than being handed the result.

**`GET`** lists imported adverts → `{ok, jobs, total}`. Every row in that list is
whole, `description` and the stored verdict included, so a hundred rows run to
roughly a megabyte. `?view=rows` returns the same `jobs` as short rows,
`{id, title, company, location, score, level, blocked}`, about 20 KB for a
hundred: `score` is `null` and `level` is `"unassessed"` until a verdict exists,
and `blocked` lists the constraints that rule the row out. `?id=<jobId>` instead
returns one in full: `{ok, job}` where `job.description` is the whole advert as
plain text, the field the CV is tailored against. Needs no key.

**`PUT`** with `{jobs: [...]}` imports them. Each entry takes `title`,
`company`, `description` (HTML or plain text), and optionally `id`, `location`,
`url`, `salaryMin`, `salaryMax`, `currency`, `contract`, `posted`, `expires`.
Anything else is ignored, HTML is reduced to text, a non-`http(s)` `url` is
dropped, and an entry with neither title nor description is discarded. Without
an `id` one is derived from company and title, so re-importing the same search
updates rows rather than duplicating them. Capped at 200.

```bash
curl -s -X PUT http://localhost:4333/api/admin/jobs \
  -H "Cookie: $COOKIE" -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  --data-binary @- <<'JSON'
{"jobs":[{"id":"indeed-0123456789","title":"Events Coordinator",
  "company":"Example Ltd","location":"Springfield","url":"https://example.com/jobs/123",
  "description":"Full advert text here."}]}
JSON
```

**`PUT`** with `{board: "<token>", provider: "greenhouse"|"lever"|"ashby"|"workable"}`
fetches a company's public board instead, and imports what it finds →
`{ok, imported, total, board, provider, match, elsewhere, places}`. The token is
the employer's name in the board URL — `job-boards.greenhouse.io/`**`gitlab`**,
`jobs.lever.co/`**`gitlab`**, `jobs.ashbyhq.com/`**`gitlab`**,
`apply.workable.com/`**`gitlab`** — and `provider` says which of the four to
ask. It defaults to `greenhouse`. No key on any of them: the endpoints are
public, and it is the same data the employer's own careers page fetches.

`{greenhouse: "<token>"}` still means exactly what it always meant, so scripts
and agents written against the older spelling keep working.

Which host an employer uses is not something this route can guess, and asking
the wrong one answers `404` for a board that does not exist rather than telling
you the employer is quiet. The address on the employer's careers page is what
says which.

Workable is the exception and it is worth knowing before it misleads you: an
account with nothing posted answers `200` with an empty list, and so do
`globex`, `initech` and `contoso`, which are accounts that exist and advertise
elsewhere. Only a name that is not an account at all answers `404`. So on that
host, `imported: 0` genuinely cannot tell an employer who is not hiring from a
board being read in the wrong place.

- `match` gives the keyword search its terms: case-insensitive substrings over
  the title and the location, separated by commas, and an advert matching any one
  of them is kept. Still not a query language: no AND, no NOT, no naming of
  fields. The comma exists because one word often cannot do the job: employers
  title the same role differently, and a board with no match reads exactly like
  an employer who is not hiring.
- `limit` — how many to import. Default 25, hard-capped at 50, well under the
  inbox's 200 so an import cannot evict everything already there.
- `anywhere` — skip the location filter.

**Adverts you cannot take are filtered out by default.** The record's `country`,
`city` and `commutableTo` become the places to look for, an advert may list
several locations separated by semicolons, and any one of them being reachable
is enough. An advert naming *no* place — a bare `Remote` — is kept: showing a
role that turns out to be elsewhere costs a moment, hiding a reachable one costs
the job. `elsewhere` counts what was dropped and `places` says what it matched
against, so a thin import is never mistaken for an employer that is barely
hiring. On a large global board most
rows can be elsewhere.

Matching is word-bounded, so `UK` does not match Ukraine or Fukuoka. A country
of two or more words also matches its initials (`United Kingdom` → `UK`), and
every translation of a localised field is matched, so a record in French still
meets a board writing `Royaume-Uni`.

```bash
curl -s -X PUT http://localhost:4333/api/admin/jobs \
  -H "Cookie: $COOKIE" -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' \
  -d '{"greenhouse":"gitlab","match":"events, coordinator","limit":10}'
```

The board's own intro and conclusion — boilerplate wrapped around every advert
it serves, and 54% of each one on the board measured — are stripped, so the
`snippet` opens on the role rather than on the same paragraph for every row.

**`DELETE`** with `{id}` drops one, `{"all":true}` empties the inbox.

**`POST`** with `{jobAd, company?, role?, id?, refresh?}` assesses the advert
against the stored record → `{ok, fit, cached}`:

```
{ score, level: 'green'|'amber'|'red', verdict, requirements: [{requirement, level, evidence}],
  strengths, weaknesses, reasonsToJoin, reasonsToPause, reasoned, reason? }
```

The fit schema is `fit.v2`. A title at Staff, Principal, Distinguished, Head of,
Director, VP, Lead or Manager level is **capped at amber 74** unless the record
itself holds such a title or 8+ years of experience, so a stretch role stays
visible without reading as a match. The cap is applied on read as well as on
write, so older stored verdicts are clamped too.

`level` is green only where the record evidences the requirement, amber where it
is partial or adjacent, red where nothing supports it. Uses `GEMINI_API_KEY` and
shares the `generate` rate-limit bucket, because it costs the same money. With
no key — or when the model call fails — it falls back to the deterministic
keyword read of the advert and sets `reasoned: false` with a `reason` saying so.
The fallback is weaker but never invents: a term the record cannot back up comes
back red, never green.

Pass `id` — the inbox row the advert came from — and the verdict is stored on
that row and handed straight back the next time you ask, with `cached: true`,
without a model call and without spending a rate-limit slot. It is keyed to the
advert text *and* the record, so an edit to either means the next read is
assessed again rather than answered from a verdict that no longer describes
them. How the record is shown is not part of what it says: a screenshot, its
caption or alt text, an icon or a diagram's layout can change without voiding
the verdict. `refresh: true` asks again regardless. Without `id` nothing is
stored and every call costs one assessment.

### GitHub import — `/api/admin/github`

**`POST`** with `{action}`. `'list'` returns the repositories the token can see
(`filter` narrows it); `'draft'` takes `repos: ["owner/name", …]`, at most 20,
and returns proposed `Project` entries in the shape the content editor renders.
Drafts are returned, never saved. Needs `GITHUB_TOKEN`.

### Blog

Only on a site whose profile sets `blog`; elsewhere these routes do not exist.
The owner's guide is [blog.md](blog.md). Publishing needs no rebuild.

Scopes for an agent token:

| Call | Scopes |
| --- | --- |
| `GET /api/admin/blog` | `content:read` |
| `PUT /api/admin/blog` | `content:write`, plus `publish` with `?publish=1` |
| `DELETE /api/admin/blog` | `content:write` + `publish` |
| `POST /api/admin/blog` | `content:write` + `documents` |
| `PUT /api/admin/blog-media` | `content:write` |

A post is `{id, slug, createdAt, updatedAt, firstPublishedAt?, draft, published?,
source, thread}`. A `draft` is `{title, description, markdown, category, tags,
series?, part?, cover?: {mediaId, alt}, seoTitle?}`. The public sees only
`published`, the rendered copy taken at the last publish.

#### Reading: `GET /api/admin/blog`

| Query | Reply |
| --- | --- |
| none | `{ok, posts}`: rows of `{id, slug, title, category, tags, createdAt, updatedAt, firstPublishedAt?, live, pending, views}`, latest edit first. `pending` means saved since the last publish |
| `?id=` | `{ok, post, views, coverUrl?}`, the post whole. `404` if unknown |
| `?images=1` | `{ok, sources: [{id: "gemini"\|"local", reason?}]}`. A `reason` means it cannot be used |

#### Writing: `PUT /api/admin/blog`

| Query | Body | Does | Reply |
| --- | --- | --- | --- |
| none | `{slug, draft?, source?, thread?}` | Creates a draft | `{ok, post}` |
| none | `{id, slug?, draft?, source?, thread?}` | Saves. `draft` is merged over the stored one, so send only what changed | `{ok, post}` |
| `?publish=1` | `{id, ...}` | Saves, then publishes. Needs title, description and markdown | `{ok, post, revalidated, failed?}` |
| `?publish=1` | `{id, unpublish: true}` | Takes it down, keeps the draft | `{ok, post, revalidated, failed?}` |
| `?preview=1` | `{markdown}` | Renders as publishing would, stores nothing | `{ok, html}` |

A slug is lowercase letters, digits and single hyphens, 80 characters at most,
unique, and fixed once the post has been published. A broken rule is a `400`
with the reason; an unknown `id` is a `404`. `revalidated` is `true` only when
every cached page confirmed the refresh. `false` is not an error: the pages
catch up within the hour.

#### Models: `POST /api/admin/blog`

None of these saves a draft or publishes. All share the `generate` rate limit.

| `action` | Body | Reply |
| --- | --- | --- |
| `plan` | `{topic, kind?}`, `kind` is `article` (default) or `tutorial` | `{ok, plan: {title, slug, description, category, tags, outline}}` |
| `draft` | `{kind?, topic?, material?, links?, plan?}`, at least one of the last four. `links` is one string, whitespace separated, five addresses at most | `{ok, draft: {title, slug, description, seoTitle, category, tags, markdown}, failed: [{url, error}], source}` |
| `revise` | `{id?, kind?, draft: {title, description, markdown, category, tags, seoTitle}, instruction}` | `{ok, draft, reply, entries}`. With `id`, the exchange is appended to the post's `thread` |
| `image` | `{source: "gemini"\|"local", prompt}` | `{ok, dataUrl}`, stored nowhere. Upload it to keep it |

Errors: `400` for a bad request, `404` for an unknown `id`, `422` when no link
could be read and nothing else was given, `502` when the model or image service
fails, `503` when no model is configured.

#### Deleting: `DELETE /api/admin/blog?id=`

`{ok, deleted: true}`, with `revalidated` (and `failed?`) if the post was live.
`404` if unknown. There is no undo.

#### Images: `PUT /api/admin/blog-media`

`{data: <base64>, source?}`, `source` one of `upload` (default), `card`,
`gemini`, `local`. PNG, JPEG and WebP only, judged by the bytes. Replies
`{ok, media: {id, type, width, height, createdAt, source, size, url}}`. The `id`
is the SHA-256 of the bytes, so sending an image twice stores it once. `url`
(`/media/<id>.<ext>`) is public and cached for good. The route stores what it is
given: resizing and stripping camera data happen in the dashboard, so do both
yourself first. There is no list or delete.

### Overview — `/api/admin/overview`

**`GET`** → the dashboard's whole summary in one response: token and access
activity, record completeness, content counts, an SEO audit of the live site, and
a `health` array of checks with `ok`/`warn`/`fail` status, and `pace`:
`{sentThisWeek, target, ghosted}`. The week starts Monday 00:00 UTC, the target
is 15, and an application is ghosted when it is still `applied` 21 days after
`appliedAt`. Good first call for "what state is this site in".

### Fixes — `/api/admin/fix`

**`POST`** with `{"action": "publish"}` to trigger a rebuild, or
`{"action":"seo-meta"}` to have the model rewrite the SEO title and description.
Any other action is a `400`. `publish` deploys — same caution as `?publish=1`.

### Access links — `/api/admin/tokens`

**`GET`** lists them (hashes never returned). **`POST`** issues one from
`{label, scopes, organisation?, expiresInDays?, maxViews?, note?, recipientEmail?,
requireEmail?}`; `label` and at least one scope are required. `scopes` takes the
ids the `GET` returns, or the single wildcard `["*"]` — every section of the
record, including sections the profile declares later, so a long-lived link does
not silently narrow when the record grows. The wildcard is stored as itself;
what the recipient's page and the owner's notification see is the expanded list.

The response's `token` is the **only** time the secret is readable — it is stored
hashed and cannot be recovered. Do not issue links casually, and do not write one
into a file or a transcript.

**`PATCH`** with `{id}` revokes; **`DELETE`** with `{id}` removes the record
entirely.

### Agent tokens — `/api/admin/agents`

**Password only.** Absent from the scope table, so every agent token is refused
here with a 403 no matter what it holds — a credential that could mint
credentials is not a limited one.

**`GET`** → `{ok, tokens, scopes, log, defaultTtlDays, standingTtlDays, maxTtlDays}`.
Hashes are never returned; each token carries `standing` as a boolean; `log` is the
agent audit trail, newest first.

**`POST`** issues one from `{label, scopes, expiresInDays?, standing?, replaceLabel?, replaceId?, note?}`.
`label` and at least one scope are required; `["*"]` grants every scope, present
and future (see **Scopes** above). `expiresInDays` is clamped to `maxTtlDays`
rather than rejected, and the response says so with `clamped: true`. Left blank it
is `defaultTtlDays`, or `standingTtlDays` (the maximum) for a standing token.

- `standing: true` marks the token standing: no 180 day ceiling, and its lapsed
  record is kept 30 days instead of 7. Only a real `true` counts, and only this
  route can set it, which an agent token cannot reach.
- `replaceLabel: true` revokes every other live token whose label is exactly this
  one, after the new token is stored. The response says how many with
  `replaced: <n>`. Off unless asked for: without it, two tokens may share a label.
- `replaceId: <id>` revokes just that token, after the new one is stored. It is
  what `pnpm agent-token` sends, so two checkouts that both call their token
  `claude` do not revoke each other.

All are opt-in, so a body without them issues what it always did.

The response's `token` is the **only** time the secret is readable. Put it in the
agent's environment; never in a file that gets committed or a transcript that
gets pasted.

**`PATCH`** with `{id}` revokes — effective on that token's next request, because
revocation is re-read per call rather than baked into a signed blob.
`{id, action: "refresh"}` restarts the token's clock to its issued lifetime
without changing the secret (the dashboard's **Refresh** button); it works on an
expired token for a week after it lapses (a month for a standing one), never on a
revoked one, and is password-only like the rest of this route. **`DELETE`**
with `{id}` removes the record; revoking is usually what you want, since a
deleted record leaves the audit log with nothing to name.

### Who am I: `/api/admin/whoami`

**`GET`** → `{ok, kind, id?, label?, scopes, standing, status, expiresAt, daysLeft}`.
What the credential on the request is, and nothing about any other.

- `kind` is `agent` or `session`. A session has no `label` or `id`, `scopes` is
  `["*"]`, and `daysLeft` is `0` for the eight hours it lasts; read `expiresAt`.
- `scopes` is what the token holds, as stored, so a wildcard token reads `["*"]`.
- `standing`, `expiresAt` and `daysLeft` (whole days, rounded) are as the dashboard
  shows them. A use slides the expiry out, and this call is a use.
- `id` is the key the dashboard's edit route takes, so a program that needs more
  scopes can name which token to widen.
- `status` is always `active`. A token that is revoked, expired or unknown gets the
  same `401` every route gives, so this cannot be used to ask whether some other
  secret is real. The secret and its hash are never in the answer.

It asks for **no scope**: any live agent token or dashboard session may call it,
whatever it holds, with no CSRF token and the same per-token rate limit as every
other call. It is the one admin route the scope table lists with an empty list,
and the call is written to the agent log like any other. `pnpm agent-token` asks
it before it asks for a password.

### Audit log — `/api/admin/log`

**`GET`** → `{ok, entries, persistent}`. Newest first: who opened which link,
when, from where, and whether it was granted. This is the *access-link* log;
agent-token activity is in the `agents` response above.

### Applications — `/api/admin/applications`

**`GET`** lists them, each whole: advert, CV and letter included. `?view=rows`
lists them without `cv`, `letter` and `jobAd`, with `hasCv` and `hasLetter` saying
whether each document exists. `?id=<id>` returns one whole as `{ok, application}`,
or `404`. **`PUT`** with `{application}` upserts by `id`.
**`DELETE`** with `{id}` removes one.

### Applying by hand: `/api/admin/apply`

Supplies the Apply panel on `/dashboard/cv/[id]#apply`. The owner submits the
form themselves, so this route holds what the form asks for and nothing that
touches the form. An agent token needs `jobs` + `private:read`: the standard
answers come from the private record.

**`GET ?id=<applicationId>`** → `{ok, url, questions, standard, answers}`.
`questions` are fetched live from the advert and never stored, because a form
changes under you. Only Greenhouse publishes its questions, so any other host
answers `[]` and the panel falls back to `standard`: the answers the record
already holds (name, email, phone, notice period and so on), each with a copy
button. `answers` are the drafts kept on the application row.

**`POST`** with `{id}` drafts answers to the free-text questions with the model
and stores them on the row as `answers`, each stamped `draftedAt`. It shares the
`generate` rate-limit bucket and answers `503` with no model configured, `422`
when the advert has no free-text questions, and `404` for an unknown row. The
draft is written from the record under the same no-dash and no-unsupported-claim
rules as a CV, and it is a draft: the owner reads it before pasting it.

### Sponsors: `/api/admin/sponsors`

**`POST`**, no body, matches every inbox employer against the Home Office
register of licensed sponsors and writes `sponsor` on the rows
→ `{ok, employers, yes, unknown}`. Needs `jobs`.

The register is an 11 MB CSV, downloaded for the request and dropped, never
stored, because it changes weekly. Board names are not legal names ("Globex" is
"Globex Bank Ltd"), so a match is the name with corporate suffixes stripped,
exactly or as a whole-word prefix of at least four characters.

**The verdict is `yes` or `unknown`, never `no`.** A single match is `yes`;
several candidates, or none, is `unknown`. The register lists legal names, and
some employers are on it under names no board uses, so a `no` would hide a
viable sponsor behind the inbox's default filter. A `yes` carries its own
caveat: licensed does not mean willing to sponsor this role.

### Rechecking adverts: `/api/admin/recheck`

**`POST`**, no body, asks each inbox advert and each `draft` or `hold`
application whether its advert is still open, and writes `closedAt` on the ones
that are not → `{ok, checked, closed, remaining}`. Needs `jobs`.

Greenhouse, Lever and LinkedIn are asked at their own cheap endpoints; any other
host is asked at the advert's own URL. **Closed means one of three things**: a
404; a 200 whose body says "No longer accepting applications"; or a 410 from a
plain page. Anything else, a 403, a 429, a 5xx or a failed fetch, says nothing
about the advert and leaves the row exactly as it was. A soft "this job has
expired" on a 200 from an unknown host is not read.

A row checked in the last 24 hours is skipped, so the board can fire this on
every load. A call has a 40 second budget, and `remaining` is what it did not
reach, so a large inbox wants more than one call. `pnpm recheck` loops until a
round checks nothing.

### Backup — `/api/admin/backup`

**`GET`** exports an envelope; `?parts=` selects sections out of `private`,
`content`, `tokens`, `log`, `applications`, `posts` and `media`. With no
`parts` it is everything except `media`, which has to be asked for by name.
**`POST`** restores one, with `?mode=merge` (default) or `?mode=replace`, and
`?dryRun=1` to report what would change without writing.

`posts` carries each blog post with its view count, and is left out where there
are none. `media` carries the blog images as base64; Vercel's 4.5 MB limit on a
request or reply means a large one has to go through a local server. Restoring
either adds and overwrites, never deletes, whatever the mode. A post whose slug
another post holds is listed in `report.posts.skipped`, and a view count is
never lowered. A build that does not know a section ignores it.

Run a restore with `dryRun=1` first. `mode=replace` overwrites the live records.

### Email preview — `/api/admin/email-preview`

**`GET`** renders the outbound mail templates. Read-only.

### Public routes

`/api/open`, `/api/verify` and `/api/access` serve recipients of an access link
and take a link code, not a session. `/api/cron/backup` wants
`Authorization: Bearer $CRON_SECRET` and mails an export of everything but `media`. Leave it alone.

## Editing content: the shape of it

Read whole, edit one path, write whole, then check.

```bash
BASE=http://localhost:4333
COOKIE="__Host-pf_session=<token>"
CSRF=$(curl -s $BASE/api/auth/session -H "Cookie: $COOKIE" | node -pe 'JSON.parse(require("fs").readFileSync(0)).csrf')

# 1. Read, keeping the document intact on disk.
curl -s $BASE/api/admin/content -H "Cookie: $COOKIE" \
  | node -e 'const fs=require("fs");
    fs.writeFileSync("content.json", JSON.stringify(JSON.parse(fs.readFileSync(0,"utf8")).content, null, 2));'

# 2. Look at exactly what you are about to change, and at its shape.
node -pe 'JSON.parse(require("fs").readFileSync("content.json","utf8")).profile.summary'

# 3. Edit that one path, leaving everything else untouched.
node -e 'const fs=require("fs");
  const c = JSON.parse(fs.readFileSync("content.json","utf8"));
  c.profile.summary = "…the rewritten sentence…";
  fs.writeFileSync("content.json", JSON.stringify(c, null, 2));'

# 4. Write it back. No ?publish=1 — the change is saved, not deployed.
node -e 'const fs=require("fs");
  process.stdout.write(JSON.stringify({ content: JSON.parse(fs.readFileSync("content.json","utf8")) }));' \
| curl -s -X PUT $BASE/api/admin/content \
    -H "Cookie: $COOKIE" -H "X-CSRF-Token: $CSRF" \
    -H 'Content-Type: application/json' --data-binary @-
# {"ok":true,"saved":true,"published":false}

# 5. Read the one path back.
curl -s $BASE/api/admin/content -H "Cookie: $COOKIE" \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).content.profile.summary'
```

Rules that follow from the design rather than from taste:

- **Never hand-assemble the payload.** `PUT` replaces the document, so a field
  you forgot to include is a field you deleted. Always round-trip the `GET`.
- **Check the shape of a translatable field before writing it.** An object means
  a locale map; write an object back.
- **Saving is not publishing.** Confirm before adding `?publish=1` or posting the
  `publish` fix — it deploys.
- **Verify by reading back**, not by assuming the `200` meant what you intended.

## Where the data actually lives

`records.ts` picks the store: MongoDB when `DATABASE_URI` (or `MONGODB_URI`) is
set, otherwise a JSON file under `.data/` for local development. On Vercel
with no `DATABASE_URI` set, `getStore()` throws rather than falling back to
the file store, whose writes would not survive between invocations anyway.

On MongoDB the two records are Mongoose documents validated against the
profile's own model on every write — `src/models/content.ts` composed with the
site's `src/profile/data/model.ts` — so a write refused by the schema comes back
as an error rather than as a document that renders `undefined`. The API contract
above is the same either way.
