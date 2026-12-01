/** One advert: its record, its address, where it is and who posted it. */

import { CURRENCY, CURRENCY_SYMBOL, LOCALE } from '../region';
import { escapeRe, kebab } from '../format';
import type { L10n } from '../i18n';
import { isoDate, num, str, toPlainText } from './text';
import type { JobDetail, JobResult } from './types';

/**
 * "£30,000 to £45,000", or whatever half of it the advert bothered to state.
 *
 * Here rather than in either dashboard script because the inbox row and the
 * advert's own meta line both print it.
 */
export function salaryOf(job: JobResult): string {
  const money = (value: number): string =>
    new Intl.NumberFormat(LOCALE, { style: 'currency', currency: job.currency || CURRENCY, maximumFractionDigits: 0 })
      .format(value);

  if (job.salaryMin && job.salaryMax) {
    return job.salaryMin === job.salaryMax ? money(job.salaryMin) : `${money(job.salaryMin)} to ${money(job.salaryMax)}`;
  }
  if (job.salaryMin) return `From ${money(job.salaryMin)}`;
  if (job.salaryMax) return `Up to ${money(job.salaryMax)}`;
  return 'Salary not stated';
}

/** How an advert's address was decorated on the way to us, rather than part of where it lives. */
const TRACKING = /^(utm_|gh_src$|ref|trk|track|src$|source$|fbclid$|gclid$|li_fat_id$|originalSubdomain$)/i;

/**
 * An advert's address, reduced to the advert it names.
 *
 * For comparison only. The stored `url` keeps every character it arrived with,
 * because handing back the address the owner can actually open is the whole
 * point of the field.
 *
 * What this strips is decoration: `?gh_src=`, LinkedIn's `?refId=`, a `utm_`
 * campaign, a trailing slash, a `www.`. Those are how one opening arrives twice
 * rather than anything about which opening it is. What it keeps is every other
 * parameter, because plenty of applicant systems put the job id in one, and
 * collapsing two different adverts into a single row is a worse failure than
 * showing one advert twice.
 */
export function urlKey(url: string): string {
  const raw = (url ?? '').trim();
  if (!raw) return '';

  try {
    const parsed = new URL(raw);
    const kept = [...parsed.searchParams.entries()]
      .filter(([name]) => !TRACKING.test(name))
      .map(([name, value]) => `${name}=${value}`)
      .sort()
      .join('&');

    const host = parsed.host.replace(/^www\./i, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${host}${path}${kept ? `?${kept}` : ''}`.toLowerCase();
  } catch {
    /* Not a URL this runtime can parse. Compared as written rather than
       discarded: two rows carrying the same malformed string are still one
       advert, and the alternative is a key that matches everything. */
    return raw.toLowerCase();
  }
}

/**
 * An advert from wherever it was found, forced into one shape.
 *
 * This is a trust boundary. What arrives here was written by whatever found
 * the advert — the browser extension's capture pipeline, an agent with a
 * job-board tool, a script, a person with curl — and none of them are obliged
 * to send the fields this panel reads. Anything absent becomes an empty
 * string, HTML becomes text, and an advert with neither a title nor a
 * description is dropped rather than stored as a blank row.
 *
 * The id is derived from company and title when none is supplied, so importing
 * the same search twice updates the rows instead of duplicating them.
 */
export function coerceJob(raw: unknown): JobDetail | null {
  const j = (raw ?? {}) as Record<string, unknown>;

  const title = str(j.title).trim().slice(0, 200);
  const company = str(j.company).trim().slice(0, 200);
  /* Adverts arrive as HTML from a board and as text from an agent that already
     read one. `toPlainText` leaves text alone, so both land in one shape. */
  const description = toPlainText(str(j.description)).slice(0, 40_000);

  if (!title && !description) return null;

  /* An id ends up on command lines and in addresses, and a model or a web page
     can choose it. One with anything else in it is derived instead. */
  const supplied = str(j.id).trim();
  const id = /^[A-Za-z0-9._:-]{1,120}$/.test(supplied)
    ? supplied
    : `imported-${kebab(`${company} ${title}`).slice(0, 60) || 'advert'}`;

  return {
    id,
    title,
    company,
    location: str(j.location).trim().slice(0, 200),
    salaryMin: num(j.salaryMin),
    salaryMax: num(j.salaryMax),
    currency: str(j.currency) || CURRENCY,
    posted: isoDate(j.posted),
    expires: isoDate(j.expires),
    url: /^https?:\/\//i.test(str(j.url)) ? str(j.url) : '',
    externalUrl: '',
    contract: str(j.contract).trim().slice(0, 120),
    snippet: description.slice(0, 400),
    description,
  };
}

/**
 * A capture from the browser extension, as an advert for the inbox.
 *
 * The scraper already reads the advert's own pane — title, company, the meta
 * line, the pills and the description. Everything the inbox wants was in the
 * capture the whole time; without this function it was stored where nothing
 * downstream looked, and the advert had to be retyped into the CV panel by hand
 * after the owner's own browser had just parsed it.
 *
 * Only a reader that knows it is reading an advert. A profile capture is not an
 * advert, and the generic page reader returns text with no idea what it is
 * looking at — coercing either into a row would fill the inbox with things that
 * are not jobs. A new site is one more entry in `ADVERT_SOURCES` and nothing
 * else here: every reader hands back the same five fields, so the mapping below
 * is the same mapping whatever site it came from.
 *
 * Everything still goes through `coerceJob`, which is the trust boundary: what
 * arrives here was written by a web page, and a web page can say anything.
 */
const ADVERT_SOURCES = new Set(['linkedin-job', 'wttj-job', 'indeed-job']);

/**
 * The pay from an advert's pay line, when it states one in a year.
 *
 * Indeed writes it as "£65,000 - £75,000 a year - Permanent, Full-time", and
 * that is the one field LinkedIn never carries. It is worth reading rather than
 * leaving in prose because the screener's floor is a number: an advert whose pay
 * stays in the description is parked for a human to read, and a hundred of those
 * is the pile this pipeline exists to avoid.
 *
 * Parsed here rather than in the scraper so that it runs under node and can be
 * tested, and so a second board pays nothing to reuse it.
 *
 * Only a yearly rate is taken. An hourly or daily figure would need an
 * assumption about the working year to become a salary, and a wrong one puts a
 * contract rate above the floor as though it were a salary.
 *
 * ponytail: no hourly or daily conversion, and no currency but the one the
 * symbol says. Add a conversion when a contract rate is worth screening rather
 * than parking, and read the symbol when a non-sterling advert is worth a row.
 */
export function parseSalary(text: unknown): { salaryMin?: number; salaryMax?: number } {
  const line = str(text);
  if (!/\ba\s+year\b|\bper\s+annum\b|\bannually\b|\bp\.?a\.?\b/i.test(line)) return {};

  /* A figure with a thousands separator, or one written as "65k". Anything
     under a thousand after that is a stray number in the contract half of the
     line ("Permanent, 2 shifts") rather than a salary. */
  const found: number[] = [];
  const symbol = CURRENCY_SYMBOL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const match of line.matchAll(new RegExp(`${symbol}\\s*([\\d,]+(?:\\.\\d+)?)\\s*(k\\b)?`, 'gi'))) {
    const value = Number(match[1].replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    const scaled = match[2] ? value * 1000 : value;
    if (scaled >= 1000) found.push(scaled);
  }

  /* Pence in a yearly figure means Indeed's ESTIMATE rather than the employer's
     offer, such as "£30,000.50 - £90,000.50 a year", which is a converted hourly band and not a salary
     anyone wrote down. A range that wide is worthless to screen against and
     actively misleading as a floor, so it is refused entirely. No employer
     states an annual salary to the penny, which is what makes this readable. */
  if (found.some((value) => !Number.isInteger(value))) return {};

  if (!found.length) return {};
  /* "From £30,000 a year" and "Up to £45,000 a year" both give one figure. Which
     end it is is what the words say, and taking it as both would claim a
     ceiling the advert did not state, so a single figure sets only the floor. */
  const min = Math.min(...found);
  const max = Math.max(...found);
  return found.length === 1 ? { salaryMin: min } : { salaryMin: min, salaryMax: max };
}

export function jobFromCapture(source: string, url: string, data: Record<string, unknown>): JobDetail | null {
  if (!ADVERT_SOURCES.has(source)) return null;

  const pills = Array.isArray(data.pills) ? data.pills.filter((pill) => typeof pill === 'string') : [];

  /* The pane's own text is the safety net for the day LinkedIn renames the
     description container again — `linkedin-job.js` keeps it for exactly that,
     and an advert whose selector has rotted is still worth a row. */
  const description = str(data.description).trim() ? data.description : data.rawText;

  return coerceJob({
    title: data.title,
    company: data.company,
    /* The meta line whole, as the scraper left it: location, posting age and
       applicant count run together in an order that changes by locale. Picking
       the location out of it is the guess that file deliberately refused to
       make, and the panel renders this field as the advert's meta anyway. */
    location: data.meta,
    contract: pills.join(' · '),
    description,
    url,
    /* Empty for a reader whose site does not state pay, which is most of them.
       `coerceJob` turns a missing figure into an absent one, so this costs a
       reader that has no salary nothing at all. */
    ...parseSalary(data.salaryText),
  });
}

/**
 * Where the applicant can actually take a job, as phrases to look for.
 *
 * Derived from the record rather than configured, because the record already
 * says: `country` and `city` are what a form asks for, and `commutableTo` is
 * the answer to "how far will you travel" already written out.
 *
 * The acronym is the one piece of generality worth having, and it is derived
 * rather than tabulated: a country written as two or more words is also written
 * as its initials, so "United Kingdom" yields "UK" and "United Arab Emirates"
 * yields "UAE" without this file knowing what a country is. A single-word
 * country gets none — "Germany" is not "G".
 *
 * These fields are `L10n`, so each may be a plain string or a map of
 * translations, and **every translation is kept**. Picking one locale would
 * mean choosing which, and there is no reason to: a board writing "Royaume-Uni"
 * and a record translated into French should still meet. Matching an extra
 * spelling costs nothing here, where the failure that matters is missing one.
 */
export function placesFor(contact: {
  country?: L10n<string>;
  city?: L10n<string>;
  commutableTo?: L10n<string>;
}): string[] {
  const spellings = (value: L10n<string> | undefined): string[] =>
    typeof value === 'string'
      ? [value]
      : value && typeof value === 'object'
        ? Object.values(value).filter((one): one is string => typeof one === 'string')
        : [];

  const places: string[] = [];

  for (const country of spellings(contact.country)) {
    const name = country.trim();
    if (!name) continue;
    places.push(name);

    const words = name.split(/\s+/).filter((word) => word.length > 2);
    if (words.length >= 2) places.push(words.map((word) => word[0]).join(''));
  }

  for (const city of spellings(contact.city)) {
    if (city.trim()) places.push(city.trim());
  }

  for (const commutable of spellings(contact.commutableTo)) {
    for (const part of commutable.split(/,| and /i)) {
      if (part.trim().length > 2) places.push(part.trim());
    }
  }

  return [...new Set(places)];
}

/**
 * Whether an advert's location is somewhere this applicant could take it.
 *
 * A board writes location as free text and one advert can list several, split
 * on semicolons — `Remote, Canada; Remote, United Kingdom; Remote, US`. Any one
 * of them being reachable is enough.
 *
 * Matching is word-bounded, not substring, and that is not fussiness: "UK" sits
 * inside "Ukraine" and inside "Fukuoka", so a naked `includes` moves an
 * applicant to the wrong continent.
 *
 * An advert that names **no** place at all — a bare "Remote" — is kept. The two
 * ways to be wrong here are not equal: showing a role that turns out to be
 * elsewhere costs a moment, and hiding one that was reachable costs the job. So
 * the rule is that a location has to positively name somewhere else before it
 * is dropped, and the caller is told how many were.
 *
 * Only the location field is read, never the title. On the board measured, all
 * four bare-"Remote" adverts had a place in their title — "Strategic Account
 * Executive, Poland", "…(Washington DC)" — so reading titles would have caught
 * them. It would also drop a UK role called "Engineer, Japan Team", and four
 * extra rows to skim is the cheaper of those two mistakes.
 */
export function reachable(location: string, places: string[]): boolean {
  if (!places.length) return true;

  for (const part of location.split(';')) {
    const hay = part.toLowerCase();
    if (places.some((place) => new RegExp(`(?<![a-z0-9])${escapeRe(place.toLowerCase())}(?![a-z0-9])`).test(hay))) {
      return true;
    }
  }

  /* Nothing matched. Does it name a place at all? Strip the words that describe
     an arrangement rather than a location, and if nothing is left this advert
     never said where it was. */
  return !location
    .toLowerCase()
    .replace(/\b(remote|hybrid|on-?site|in-?office|anywhere|flexible)\b/g, ' ')
    .replace(/[^a-z]+/g, ' ')
    .trim();
}

/**
 * The employer's name, with the careers page's furniture taken off it.
 *
 * A board names itself in `company_name`, and what it calls itself is not
 * always what the employer is called: "Careers
 * at Initech", or "Acme - External". That string is not decoration here. It is
 * copied onto the application, printed in the CV header and used to address the
 * cover letter, so an advert imported this way sends a recruiter at Initech a
 * letter addressed to Careers at Initech.
 *
 * Deliberately narrow. It strips only wrappers that cannot be part of a real
 * employer's name, and never so much that nothing is left: a company genuinely
 * called "External" keeps its name, because the guard below returns the
 * original whenever the trim empties it.
 */
export function employerName(raw: string): string {
  let name = (raw ?? '').trim();
  if (!name) return '';

  /* Repeated, because these nest: "Careers at Acme - External" is one board
     name carrying both, and a single pass would leave half of it behind. */
  for (let pass = 0; pass < 3; pass++) {
    const before = name;
    name = name
      .replace(/^(?:careers|jobs|job openings|open roles|life|working)\s+(?:at|with)\s+/i, '')
      .replace(/\s*[-–—|(\[]\s*(?:external|careers|jobs|job board|hiring)\s*[)\]]?\s*$/i, '')
      .replace(/\s+(?:careers|job board)$/i, '')
      .trim();
    if (name === before) break;
  }

  return name || raw.trim();
}

/**
 * A board token, as an employer's name.
 *
 * Lever and Ashby both leave the employer out of the payload entirely — checked
 * against their live boards rather than assumed — so the token in the address is
 * the only name there is. It is a URL slug, and a URL slug printed straight onto
 * a CV header addresses a cover letter to "contoso".
 *
 * Word by word rather than clever. `acme-co` becomes `Acme Co`, which is right
 * often enough and wrong in a way somebody can see and fix on the advert's own
 * edit screen. A word already carrying a capital is left alone, because whoever
 * typed `IBM` meant it.
 */
export const employerFromToken = (token: string): string =>
  employerName(
    (token ?? '')
      .trim()
      .split(/[-_]+/)
      .filter(Boolean)
      .map((word) => (/[A-Z]/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
      .join(' '),
  );

/**
 * Which advert an application was written against, for applications that never
 * recorded it.
 *
 * `jobId`, `url` and `fit` are written at the handoff from the inbox, and the
 * applications made before that existed carry none of them: no advert to open,
 * no score on the list, and no verdict going into the next tailoring run.
 * Company and role are still sitting on both records, so the link is
 * recoverable — it just needs something to recover it. @see
 * `scripts/backfill-applications.mjs`, which is that something.
 *
 * Two passes, stopping at the first that answers. The address first, through
 * `urlKey`, because it identifies an advert where a title does not: two
 * employers post "Software Engineer" every week. Then company and role
 * flattened — case, punctuation and the careers-page furniture off both sides,
 * so "Careers at Initech" matches "Initech" and "Support Engineer (Nights)" matches
 * "Support Engineer - Nights".
 *
 * **Anything matching more than one row comes back as ambiguous rather than as
 * a match.** The cost of guessing is an application whose CV was tailored
 * against somebody else's advert, and every caller here is a batch nobody is
 * reading row by row.
 */
export function matchApplications<A extends { id?: string; url?: string; company?: string; role?: string }>(
  applications: A[],
  jobs: JobDetail[],
): { matched: { application: A; job: JobDetail }[]; ambiguous: { application: A; jobs: JobDetail[] }[]; unmatched: A[] } {
  const flatten = (value: unknown) =>
    String(value ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const firm = (value: unknown) => flatten(employerName(String(value ?? '')));

  const rows = jobs.map((job) => ({
    job,
    key: urlKey(job.externalUrl || job.url || ''),
    company: firm(job.company),
    role: flatten(job.title),
  }));

  const matched: { application: A; job: JobDetail }[] = [];
  const ambiguous: { application: A; jobs: JobDetail[] }[] = [];
  const unmatched: A[] = [];

  for (const application of applications) {
    const key = urlKey(String(application.url ?? ''));
    let found = key ? rows.filter((row) => row.key && row.key === key) : [];

    if (!found.length) {
      const company = firm(application.company);
      const role = flatten(application.role);
      found = company && role ? rows.filter((row) => row.company === company && row.role === role) : [];
    }

    if (found.length === 1) matched.push({ application, job: found[0].job });
    else if (found.length > 1) ambiguous.push({ application, jobs: found.map((row) => row.job) });
    else unmatched.push(application);
  }

  return { matched, ambiguous, unmatched };
}

/**
 * Which ATS an advert address belongs to, and its ids, or null.
 *
 * `?gh_jid=` on an employer's own domain carries no board token, so it is null.
 */
export function atsRef(url: string): { host: 'greenhouse' | 'lever' | 'linkedin'; token?: string; id: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, '');
  const path = u.pathname;
  let m: RegExpMatchArray | null;
  /* The EU-hosted boards (job-boards.eu.greenhouse.io/acme) answer on the same API host. */
  if (/^(job-)?boards(\.eu)?\.greenhouse\.io$/.test(host) && (m = path.match(/^\/([^/]+)\/jobs\/(\d+)/)))
    return { host: 'greenhouse', token: m[1]!, id: m[2]! };
  if (host === 'jobs.lever.co' && (m = path.match(/^\/([^/]+)\/([0-9a-f-]{8,})/i)))
    return { host: 'lever', token: m[1]!, id: m[2]! };
  if (host === 'linkedin.com' && (m = path.match(/^\/jobs\/view\/(?:[^/]*-)?(\d+)/)))
    return { host: 'linkedin', id: m[1]! };
  return null;
}
