# Page Relay

A browser extension that reads the page you are on and POSTs it to a server you
control. The server decides what the page is *for*.

It opens as a **side panel**, beside the page rather than over it, with your
server's assistant in it. That is the point of the panel: asking "what does this
advert want?" from the dashboard means leaving the advert, and a popup closes
the moment you click the page it is about.

The first use — and the reason this exists — is reading a LinkedIn profile into
a portfolio record so the CV tailoring has more to work with. Nothing in the
extension knows that. It sends `{ source, url, data }` and stops.

## Before you install

- It can see the address and title of every open tab.
- Pairing turns remote control on, once you accept Chrome's prompt. With the
  server as this template ships it, your server can then open and read pages on
  `linkedin.com`, signed in as you, for as long as Chrome runs, whether or not
  the panel is open.
- Listing a host covers the whole site and all its subdomains. `*` means every
  https site, your bank and your webmail included.
- On a host in the click and type list it can submit forms and send messages.
  Only the chat screens (this panel and the dashboard's assistant) show you an
  approval card first. The extension itself never asks, so a command queued any
  other way runs as it arrives.
- The refusal to type passwords, card numbers and one-time codes goes by a
  field's type and names, not its visible label. It is not a guarantee, and it
  does not cover clicking or pressing keys.
- Switching screenshots on gives the extension Chrome's access to every site.
- Page text, form values, screenshots and your contact details can reach your
  server, its database and your model provider.
- The pairing secret and both keys sit unencrypted in your Chrome profile.
- Removing a host from a list does not withdraw Chrome's permission for it. Do
  that on the extension's Details page in `chrome://extensions`, or remove the
  extension.
- Check the terms of every site you list. Some forbid automated browsing.

## What it sends

```json
{
  "source": "linkedin",
  "url": "https://www.linkedin.com/in/someone",
  "data": { "name": "…", "headline": "…", "experience": [], "rawText": "…" }
}
```

`data` is whatever the matching scraper returned. Its shape is per-source and
deliberately unvalidated on the server — see the note at the top of
`portfolio-core/src/models/imports.ts`.

## Install

1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked**, and pick this folder.
3. In your dashboard's **Browsers** tab, press **Connect a browser**, name it,
   and copy the pairing code it shows.
4. Click the extension — the side panel opens — and paste the code into
   **Connect this browser**.

Needs Chrome 116 or later.

That is the whole of setup. The code carries the server's address; the extension
exchanges it for the ingest key, the command key and the list of sites the
dashboard may read, and Chrome asks you to approve those sites by name.

The code is shown once. It is worth both API keys and the panel's assistant,
which reads your contact answers, so treat it as a password. If you lose track
of it, unpair that browser from the same panel, change both keys and mint
another.

### It stays set up

The extension keeps the pairing, not the keys. When a key stops working it
exchanges the pairing for the current one and retries, so **rotating
`INGEST_API_KEY` or `COMMAND_API_KEY` is a redeploy and nothing else** — no tour
of every laptop. It also checks in every five minutes while remote control is
on, which is what the dashboard's Connected/Asleep readout is reading.

### The server half, once per deployment

Both keys are generated with `pnpm gen-secret` in the site's directory and set in
the site's `.env` (locally) and in the Vercel project (in production). They must
be different values and at least 32 characters; pairing refuses outright if they
are missing, short, or the same, rather than handing a browser half a setup.

## Use

Open a page and click the extension. The panel opens beside it and stays open
while you browse.

Ask it something, or press the **gear** in the header and then **Relay this
page**. Everything the extension is configured with lives behind that gear.

Nothing runs on a page until you ask for it or, with remote control on, a
command is queued for a host on your lists. There are no content scripts and no
site host permissions in the manifest: `activeTab` grants access to one tab, on
a click, and it lapses. A tool that quietly read every page you visited would be
a very different thing.

## The assistant in the panel

The panel talks to `POST /api/admin/chat` on your own server — the same route
the dashboard's Assistant panel uses, and the same model, tools and rules. This
extension holds no API key for a model and makes no decision about one.

It signs in with the device secret this browser was paired with, not your
dashboard password, so the server gives it a **narrower assistant**:

- It reads the public content, the job inbox, saved applications and captures.
- It also reads your contact answers, so that it can fill in a form: everything
  in the record's contact section except date of birth and nationality. That
  includes your name, phone, email, address, work authorisation, notice period
  and salary expectation. Each such read is written to the access log against
  this pairing.
- It cannot read the rest of the private record, your access tokens or the
  access log. Those stay behind the password.
- It can score an advert against your record with `check_fit` — see below.
- It cannot propose an edit or a deletion at all. Those go through routes a
  device secret cannot reach, so the card would be a button that could not work.
  Ask in the dashboard instead.
- It **can** read the page you are looking at, scroll it, take a picture of it
  when the answer is in how it looks rather than what it says, and — with your
  approval each time — click, type, choose an option and press Enter on it.
  Through the same command queue and the same two allowlists as everything
  below: remote control has to be on, and the host has to be listed.
- Hovering a step in an approval card **outlines that element in the page
  itself**. Approving a list of selectors is not something anyone can do by
  reading it; approving a box drawn round the Apply button is.

### Is this advert worth applying to

Ask it. The assistant reads the advert on screen, then runs `check_fit`, which
measures the advert's own vocabulary against everything the record says about
you and hands back a score out of 100, the terms your record covers and the
terms it does not.

That check runs **on the server**, against the private record as well as the
public one. The arithmetic happens where the record lives and only the verdict
comes back, and every term in that verdict is a word out of the advert you were
already looking at.

It costs nothing and calls no model, so it is worth running before the advert
gets a summary rather than after. The longer, reasoned assessment — the one
that reads requirements rather than words — is still the dashboard's, on the
job row.

### Standing instructions

Settings has a box for what the assistant should always do. It is sent with
every question from this browser and read as part of its instructions:

> Check the fit before summarising an advert. Keep answers short.

It sets tone, priorities and what to look at first. It cannot widen anything:
what the assistant may read, what it may propose, and what this browser will do
to a page are decided by the server and by the two host lists below, and none of
them reads this box. An instruction asking for more of any of them is one the
assistant will tell you it cannot carry out.

It lives in this browser, so a second paired browser can carry different ones,
and clearing the box turns it off. Two thousand characters, which is the same
limit the server truncates at. The dashboard's Assistant panel has its own box
under the message field, kept the same way and separately — the two surfaces are
used for different things, and one instruction rarely suits both.

### Pointing at something

Press the crosshair beside the message box, or **Alt+Shift+S** on the page
itself, then click what you mean. The element under the cursor is outlined and
its selector shown; **Esc** cancels.

What comes back rides along with your next question and is then dropped — it is
in the transcript by then, so later turns can still refer to it without paying
for it again.

- **A region** gives its text, plus a selector for every input and button inside
  it. That second half is what makes acting easy: the assistant already has the
  selector for Apply, so it can propose clicking it.
- **A field** gives its label, type and current value — unless it looks like a
  password, a card number or a one-time code, in which case the value is
  withheld and the assistant is told why. It is the same rule that stops the
  extension typing into those fields, applied to reading them.
- **A button or link** gives its text and where it goes.

The click is swallowed: picking Apply does not apply for the job.

Two things it does not do. It cannot see inside an iframe or a shadow root — it
picks what `elementFromPoint` gives it. And selectors are built from ids,
`name`s and plain-looking classes, skipping anything that looks generated, so
they survive a reload but not necessarily a redesign.

The panel's button reads the tab through `activeTab`, which Chrome grants for
the tab you clicked the toolbar button on and which lapses. **Alt+Shift+S is the
reliable one** — a keyboard command grants `activeTab` outright, so it works on
any page. Listing a host under Settings makes both work there permanently.

**Answer about the tab I am on** points the queue at your active tab, which is
what makes "read this advert" work without switching anything. Reading, clicking
and typing then happen in the tab in front of you; opening a page does not — the
assistant gets its own background tab for that rather than steering yours away
from what you were reading. Untick it to leave the assistant on its own tab.
Pressing **Run these steps** does not move the queue to whichever tab is in front
by then.

### Conversations

The list button in the header holds your earlier conversations, newest first;
clicking one reopens it, and the panel comes back on whichever you had open.
**New chat** puts the current one away rather than throwing it out, so nothing
is lost by pressing it. Each conversation keeps its last 20 turns, which is what
the server reads anyway, and the server keeps 30 conversations for each paired
browser.

They are stored in your server's database, not in `chrome.storage.local`, so
the panel needs `DATABASE_URI` to be set there. A paired browser sees only its
own. A transcript can quote a page the assistant read or your contact answers,
which is why every row in the list has a delete and there is a **Clear all**
underneath them. Disconnecting or unpairing deletes none of them, so clear them
first. The panel sends them only to your own server, which passes the
conversation on to the model provider you configured.

## Remote control

The dashboard's Assistant panel, and the panel here, can drive this browser:
open a page, read it,
and — with your approval each time — click and type on it. It works by polling,
because a server cannot reach into a browser. There is no inbound port, no
tunnel and no webhook.

Pairing switches it on and fills it in: the command key, the hosts it may open
and read, and Chrome's permission for those hosts, which you approve. It never
fills in the hosts it may click and type on.

While it is on, the panel shows what it is allowed to do and the last 50 things
it did, and the dashboard shows the same lists from the other side.

### The two lists

| List | Verbs it governs | Default |
|---|---|---|
| Hosts it may open and read | `navigate`, `read`, `extract`, `scroll`, `waitFor`, `back`, `shot` | empty — nothing runs |
| Hosts it may click and type on | `click`, `type`, `select`, `press` | empty — nothing acts |

They are separate on purpose. Reading a page you may already read is
recoverable. Clicking is how an application gets submitted, a message sent, an
offer accepted. A host you are happy to have read is not thereby a host you are
happy to have acted upon, and one list would have made adding a site to be read
silently grant the other.

`press` is on the acting list and belongs there: Enter in a search box IS the
submission, and a great many forms have no button to click instead. It accepts
Enter, Tab, Escape and the two arrows and nothing else — a synthetic
Ctrl+something in a logged-in tab is not a capability this queue offers.
`scroll`, `waitFor` and `shot` are on the reading list, because nothing on a
page is submitted by being scrolled to, waited for or photographed.

The lists live here, in `chrome.storage.local`. The browser reports a copy to
your server for the dashboard to show, and nothing on the server can change
them.

### What is refused regardless

Typing into a password, payment-card or one-time-code field. The check runs in
the page against the field's own `type`, `name`, `id`, `autocomplete`,
`aria-label` and `placeholder`, so a field named something else gets through. No
host list, no setting and no approval turns it off. It covers `type`, the typing
`select` does to filter a list, and the values that `read` and the picker report.
Choosing a file is refused as well.

### Refs, not guessed selectors

`read` hands back every input, button and link on the page with an address of
its own — `@r7` — and a step naming `@r7` gets exactly the element that was
listed, because the list is kept on the page.

This replaced the model writing CSS selectors, which is a guess reconstructed
from a description, and on a modern site usually a guess about a generated class
name that changes on the next deploy. "Nothing on the page matches" was by a
distance the most common failure here, and nearly every instance of it was that.

Selectors still work and have to: the picker produces one, and a ref does not
survive a reload. A target starting with `@` is a ref; anything else goes to
`querySelector`. A ref into a page that has moved on is refused by name, so the
answer is "read it again" rather than a click on whatever is there now.

### Speed

The queue is **long-polled**: the browser asks for work and the server holds the
request open for up to twenty seconds rather than answering "nothing" straight
away. A command reaches the browser within about a quarter of a second of being
queued.

That is the whole of what used to make the assistant feel remote from the
browser it was driving. Before it, the extension polled on Chrome's 30-second
alarm floor, bursting to a request every 1.5 seconds once it found work — so the
first command of a turn waited up to a second and a half if a burst was already
running and up to thirty if it was not, against a model round trip of about two.

It also costs less, not more: one held request per twenty seconds against
thirteen polls in the same window. The alarm survives as the thing that starts a
session after a long idle, and the burst loop as the fallback for a held request
that something in the middle dropped.

## Icons

`icons/*.png` are generated. Edit the `MARK` in `make-icons.mjs` and re-run it:

```bash
node make-icons.mjs
```

It borrows `sharp` from `portfolio-core`, so there is nothing to install.

## Adding a source

Two steps, no build:

1. Write `scrapers/<name>.js`. It is injected into the page and its **last
   expression is the payload**, so the whole file is one IIFE that returns an
   object. Copy `scrapers/page.js` as a starting point.
2. Add a line to `SCRAPERS` in `match.js`:

   ```js
   { match: 'example.com', source: 'example', file: 'scrapers/example.js' }
   ```

Any host with no entry falls through to `scrapers/page.js`, which takes the
page's readable text and standard metadata. That means the extension is useful
on an arbitrary page — a job advert, a company profile — without writing
anything.

Reload the extension in `chrome://extensions` to pick up changes.

## Checks

```bash
node test-match.mjs
```

Covers the decisions worth getting right, all of which fail silently rather than
loudly: which scraper a URL gets (a lookalike host must not be labelled
`linkedin`), whether a server URL is safe to send a key to (plain http is
refused off-localhost, because the key travels in an `Authorization` header),
which hosts the allowlist actually admits (`evil-linkedin.com` must not pass
because `linkedin.com` is listed), which fields `type` refuses — asserted in
both directions, because a rule that also blocks the name and email fields is a
rule nobody keeps switched on — and how the panel frames the assistant's stream,
where a half-received event must be held back rather than parsed as a whole
one.

The server half is checked separately, from the site's directory:

```bash
pnpm test:commands
```

```bash
pnpm test:pair
```

`test:pair` covers the pairing route: that no agent token reaches it at any
scope, that a revoked pairing stops exchanging on the very next call, that a
server missing a key (or holding the same value for both) refuses to pair rather
than handing over half a setup, and that the string the server mints is one this
extension's `parsePairing` actually accepts — a seam with no shared code on
either side of it.

## Notes on the keys

- The pairing, the keys, the lists and the activity list live in
  `chrome.storage.local`, which is plain text on disk. Anything with access to
  your Chrome profile directory can read the pairing and both keys.
- The **ingest key** only grants write. `POST /api/admin/ingest` accepts it; the
  `GET` and `DELETE` on the same route do not, and need a dashboard session. A
  leak does not let anyone read your record. It does let them add junk captures,
  and because a captured advert also goes into the Jobs inbox, overwrite rows
  there or push old ones out. A capture flagged as applied also marks a matching
  draft application applied.
- The **command key** is the expensive one. Its holder can take queued commands
  before your browser does, reading them, text to be typed included, and can
  report forged results, which the assistant reads as your browser's. It cannot
  queue a command. The two keys are separate values so they fail independently,
  and pairing refuses to hand over a setup where they are the same.
- The **pairing** exchanges for both, and signs the panel in to the assistant,
  which reads your contact answers and drives the browser. What it buys over
  pasting the raw keys into every browser is revocation: one click unpairs one
  laptop, and it bites on that browser's next exchange.
- **A lost device means unpair it and change both keys.** Unpairing does not
  invalidate the copies of the keys it already holds.
- Rotate the keys by changing them on the server. Every browser still paired
  picks the new values up by itself, on its next 401.

## Firefox

Not supported yet. MV3 is close to portable, but `chrome.permissions.request`
from a popup and the `executeScript` return value both differ enough to need
testing rather than assuming.

## LinkedIn, honestly

Scraping LinkedIn is against their terms of service, even for your own profile.
This reads one page, only when you click, and sends it only to your own server —
but that is a judgement about risk, not a claim that it is permitted. Their
sanctioned route is **Settings → Data privacy → Get a copy of your data**.

The scraper is also brittle by nature: LinkedIn's class names are generated and
change without notice. `scrapers/linkedin.js` therefore always includes
`rawText`, the visible text of the page, so a capture stays useful to a language
model even when every structured selector has rotted.

## Server-driven browsing

The server can queue work for this browser to do: open a page and read it back,
and on the second list, click and type. It is off until you pair this browser or
set it up by hand, and pairing switches it on.

### Setup

Pairing (above) does it. The pairing exchange returns the command key and a
proposed read list, the panel asks Chrome to grant those hosts, and the queue
arms itself once you approve them.

The extension then holds a request open at the queue and runs whatever arrives.

The proposal is exactly that. A `*` or a bare suffix in it is dropped, and
nothing in it reaches the click and type list, which pairing empties. Narrow the
read list in Settings whenever you like: the lists live in this browser and the
automatic refresh deliberately never overwrites them. Pairing again replaces
them.

### The allowlist is the security model

The server may queue a `navigate` to any URL it likes. What decides whether this
browser obeys is the host list stored locally. **Nothing on the server can widen
it.**

### Asking for a host it has not been given

A command for a host not on the list it needs still fails. It now also
**asks**: the panel raises a card naming the host and what was wanted (reading,
or reading and acting) with **Allow** and **Deny** under it. Allow raises
Chrome's own permission prompt first, and only once that is granted does the
host join the read list, and the click and type list too if the card asked for
that. Deny drops the request. A host with no dot (other than `localhost`) or
containing `*` is refused without a card.

Nothing is retried behind you, and the direction is unchanged: the server can
ASK for a host, and only a click in this browser grants one.

Twelve pending requests at most, so a server queueing junk cannot fill this
browser's storage with hosts nobody will approve.

That asymmetry is the point. Assume that whatever fills the queue is
compromised one day: your server, your dashboard password or a paired browser's
secret. Without a local allowlist it could point this browser at your mail, your
bank or an internal admin panel and read the rendered page back *using your
cookies*. With one, it gets the hosts you listed: it can read them, and on the
second list it can act on them without asking.

An empty read list runs nothing. The panel refuses to arm the switch without at
least one host.

### What the queue cannot do

No verb runs code the server sends, chooses a file to upload, or reads a page off
a host you did not list. The host is checked when a command is taken up and
again inside the page just before it is read or acted on, so a page that
redirects itself off your list in between is left alone. What a site's own
reader or a screenshot brought back is thrown away if the page has meanwhile
moved somewhere it may not be read, and `back` checks where it landed.

The acting verbs (`click`, `type`, `select`, `press`) exist, and are fenced
rather than absent: they need a host on the second list, which starts empty;
the chat screens ask you to approve a sequence before queueing it; and `type`
refuses a field named like a credential whatever the list says.

Queuing a command directly needs the **dashboard password**, and no agent token
reaches that route at any scope. The assistant queues commands too, for the
dashboard and for any paired browser, so a pairing secret is worth guarding as
closely.

### LinkedIn, again

**Pairing puts `linkedin.com` on the read-list by default.** Reading job adverts
is what the queue is for, and a pairing that granted nothing would need a second
setup step before it did anything — which is the step this was all built to
remove. It is a real trade rather than a free one, and it is worth knowing you
are making it.

Automated multi-page browsing of a logged-in LinkedIn session is precisely the
pattern their anti-bot systems exist to catch, and it is your real account on
the line. One-click relaying of a page you are already looking at is a much
easier thing to defend than a server walking your session through pages on a
timer.

If you want the cautious split, take `linkedin.com` out of **hosts it may open
and read** in Settings after pairing and relay by hand with `Alt+Shift+R`.
Manual relay never consults that list (`activeTab` covers it), so removing the
host costs you nothing on the path you were going to use anyway. The refresh
only ever rewrites keys, never lists: it comes back only if you pair again or
press Allow on a card asking for it.
