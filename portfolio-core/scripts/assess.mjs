#!/usr/bin/env node
/**
 * Runs the fit assessment over inbox rows, one at a time, through the route the
 * dashboard's Assess button calls.
 *
 *   pnpm assess                              every row; a verdict still current comes back cached
 *   pnpm assess --unassessed --limit 10      the next ten rows nobody has read
 *   pnpm assess --id greenhouse-1000001      one row
 *   pnpm assess --id greenhouse-1000001 --force   read it again, verdict current or not
 *
 * ## Why this exists
 *
 * Assessing a row by hand is three calls: find the row, take the advert text out
 * of it, POST it. The usual way to find rows was the whole inbox, which is about
 * a megabyte at a hundred rows. This reads `?view=rows` instead, about 20 KB, and
 * prints one line per row (id, employer, title, score, level, blocked, cached)
 * and then the rows ranked, reachable ones first. A 71 that can be taken outranks
 * a 92 that cannot.
 *
 * ## What it spends
 *
 * A POST without `refresh` is answered from the stored verdict while the advert
 * and the record are both unchanged, before the rate limit and for nothing. So
 * "skip what is current" is the route's own cache, and the `cached` column says
 * which rows it covered. What the cache does not spare is a record edit, which
 * makes every stored verdict stale at once: with no flag this then reads every
 * assessed row again. `--unassessed` and `--limit` bound the bill, and `--force`
 * (a fresh read of a verdict that is still current) will not run without `--id`
 * or `--limit`.
 *
 * A fresh read shares the `generate` bucket, 20 per five minutes, with CV
 * tailoring. The run ends at the first 429, and running it again picks up where
 * it stopped, because a verdict is stored on its row the moment it is made.
 *
 * ## Credentials and failures
 *
 * `lib/credentials.mjs`: an agent token with `jobs` and `private:read` (the POST
 * ships the private record to the model), or a session. A 401 or a 403 ends the
 * run and prints the server's own message, which names the fix. A keyword read,
 * what the route answers with when the model is unavailable, is a failed row as
 * it is on the dashboard: it is not stored and it is not an assessment.
 *
 * Exit status is 1 when any row failed.
 */
import { loadCredentials } from './lib/credentials.mjs';
import { blocked, call, clip, parse, rank, whole } from './lib/cli.mjs';

const USAGE = 'pnpm assess [--unassessed] [--id <id>] [--limit N] [--force]';

/* Refusals every row after this one would meet as well, so the run ends there. */
const STOP = [0, 401, 403, 429];

/** What the server said, in words. A refusal's own message names the fix. */
const said = (res) => res.body?.error ?? (typeof res.body === 'string' && res.body ? clip(res.body, 120) : `HTTP ${res.status}`);

try {
  const { values: flags } = parse(
    process.argv.slice(2),
    { unassessed: { type: 'boolean' }, force: { type: 'boolean' }, id: { type: 'string' }, limit: { type: 'string' } },
    USAGE,
  );
  const limit = flags.limit === undefined ? Infinity : whole(flags.limit, 'limit');
  if (flags.force && !flags.id && flags.limit === undefined) {
    throw new Error('--force buys a fresh read of every row it selects. Name one with --id, or bound it with --limit.');
  }

  const creds = loadCredentials();

  const inbox = await call(creds, '/api/admin/jobs?view=rows');
  if (inbox.status !== 200) throw new Error(inbox.status ? `HTTP ${inbox.status}: ${said(inbox)}` : said(inbox));

  const rows = inbox.body.jobs;
  const picked = flags.id
    ? rows.filter((row) => row.id === flags.id)
    : flags.unassessed
      ? rows.filter((row) => row.level === 'unassessed')
      : rows;
  if (flags.id && !picked.length) throw new Error(`No row with id ${flags.id}.`);

  const todo = picked.slice(0, limit);
  console.log(`inbox ${rows.length} rows, assessing ${todo.length}`);

  const assessed = [];
  let failed = 0;

  for (const row of todo) {
    const label = `${row.id}  ${clip(row.company, 20)}  ${clip(row.title, 40)}`;

    /* The advert text is not in the lean row, so it is fetched for the one row
       about to be assessed and for no other. */
    let res = await call(creds, `/api/admin/jobs?id=${encodeURIComponent(row.id)}`);
    if (res.status === 200) {
      const { description, company, title } = res.body.job;
      res = await call(creds, '/api/admin/jobs', {
        method: 'POST',
        body: JSON.stringify({ id: row.id, jobAd: description, company, role: title, ...(flags.force && { refresh: true }) }),
      });
    }

    const fit = res.status === 200 ? res.body.fit : null;
    if (fit?.reasoned) {
      const stopped = blocked(fit);
      console.log(`${label}  ${fit.score} ${fit.level}  ${stopped.join(',') || '-'}  ${res.body.cached ? 'cached' : 'new'}`);
      assessed.push({ ...row, score: fit.score, level: fit.level, blocked: stopped, cached: res.body.cached === true });
      continue;
    }

    failed += 1;
    const why = fit ? (fit.reason ?? 'keyword read only, nothing filed') : said(res);
    const stop = STOP.includes(res.status);
    console.log(`${label}  FAILED ${res.status || 'unreachable'}${stop ? '' : ` ${clip(why, 140)}`}`);
    if (stop) {
      console.error(`Stopped: ${why}`);
      break;
    }
  }

  if (assessed.length) {
    console.log('ranked, reachable first:');
    rank(assessed).forEach((row, i) => {
      const parked = row.blocked.length ? `  BLOCKED ${row.blocked.join(',')}` : '';
      console.log(`${i + 1}. ${row.score} ${row.level} ${row.id} ${clip(row.company, 20)}${parked}`);
    });
  }

  const cached = assessed.filter((row) => row.cached).length;
  const left = todo.length - assessed.length - failed;
  console.log(`${assessed.length - cached} new, ${cached} cached, ${failed} failed${left ? `, ${left} not reached` : ''}`);

  /* `exitCode`, not `process.exit()`: the socket just used is still open, and
     exiting out from under it trips a libuv assertion on Windows. */
  process.exitCode = failed ? 1 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
