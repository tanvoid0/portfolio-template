#!/usr/bin/env node
/**
 * Asks every inbox advert and every draft whether its advert is still open,
 * then refreshes the sponsor register verdicts.
 *
 *   pnpm recheck
 *
 * ## Why this exists
 *
 * Drafts can sit until their adverts close, with
 * nobody noticing. The board checks on load, but the budget per call is 40 seconds, so
 * a large inbox needs several rounds; this loops until nothing is left, which a
 * person with a browser tab would not.
 *
 * `POST /api/admin/recheck` skips anything checked in the last 24 hours, so
 * running this twice in a day is cheap. A probe that is not a clear closed
 * signal changes nothing, which also means a persistently failing row stays in
 * `remaining`: the loop stops when a round checks nothing.
 *
 * Credentials: `PORTFOLIO_TOKEN` from `.env`, base from `PORTFOLIO_URL`,
 * else http://localhost:4333. Same as `apply-status.mjs`, through
 * `lib/credentials.mjs`.
 */
import { instanceSettings } from '../instance.mjs';
import { apiClient } from './lib/credentials.mjs';

const api = apiClient({ exitIfDown: true });

async function post(path) {
  const body = await api(path, { method: 'POST' });
  if (!body.ok) {
    console.error(`${path}: ${body.error ?? ''}`);
    process.exit(1);
  }
  return body;
}

for (;;) {
  const r = await post('/api/admin/recheck');
  console.log(`recheck: checked ${r.checked}, closed ${r.closed}, remaining ${r.remaining}`);
  if (!r.remaining || !r.checked) break;
}

/* The sponsor register is a UK thing. */
if (instanceSettings().region === 'uk') {
  const s = await post('/api/admin/sponsors');
  console.log(`sponsors: ${s.employers} employers, ${s.yes} yes, ${s.unknown} unknown`);
}
