/**
 * Self-check for the dashboard overview aggregation: token state, the 30-day
 * activity buckets, record completeness and the HTML parsing behind the search
 * visibility checks.
 *
 * Pure functions only — no store, no network.
 *
 *   node scripts/test-overview.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Lets the extensionless relative imports inside `src/` resolve under plain node.
register('./ts-resolve.mjs', import.meta.url);

const { summariseTokens, summariseLog, summariseRecord, metaContent, visibleWordCount, decodeEntities, pace } =
  await import(new URL('../src/pages/api/admin/overview.ts', import.meta.url).href);
const { probeFor, isClosed, verdictFor } = await import(new URL('../src/lib/recheck.ts', import.meta.url).href);

const DAY = 86_400_000;
const now = Date.parse('2026-07-28T12:00:00.000Z');
const at = (daysAgo) => new Date(now - daysAgo * DAY).toISOString();

/* --- token states ------------------------------------------------------- */

const token = (over) => ({
  id: 'x',
  hash: 'h',
  label: 'L',
  organisation: '',
  scopes: ['contact'],
  createdAt: at(1),
  expiresAt: null,
  maxViews: null,
  views: 0,
  lastSeenAt: null,
  revokedAt: null,
  note: '',
  recipientEmail: '',
  requireEmail: false,
  ...over,
});

const access = summariseTokens(
  [
    token({ id: 'a', views: 3, lastSeenAt: at(2) }),
    token({ id: 'b', revokedAt: at(1) }),
    token({ id: 'c', expiresAt: at(1) }), // already in the past
    token({ id: 'd', maxViews: 2, views: 2 }),
    token({ id: 'e', expiresAt: at(-3), scopes: ['logbook', 'contact'] }), // expires in 3 days
    token({ id: 'f', createdAt: at(40), views: 0 }), // issued long ago, never opened
  ],
  now,
);

assert.equal(access.total, 6);
assert.equal(access.active, 3, 'a, e and f are still live');
assert.equal(access.revoked, 1);
assert.equal(access.expired, 1, 'an expiresAt in the past counts as expired');
assert.equal(access.exhausted, 1, 'views >= maxViews counts as exhausted');
assert.equal(access.totalViews, 5);
assert.equal(access.opened, 2, 'an exhausted link was still opened — a and d');
assert.deepEqual(
  access.expiringSoon.map((t) => t.id),
  ['e'],
  'only live links inside the 7-day window are flagged',
);
assert.deepEqual(
  access.neverOpened.map((t) => t.id),
  ['f'],
  'a link issued yesterday is not yet stale',
);
assert.equal(access.scopeUsage.find((s) => s.name === 'contact').count, 6);

/* --- the 30-day activity buckets ---------------------------------------- */

const entry = (daysAgo, outcome) => ({
  at: at(daysAgo),
  tokenId: outcome === 'granted' ? `t${daysAgo}` : 'z',
  label: 'L',
  outcome,
  agent: 'Chrome / Windows',
  country: daysAgo < 3 ? 'DE' : 'GB',
});

const activity = summariseLog(
  [
    entry(0, 'granted'),
    entry(0, 'granted'),
    entry(2, 'unknown'),
    entry(6, 'granted'),
    entry(20, 'granted'),
    entry(45, 'granted'), // outside every window
  ],
  now,
);

assert.equal(activity.daily.length, 30, 'one bucket per day, always');
assert.equal(activity.daily.at(-1).granted, 2, 'today is the last bucket');
assert.equal(activity.daily.at(-1).date, new Date(now).toISOString().slice(0, 10));
assert.equal(activity.granted7, 3, 'today x2 plus six days ago');
assert.equal(activity.granted30, 4, 'the 45-day-old entry is excluded');
assert.equal(activity.denied7, 1);
assert.equal(activity.unknown7, 1, 'an unissued code is the signal worth surfacing');
assert.equal(activity.distinctOpeners, 4, 'counted by token, not by log line');
assert.deepEqual(
  activity.countries,
  [
    { name: 'GB', count: 3 },
    { name: 'DE', count: 2 },
  ],
  'ranked by count, and refused attempts are excluded',
);
assert.equal(
  activity.daily.reduce((n, d) => n + d.granted + d.denied, 0),
  5,
  'every in-window entry lands in exactly one bucket',
);

/* --- record completeness ------------------------------------------------ */

const record = summariseRecord(
  {
    contact: {
      fullName: 'Jordan Sample',
      phone: '— enter your phone number in the dashboard —',
      email: 'a@b.c',
      city: '',
    },
    logbook: [{ id: 'l1' }],
    documents: [
      { title: 'Safety course', expires: at(10) }, // expired
      { title: 'Trade card', expires: at(-30) }, // expires in 30 days
      { title: 'Degree', expires: null }, // never expires
      { title: 'Far off', expires: at(-400) },
    ],
    updatedAt: at(5),
  },
  now,
);

assert.equal(record.fields, 4);
assert.equal(record.filled, 2, 'an em-dash placeholder and an empty string both count as unfilled');
assert.deepEqual(record.missing.sort(), ['city', 'phone']);
// What gets counted is `theme.overview.recordStats`, which is the profile's own
// , so this check owns the
// shape the dashboard renders and leaves the counting to whoever defined it.
assert.ok(record.stats.length > 0, 'the profile reports at least one record count');
assert.ok(
  record.stats.every((s) => typeof s.label === 'string' && typeof s.value === 'string'),
  'every record stat is a label/value pair of strings',
);
assert.deepEqual(
  record.expiring.map((d) => d.title),
  ['Safety course', 'Trade card'],
  'sorted by expiry, and only inside the horizon',
);
assert.equal(record.expiring[0].expired, true);
assert.equal(record.expiring[1].expired, false);
assert.equal(summariseRecord(null, now).present, false);

/* --- HTML parsing behind the SEO checks --------------------------------- */

// Attribute order is not guaranteed in real markup, so both forms must work.
assert.equal(metaContent('<meta name="description" content="Hello">', 'name', 'description'), 'Hello');
assert.equal(metaContent("<meta content='Hi' name='description'>", 'name', 'description'), 'Hi');
assert.equal(metaContent('<meta property="og:image" content="/og.png">', 'property', 'og:image'), '/og.png');
assert.equal(metaContent('<meta name="robots" content="noindex">', 'name', 'description'), '', 'no false match');
assert.equal(metaContent('<p>nothing here</p>', 'name', 'description'), '');

assert.equal(visibleWordCount('<p>one two three</p>'), 3);
assert.equal(visibleWordCount('<script>var a = 1; var b = 2;</script><p>one two</p>'), 2, 'scripts are not content');
assert.equal(visibleWordCount('<style>.a{color:red}</style><p>one</p>'), 1, 'styles are not content');
assert.equal(visibleWordCount('<p>a&nbsp;b</p>'), 2, 'entities separate words rather than joining them');

// A title is graded on what the search result shows, not on the raw markup.
assert.equal(decodeEntities('Brown &amp; Sons'), 'Brown & Sons');
assert.equal(decodeEntities('Brown &amp; Sons').length, 12, 'an ampersand counts as one character, not five');
assert.equal(decodeEntities('&lt;b&gt; &quot;x&quot; &apos;y&apos;'), '<b> "x" \'y\'');
assert.equal(decodeEntities('a&#39;b &#x2014; c'), "a'b — c", 'decimal and hex numeric entities');
assert.equal(decodeEntities('100&nbsp;%'), '100 %');
assert.equal(decodeEntities('keep &unknown; intact'), 'keep &unknown; intact', 'unknown entities pass through');
assert.equal(decodeEntities('no entities here'), 'no entities here');

/* --- the AI rewrite's length clamp -------------------------------------- */

const { clamp } = await import(new URL('../src/lib/format.ts', import.meta.url).href);

assert.equal(clamp('  spaced   out  ', 60), 'spaced out', 'whitespace is collapsed and trimmed');
assert.equal(clamp('exactly ten', 11), 'exactly ten', 'a value already at the limit is untouched');
assert.equal(
  clamp('Jordan Sample - Landscape Gardener and Historic Garden Specialist', 50),
  'Jordan Sample - Landscape Gardener and Historic',
  'cut back to a word boundary, never mid-word',
);
assert.ok(clamp('a'.repeat(200), 65).length <= 65, 'a single long word is still cut to the limit');
assert.equal(clamp('', 65), '', 'empty stays empty');
for (const n of [20, 45, 65, 160]) {
  const out = clamp('Senior Landscape Gardener and Historic Garden Restoration Specialist near York', n);
  assert.ok(out.length <= n, `clamp respects ${n}`);
  assert.ok(!out.endsWith(' '), 'no trailing space');
}

/* --- send pace and ghosted ---------------------------------------------- */

// 2026-07-28 is a Tuesday: the week began Monday 27th 00:00 UTC.
const sent = (appliedAt, status = 'applied') => ({ id: appliedAt, status, appliedAt });
const p = pace(
  [sent('2026-07-27T00:00:00.000Z'), sent('2026-07-26T23:59:59.000Z'), sent('2026-07-07T00:00:00.000Z'), sent('2026-07-08T00:00:00.000Z'), { id: 'd', status: 'draft' }],
  now,
);
assert.equal(p.sentThisWeek, 1, 'Monday 00:00 counts, Sunday 23:59 does not');
assert.equal(p.target, 15);
assert.equal(p.ghosted, 1, '21 days old is ghosted, 20 is not; drafts never are');
assert.equal(pace([sent('2026-07-07T00:00:00.000Z', 'interview')], now).ghosted, 0, 'only applied rows ghost');
// Applied before appliedAt existed: falls back to updatedAt for ghosting, never counts as sent.
const legacy = (updatedAt) => ({ id: updatedAt, status: 'applied', updatedAt });
assert.equal(pace([legacy('2026-07-01T00:00:00.000Z')], now).ghosted, 1, 'old legacy row ghosts');
assert.equal(pace([legacy('2026-07-27T09:00:00.000Z')], now).ghosted, 0, 'recent legacy row does not');
assert.equal(pace([legacy('2026-07-27T09:00:00.000Z')], now).sentThisWeek, 0, 'legacy row is never sent this week');
// A Sunday belongs to the week that started six days earlier.
assert.equal(pace([sent('2026-07-20T12:00:00.000Z')], Date.parse('2026-07-26T12:00:00.000Z')).sentThisWeek, 1);

/* --- closed-advert probe ------------------------------------------------ */

assert.equal(probeFor('https://boards.greenhouse.io/globex/jobs/123456'), 'https://boards-api.greenhouse.io/v1/boards/globex/jobs/123456');
assert.equal(probeFor('https://example.com/job/1'), 'https://example.com/job/1');
assert.ok(isClosed(404, '', 'https://boards.greenhouse.io/globex/jobs/123456'), 'Greenhouse 404 is closed');
assert.ok(isClosed(200, 'No longer accepting applications', 'https://www.linkedin.com/jobs/view/123456'), 'LinkedIn closed body');
assert.ok(!isClosed(200, 'Apply now', 'https://www.linkedin.com/jobs/view/123456'), 'open LinkedIn page');
for (const status of [0, 403, 429, 500, 503]) assert.ok(!isClosed(status, '', 'https://example.com/x'), `${status} leaves the row untouched`);
// No answer at all (null, so no write) is not the same as "open" (false).
for (const status of [0, 403, 429, 500, 503]) assert.equal(verdictFor(status, '', 'https://example.com/x'), null, `${status} is no verdict`);
assert.equal(verdictFor(200, 'Apply now', 'https://example.com/x'), false);
assert.equal(verdictFor(404, '', 'https://example.com/x'), true);
assert.equal(verdictFor(410, '', 'https://example.com/x'), true);
assert.ok(!isClosed(200, 'No longer accepting applications', 'https://example.com/careers/1'), 'an employer page quoting the phrase is not closed');

// An undone send keeps appliedAt but is a draft again.
assert.equal(pace([sent('2026-07-27T12:00:00.000Z', 'draft'), sent('2026-07-27T12:00:00.000Z', 'hold')], now).sentThisWeek, 0);

console.log('overview: all checks passed');
