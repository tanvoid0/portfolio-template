/**
 * The training corpus, as JSONL a training service can ingest directly.
 *
 * Two things happen here and the second one is the
 * point:
 *
 *  1. Stored decision events become chat JSONL, ready to upload to your
 *     training service.
 *  2. Every row is re-scanned against the *live* private record before it
 *     leaves, and a single match **fails the whole export**.
 *
 * The re-scan is not redundant with the masker. The masker ran when the event
 * was captured, against the record as it was then; the record has been edited
 * since, the masker has been changed since, and either could have let something
 * through. This is the last point at which the literals are still available to
 * check against — a gate downstream works on shapes precisely
 * because it must never be handed them.
 *
 * Failing rather than dropping is deliberate. A silent drop ships a corpus
 * smaller than anyone thinks and leaves a masker bug undiscovered, and the
 * whole reason this gate exists is that a dataset becomes weights nobody can
 * edit afterwards.
 *
 *   GET /api/admin/training?task=screening&split=train        → JSONL
 *   GET /api/admin/training?format=json                       → counts, no rows
 *   GET /api/admin/training?task=screening&view=shadow        → the disagreement
 *                                                               rate, no rows
 */

import type { APIRoute } from 'astro';
import { json } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { getPrivateData } from '../../../lib/private-data';
import { findLiterals } from '../../../lib/masking';
import {
  readDecisions,
  selectForExport,
  split,
  toJsonl,
  type DecisionEvent,
  type DecisionTask,
  type ExportQuery,
} from '../../../lib/decision-events';
import { shadowSummary } from '../../../lib/screener';

export const prerender = false;

const TASKS: DecisionTask[] = ['extraction', 'screening', 'scoring', 'fieldmapping'];
const SPLITS = ['train', 'eval', 'all'] as const;

const tally = (events: DecisionEvent[]) => {
  const counts: Record<string, number> = {};
  for (const event of events) {
    const key = `${event.task}:${split(event)}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

export const GET: APIRoute = async ({ request, url }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const task = url.searchParams.get('task');
  if (task && !TASKS.includes(task as DecisionTask)) {
    return json({ ok: false, error: `Unknown task. One of: ${TASKS.join(', ')}.` }, 400);
  }
  const wanted = url.searchParams.get('split') ?? 'train';
  if (!SPLITS.includes(wanted as (typeof SPLITS)[number])) {
    return json({ ok: false, error: `Unknown split. One of: ${SPLITS.join(', ')}.` }, 400);
  }

  const query: ExportQuery = {
    task: (task as DecisionTask) ?? undefined,
    version: url.searchParams.get('version') ?? undefined,
    split: wanted as ExportQuery['split'],
  };

  const all = await readDecisions();

  /* Shadow rows are `actor.kind: 'local'`, which `split` calls `neither`, so no
     export can reach them and none should: a student trained on its own answers
     learns its own mistakes. They are still the only place the disagreement rate
     lives, so they are readable here as counts and never as rows.
     @see `shadowSummary`, and the promotion gate for what the number is for. */
  if (url.searchParams.get('view') === 'shadow') {
    /* `frontier` narrows to what the local model was compared against, and it is
       not a convenience. Rows measured against Gemini and rows measured against
       the app's own local model are two questions, and averaging them reports a
       number for neither. `view=shadow` names the frontiers it found so the
       filter to pass is visible from the unfiltered call. */
    const frontier = url.searchParams.get('frontier');
    const rows = all.filter(
      (event) =>
        event.actor.kind === 'local' &&
        (!query.task || event.task === query.task) &&
        (!query.version || event.version === query.version) &&
        (!frontier || (event.output as { frontierModel?: string })?.frontierModel === frontier),
    );
    return json({ ok: true, ...shadowSummary(rows) });
  }

  const selected = selectForExport(all, query);

  /* A record that cannot be read is a re-scan that cannot run, and an export
     that skips its own gate is worse than no export. */
  const priv = await getPrivateData().catch(() => null);
  if (!priv) {
    return json({ ok: false, error: 'The private record could not be read, so the leak scan cannot run. Refusing to export.' }, 503);
  }

  const leaks = selected.flatMap((event, index) =>
    findLiterals({ input: event.input, output: event.output }, priv, `row[${index}]`),
  );
  if (leaks.length) {
    return json(
      {
        ok: false,
        error:
          `${leaks.length} row(s) still carry a value from the private record. Refusing to export. ` +
          'Fix the masker in lib/masking.ts and re-capture; do not filter these out.',
        /* Which placeholder should have been there and where. Never the value:
           an error body naming what it found would put it in a log, which is
           the failure this route exists to prevent. */
        leaks: leaks.slice(0, 20),
      },
      409,
    );
  }

  if (url.searchParams.get('format') === 'json') {
    return json({
      ok: true,
      total: all.length,
      selected: selected.length,
      counts: tally(all),
      versions: [...new Set(all.map((event) => event.version))].sort(),
    });
  }

  return new Response(toJsonl(selected), {
    status: 200,
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'content-disposition': `attachment; filename="${query.task ?? 'all'}-${query.split}.jsonl"`,
      'cache-control': 'no-store',
    },
  });
};
