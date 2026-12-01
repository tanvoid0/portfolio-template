/** The employer boards this app can read: one adapter per host, one filter shared by all, and the registry. */

import { atsRef, coerceJob, employerFromToken, employerName, reachable } from './advert';
import { str } from './text';
import type { JobDetail } from './types';

/**
 * Undoes an escaping. Not an entity table.
 *
 * A source that JSON-encodes its HTML escaped hands over `&lt;p&gt;` where it
 * means `<p>`. This turns that back into markup so `toPlainText` has something
 * to work with; every remaining entity is that function's job, which it already
 * does once the tags are real. `&amp;` goes last, or `&amp;lt;` — a literal
 * "&lt;" the advert meant to show a reader — would decode twice into a tag.
 */
const unescapeMarkup = (value: string): string =>
  value
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');

/**
 * The blurb every advert on a board opens and closes with.
 *
 * Greenhouse boards carry an intro and a conclusion configured once for the
 * whole board, and every advert is served with both wrapped around it. On the
 * board measured that was **1,482 characters of intro and 3,707 of conclusion
 * against 9,650 total — 54% of every advert, identical on all 219 of them.**
 *
 * Two things go wrong if it is kept. The inbox row shows the first 400
 * characters of the advert, so every row from one employer looks the same:
 * across those 219 adverts there was exactly **one** distinct opening. And the
 * blurb is what `advertTerms` then weighs, which is the same failure `STOP`
 * was widened to fix from the other end — company vocabulary crowding out the
 * stack the advert actually names.
 *
 * Neither block nests a `<div>` on the board measured, and nothing follows the
 * conclusion on any of the 219, so the lazy non-greedy match is the right one.
 * A board that nests would leave some boilerplate behind, which is the old
 * behaviour and not a regression.
 */
const stripBoardBlurb = (html: string): string =>
  html
    .replace(/<div class="content-intro">[\s\S]*?<\/div>/gi, '')
    .replace(/<div class="content-conclusion">[\s\S]*?<\/div>/gi, '');

/**
 * `FullTime` as a person writes it: `Full-time`.
 *
 * Ashby's employment types are enum names. They are printed on the inbox row
 * and copied onto the application, where they sit beside Greenhouse's
 * `Full-time` and Lever's `Full time` — three spellings of one fact.
 */
const spaceCase = (value: string): string =>
  value
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/^(.)/, (c) => c.toUpperCase());

/**
 * A Greenhouse board, as rows for the inbox.
 *
 * The one source wired in, and chosen for what it costs: the public board
 * endpoint takes no key, no account and no agreement — it is the same data a
 * company's own careers page fetches. It answers "what is this employer
 * hiring for", which is a question worth asking. There is still no board of
 * our own and no market-wide search; that needs a paid aggregator and is a
 * different decision, not this function with a longer list.
 *
 * Two things about the payload, both measured against a real board of 219
 * adverts rather than assumed:
 *
 * - **`content` is escaped HTML.** All 219 of them, with not one raw tag
 *   between them. `toPlainText` opens by asking whether it is looking at
 *   markup, finds none, and hands the string straight back — so without the
 *   decode below the advert reaches the inbox reading
 *   `&lt;div class=&quot;content-intro&quot;&gt;`. It is undone here rather
 *   than in `toPlainText`, which is shared with sources that do not
 *   double-escape and with markdown someone typed by hand.
 * - **The advert names its own employer** in `company_name`, so the board
 *   token is only ever an address. Rows say what the employer calls itself.
 *
 * `match` is the whole of the keyword search: case-insensitive substrings over
 * the title and the location, separated by commas, and an advert matching any
 * one of them is kept.
 *
 * Still not a query language. There is no AND, no NOT and no naming of fields,
 * and the alternative to that is not a better query, it is a board. What the
 * comma buys is the one thing a single substring cannot do: one word cannot
 * match two titles for the same job, and the failure is
 * silent — the reply reads as an employer who is not hiring.
 *
 * `places` is the other filter and the one that earns its keep on a global
 * employer. On such a board most adverts can be **somewhere the applicant
 * cannot take a job**. Importing all of them would fill an inbox that holds 200
 * with roles on other continents. @see `reachable` for why an unplaced advert is kept, and
 * `placesFor` for where the list comes from.
 *
 * `elsewhere` is returned rather than quietly discarded: a filter that hides
 * two thirds of a board without saying so is indistinguishable from an employer
 * that is barely hiring.
 */
export interface BoardOptions {
  match?: string;
  places?: string[];
  limit?: number;
}

export interface BoardResult {
  rows: JobDetail[];
  elsewhere: number;
}

/**
 * One advert as far as a board adapter can cheaply tell.
 *
 * `title` and `location` are read eagerly because they are what the two filters
 * ask about, and they are two string reads. `build` is not called until an
 * advert has survived both, because that is where the expensive part lives: the
 * measured Greenhouse board is 3.4MB of escaped HTML across 219 adverts and
 * around ten of them are kept, so unescaping and stripping every one would be
 * two hundred passes over markup nobody is going to read.
 */
interface BoardEntry {
  title: string;
  location: string;
  build: () => Record<string, unknown>;
}

/**
 * The part of importing a board that is the same whichever board it is.
 *
 * Match on the title and the location, count what is out of reach, stop at the
 * cap, and put whatever is left through `coerceJob`. Greenhouse, Lever and
 * Ashby differ only in what their payload calls things, which is the adapter's
 * whole job; none of them gets to have its own idea of what the filters mean.
 */
function collectBoard(
  entries: unknown[],
  { match = '', places = [], limit = 25 }: BoardOptions,
  adapt: (raw: Record<string, unknown>) => BoardEntry | null,
): BoardResult {
  const needles = match
    .toLowerCase()
    .split(',')
    .map((term) => term.trim())
    .filter(Boolean);
  /* A board can carry more adverts than the inbox holds — the one measured has
     219 against a cap of 200 — so an unbounded import would evict everything
     already in there, including rows with a verdict already paid for. */
  const cap = Math.max(1, Math.min(Math.floor(limit) || 25, 50));

  const rows: JobDetail[] = [];
  let elsewhere = 0;

  for (const entry of entries) {
    const found = adapt((entry ?? {}) as Record<string, unknown>);
    if (!found) continue;

    const against = `${found.title} ${found.location}`.toLowerCase();
    if (needles.length && !needles.some((needle) => against.includes(needle))) continue;

    /* Counted before the cap, so the number reported is how much of the board
       is out of reach rather than how much of one page of it was. */
    if (!reachable(found.location, places)) {
      elsewhere++;
      continue;
    }

    if (rows.length >= cap) continue;

    const row = coerceJob(found.build());
    if (row) rows.push(row);
  }

  return { rows, elsewhere };
}

export function jobsFromGreenhouse(raw: unknown, options: BoardOptions = {}, token = ''): BoardResult {
  const jobs = (raw as { jobs?: unknown } | null)?.jobs;
  if (!Array.isArray(jobs)) return { rows: [], elsewhere: 0 };

  return collectBoard(jobs, options, (j) => {
    const title = str(j.title);
    const location = str((j.location as { name?: unknown } | null)?.name);
    const id = j.id === undefined || j.id === null ? '' : String(j.id);

    return {
      title,
      location,
      build: () => ({
        /* Stable and prefixed, so running the same search again updates the rows
           it found last time instead of stacking a second copy of the board. */
        id: id && `greenhouse-${id}`,
        title,
        company: employerName(str(j.company_name)),
        location,
        /* Decode first: the blurb is wrapped in `<div class="content-intro">`,
           which arrives as `&lt;div class=&quot;content-intro&quot;&gt;` and
           matches no markup pattern until it is real tags again. */
        description: stripBoardBlurb(unescapeMarkup(str(j.content))),
        /* An employer with its own careers page (careers.example.com/jobs?gh_jid=)
           gets that as `absolute_url`, and it carries no board token, so nothing
           downstream could ask Greenhouse whether the advert is still open. The
           board address redirects a person to the same page and keeps the token. */
        url:
          token && /^\d+$/.test(id) && !atsRef(str(j.absolute_url))
            ? `https://job-boards.greenhouse.io/${token}/jobs/${id}`
            : j.absolute_url,
        /* When it went up, not when it was last touched: a description edited
           this morning does not make a six-month-old advert fresh. */
        posted: j.first_published ?? j.updated_at,
        expires: j.application_deadline,
      }),
    };
  });
}

/**
 * A Lever board.
 *
 * `https://api.lever.co/v0/postings/{token}?mode=json`, and the same deal as
 * Greenhouse: public, no key, the data the employer's own careers page fetches.
 * It is here because Greenhouse alone was answering a narrower question than
 * the one being asked — a sweep of employer boards finds nothing at all at the
 * ones that happen to use a different hosting company, and that reads as an
 * employer who is not hiring rather than as a board this app cannot see.
 *
 * What differs from Greenhouse, and why each one is handled rather than assumed:
 *
 * - The title is `text`, not `title`.
 * - The location is `categories.location`, and `workplaceType` (`remote`,
 *   `hybrid`, `onsite`) is a separate field. They are joined, because "London"
 *   and "London, remote" are different adverts to somebody deciding whether
 *   they can take the job.
 * - `descriptionPlain` exists and is what its name says, so nothing needs
 *   unescaping. It is preferred over `description`, which is real HTML that
 *   `coerceJob` would only have to strip again.
 * - The employer does not name itself anywhere in the payload. The token is all
 *   there is, so the token is what the rows say, through `employerFromToken`.
 * - `createdAt` is epoch milliseconds, not a date string.
 * - **The advert is in five fields, not one.** `descriptionPlain` is the opening
 *   and the blurb; the responsibilities and the requirements live in `lists`,
 *   and the closing in `additional`. Measured on a live board: a posting whose
 *   `descriptionPlain` ran to 1,489 characters had another 1,198 sitting in two
 *   lists titled "What you will be doing" and "What we are looking for" — which
 *   is to say every requirement the fit assessment exists to read. Importing the
 *   description alone assessed half an advert and never said so.
 */
/**
 * A Lever posting's whole advert, in the order a person reads it.
 *
 * Assembled from the HTML fields rather than the plain ones so that one string
 * of one kind reaches `coerceJob`: `toPlainText` decides what it is looking at
 * by whether it finds markup, and a string that is plain in its first half and
 * tags in its second is a string it has to guess about. The list headings are
 * emitted as headings for the same reason the rest is — "What we are looking
 * for" is the label on the requirements, and a requirement with no label above
 * it reads as a duty.
 */
function leverAdvert(j: Record<string, unknown>): string {
  const lists = Array.isArray(j.lists) ? (j.lists as Record<string, unknown>[]) : [];

  const html = [
    str(j.opening),
    str(j.description) || str(j.descriptionBody),
    ...lists.map((list) => {
      const content = str(list.content);
      return content ? `<h3>${str(list.text)}</h3><ul>${content}</ul>` : '';
    }),
    str(j.additional),
  ]
    .filter(Boolean)
    .join('\n');

  /* The plain fields as a fallback, not as the answer. A posting with no markup
     anywhere is possible and still an advert. */
  return html || [str(j.descriptionPlain), str(j.additionalPlain)].filter(Boolean).join('\n\n');
}

export function jobsFromLever(raw: unknown, token: string, options: BoardOptions = {}): BoardResult {
  if (!Array.isArray(raw)) return { rows: [], elsewhere: 0 };

  const company = employerFromToken(token);

  return collectBoard(raw, options, (j) => {
    const categories = (j.categories ?? {}) as Record<string, unknown>;
    const title = str(j.text);
    const location = [str(categories.location), str(j.workplaceType)].filter(Boolean).join(', ');
    const id = j.id === undefined || j.id === null ? '' : String(j.id);

    return {
      title,
      location,
      build: () => ({
        id: id && `lever-${id}`,
        title,
        company,
        location,
        description: leverAdvert(j),
        contract: str(categories.commitment),
        url: j.hostedUrl ?? j.applyUrl,
        posted: typeof j.createdAt === 'number' ? new Date(j.createdAt).toISOString() : j.createdAt,
      }),
    };
  });
}

/**
 * An Ashby board.
 *
 * `https://api.ashbyhq.com/posting-api/job-board/{token}`, public and keyless
 * like the other two, and here for the same reason: an employer on Ashby was an
 * employer this app could not see at all.
 *
 * `isListed` is the one thing here worth a sentence. Ashby serves postings that
 * are not published on the board — internal, or staged — and importing those is
 * how somebody applies through a link that was never meant to be public.
 */
export function jobsFromAshby(raw: unknown, token: string, options: BoardOptions = {}): BoardResult {
  const jobs = (raw as { jobs?: unknown } | null)?.jobs;
  if (!Array.isArray(jobs)) return { rows: [], elsewhere: 0 };

  const fallback = employerFromToken(token);

  return collectBoard(jobs, options, (j) => {
    if (j.isListed === false) return null;

    const title = str(j.title);
    const location = [str(j.location), j.isRemote ? 'Remote' : ''].filter(Boolean).join(', ');
    const id = j.id === undefined || j.id === null ? '' : String(j.id);

    return {
      title,
      location,
      build: () => ({
        id: id && `ashby-${id}`,
        title,
        company: employerName(str(j.organizationName)) || fallback,
        location,
        description: str(j.descriptionPlain) || str(j.descriptionHtml),
        /* `FullTime` is a machine's spelling and it is printed on the row and on
           the application. */
        contract: spaceCase(str(j.employmentType)),
        url: j.jobUrl ?? j.applyUrl,
        posted: j.publishedAt ?? j.updatedAt,
      }),
    };
  });
}

/**
 * A Workable board.
 *
 * `https://apply.workable.com/api/v1/widget/accounts/{token}?details=true`, the
 * feed the employer's own careers widget reads. Public and keyless like the
 * other three, and the fourth host because an employer on Workable was an
 * employer this app could not see at all.
 *
 * Three things differ, and the first is a trap:
 *
 * - **An account with no public adverts answers 200 with an empty list**, and
 *   so does a spelling that happens to be somebody else's account. Measured:
 *   `globex`, `initech`, `contoso` and `northwind` all answer `{name, jobs: []}`
 *   — only a token that is not an account at all 404s. So a Workable import
 *   reporting nothing is genuinely ambiguous in a way the other three are not,
 *   and the count is the only honest thing to report.
 * - The employer names itself once, at the root, rather than on every advert.
 *   It is passed in rather than read per row.
 * - The location is four fields — `city`, `state`, `country` and
 *   `telecommuting` — and no assembled string. They are joined here, because
 *   "London" and "London, Remote" are different adverts to somebody deciding
 *   whether they can take the job.
 *
 * `requirements` and `benefits` are read where the account splits the advert
 * across them, for the same reason Lever's `lists` are: a requirement the
 * import drops is a requirement the fit assessment never sees. The measured
 * board keeps everything in `description`, so both are usually absent.
 */
export function jobsFromWorkable(raw: unknown, token: string, options: BoardOptions = {}): BoardResult {
  const account = (raw ?? {}) as { name?: unknown; jobs?: unknown };
  if (!Array.isArray(account.jobs)) return { rows: [], elsewhere: 0 };

  const company = employerName(str(account.name)) || employerFromToken(token);

  return collectBoard(account.jobs, options, (j) => {
    const title = str(j.title);
    const location = [str(j.city), str(j.state), str(j.country), j.telecommuting ? 'Remote' : '']
      .filter(Boolean)
      .join(', ');
    const shortcode = str(j.shortcode);

    return {
      title,
      location,
      build: () => ({
        id: shortcode && `workable-${shortcode}`,
        title,
        company,
        location,
        description: [str(j.description), str(j.requirements), str(j.benefits)].filter(Boolean).join('\n'),
        contract: str(j.employment_type),
        /* `shortlink` before `url`: they are the same address on the board
           measured, and `application_url` is the form rather than the advert. */
        url: j.shortlink ?? j.url ?? j.application_url,
        posted: j.published_on ?? j.created_at,
      }),
    };
  });
}

/**
 * A board token is letters, digits and hyphens, and nothing else.
 *
 * This is the whole of the SSRF guard, and it is why the check is a whitelist
 * rather than a blacklist: the token is interpolated into a fixed URL, so a
 * value carrying `/`, `:`, `.`, `@` or `%` could move the path, the host or the
 * credentials of a request this server makes from inside its own network. What
 * a real board token looks like is narrow and known, so nothing wider is
 * accepted and no other part of the URL comes from the caller.
 */
export const BOARD_TOKEN = /^[a-z0-9][a-z0-9-]{0,60}$/i;

/**
 * The board hosts this app knows how to go and read.
 *
 * Four, because an employer sweep that only knows one of them reports the
 * other three as employers who are not hiring. Each is public and keyless — the
 * same data the employer's own careers page fetches — and each is a fixed URL
 * with a validated token interpolated into it and nothing else from the caller.
 *
 * `parse` is the whole of what differs downstream: same filters, same cap, same
 * `coerceJob` door. @see `collectBoard`.
 *
 * It lives here rather than on the import route because the route is not the
 * only caller: `build-screen-corpus.mjs` draws its real adverts through the
 * same three adapters, so that the corpus the screener is measured on is the
 * same shape as the inbox the screener reads.
 */
export const BOARDS = {
  greenhouse: {
    label: 'Greenhouse',
    url: (token: string) => `https://boards-api.greenhouse.io/v1/boards/${token}/jobs?content=true`,
    parse: (payload: unknown, token: string, options: BoardOptions) => jobsFromGreenhouse(payload, options, token),
  },
  lever: {
    label: 'Lever',
    url: (token: string) => `https://api.lever.co/v0/postings/${token}?mode=json`,
    parse: (payload: unknown, token: string, options: BoardOptions) => jobsFromLever(payload, token, options),
  },
  ashby: {
    label: 'Ashby',
    url: (token: string) => `https://api.ashbyhq.com/posting-api/job-board/${token}`,
    parse: (payload: unknown, token: string, options: BoardOptions) => jobsFromAshby(payload, token, options),
  },
  workable: {
    label: 'Workable',
    url: (token: string) => `https://apply.workable.com/api/v1/widget/accounts/${token}?details=true`,
    parse: (payload: unknown, token: string, options: BoardOptions) => jobsFromWorkable(payload, token, options),
  },
} as const;

export type BoardName = keyof typeof BOARDS;

export const isBoardName = (value: unknown): value is BoardName =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(BOARDS, value);

/**
 * `"globex"` or `"lever:hooli"` to a host and a token.
 *
 * One string rather than two fields because the callers that take a list of
 * boards — the corpus builder's `--boards`, anything scripting a sweep — take
 * it as one comma-separated argument, and a parallel list of hosts beside it is
 * a way of getting them out of step.
 *
 * Greenhouse is the bare-token default: it is what every existing caller means
 * and what the app read before there was anything else to read. `null` for a
 * host that is not one of the three, or a token that is empty or not a board
 * token — the caller says so rather than reaching a URL with rubbish in it.
 */
export function boardSpec(spec: string): { host: BoardName; token: string } | null {
  const at = spec.indexOf(':');
  const host = (at < 0 ? 'greenhouse' : spec.slice(0, at)).trim().toLowerCase();
  const token = (at < 0 ? spec : spec.slice(at + 1)).trim();

  if (!isBoardName(host) || !BOARD_TOKEN.test(token)) return null;
  return { host, token };
}
