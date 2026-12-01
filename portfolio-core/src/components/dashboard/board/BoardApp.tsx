/**
 * The applications screen, as one Preact island: a kanban with a column per
 * status.
 *
 * Each column is a sortablejs list, all in one group, so a card drags from one
 * to another and the drop sets its status (`moveApplication` in `store.ts`,
 * which also carries the send gate). Sorting inside a column is off: the order
 * within one is the sort control's, not something to drag.
 *
 * Preact owns the card nodes. Sortable moves one on drop, so `onEnd` puts it
 * straight back and lets the signal re-render it into its new column; two
 * owners of one DOM node is how a list ends up with a card in it twice.
 */

import { useEffect, useRef } from 'preact/hooks';
import Sortable from 'sortablejs';
import { APPLICATION_STATUSES, type Application, type ApplicationStatus } from '@lib/documents';
import { blocking } from '@lib/critique';
import { api, fmt } from '@core/scripts/shell';
import { boot } from '../boot';
import { BusyButton, useAction } from '../document/shared';
import { button } from '@core/ui/button';
import { Toolbar } from '../Toolbar';
import { FIT_COLOUR } from '../applications';
import {
  applications,
  columns,
  followUp,
  hold,
  loadApplications,
  loaded,
  moveApplication,
  onlyDue,
  removeApplication,
  search,
  sort,
  visible,
  type Sort,
} from './store';

/** Muted when there is nothing to do, amber while it is live, green once it landed. */
function statusTone(status: ApplicationStatus): string {
  if (status === 'offer') return 'text-signal';
  if (status === 'rejected' || status === 'withdrawn') return 'text-ink-faint';
  if (status === 'draft') return 'text-ink-dim';
  return 'text-amber';
}

const DOC_LABEL = { cv: 'CV', letter: 'Cover letter' } as const;

/**
 * What has been read back, per document.
 *
 * A draft nobody read back and one that was read back and came up clean are
 * different things. The findings are already on the record (`critique` is
 * filed per document, and dropped when the document changes), so this is only
 * a matter of saying so, and it is also the answer to "will this drop into
 * applied".
 */
function ReadBack({ app, kind }: { app: Application; kind: 'cv' | 'letter' }) {
  const critique = app.critique?.[kind];
  const must = critique ? blocking(critique.findings).length : 0;
  const tone = !critique ? 'text-ink-faint' : must ? 'text-caution' : 'text-signal';
  const said = !critique ? 'not read back' : must ? `${must} to fix before sending` : 'read back, clean';

  return (
    <span class={tone}>
      {DOC_LABEL[kind]}: {said}
    </span>
  );
}

function Card({ app }: { app: Application }) {
  const [busy, run] = useAction();
  const title = [app.role, app.company].filter(Boolean).join(' at ') || 'Untitled application';
  const built = (['cv', 'letter'] as const).filter((kind) => app[kind]);
  const due = followUp(app);
  const id = encodeURIComponent(app.id);

  return (
    <article data-id={app.id} class="cursor-grab bg-hull p-3 active:cursor-grabbing">
      <p class="flex items-baseline gap-2 text-sm font-600 text-ink">
        {/* The verdict this advert was given, carried over when the application
            was made from the inbox. Free to draw, and the one number that says
            which of forty drafts is worth the evening. */}
        {app.fit?.reasoned && (
          <span class="readout font-display text-base leading-none" style={`color:${FIT_COLOUR[app.fit.level]}`}>
            {app.fit.score}
          </span>
        )}
        <span class="min-w-0 break-words">{title}</span>
        {app.closedAt && (
          <span class="font-mono text-[0.62rem] uppercase tracking-[0.12em]" style={`color:${FIT_COLOUR.red}`}>
            Closed
          </span>
        )}
      </p>
      <p class="mt-1 flex flex-wrap gap-x-3 text-xs text-ink-faint">
        <span>Saved {fmt(app.updatedAt, true)}</span>
        {/* A pasted advert address says nothing past its host, and wraps over four lines. */}
        {app.source && <span title={app.source}>{app.source.replace(/^https?:\/\/(?:www\.)?([^/]+).*$/, '$1')}</span>}
        {due && (
          <span class={due === 'due' ? 'text-caution' : 'text-ink-faint'}>
            {due === 'due' ? 'chase' : 'follow up'} {fmt(app.followUpAt ?? null)}
          </span>
        )}
      </p>
      <p class="mt-1 flex flex-wrap gap-x-3 text-xs">
        {built.length ? (
          built.map((kind) => <ReadBack key={kind} app={app} kind={kind} />)
        ) : (
          <span class="text-ink-faint">Nothing generated yet</span>
        )}
      </p>
      <div class="mt-2 flex flex-wrap gap-1.5">
        <a href={`/dashboard/cv/${id}`} class={button({ size: 'sm' })}>
          CV
        </a>
        <a href={`/dashboard/letter/${id}`} class={button({ size: 'sm' })}>
          Cover letter
        </a>
        <a href={`/dashboard/cv/${id}#apply`} class={button({ size: 'sm' })}>
          Apply
        </a>
        {/* Back to the advert it came from. Only when there is one: an
            application typed in by hand came from no imported row. */}
        {app.jobId && (
          <a href={`/dashboard/jobs/${encodeURIComponent(app.jobId)}`} class={button({ size: 'sm' })}>
            Advert
          </a>
        )}
        <BusyButton
          busy={busy}
          class={button({ variant: 'danger', size: 'sm' })}
          onClick={() => run(() => removeApplication(app.id))}
        >
          Delete
        </BusyButton>
      </div>
      {/* The same move without a pointer: dragging is no use from a keyboard. */}
      <select
        class="field !mt-2 !py-1 text-[0.7rem]"
        aria-label={`Move ${title} to`}
        value={app.status ?? 'draft'}
        onChange={(e) => void moveApplication(app.id, e.currentTarget.value as ApplicationStatus)}
      >
        {APPLICATION_STATUSES.map((status) => (
          <option key={status} value={status}>
            {status}
          </option>
        ))}
      </select>
    </article>
  );
}

function Column({ status, items }: { status: ApplicationStatus; items: Application[] }) {
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sortable = Sortable.create(list.current!, {
      group: 'applications',
      sort: false,
      animation: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 150,
      // A finger on a card is mostly a scroll; only a held one is a drag.
      delay: 150,
      delayOnTouchOnly: true,
      ghostClass: 'opacity-40',
      onStart: () => hold(1),
      onEnd: ({ item, from, to, oldIndex }) => {
        hold(-1);
        // Detached first, so the index is the original one wherever the card ended up.
        item.remove();
        from.insertBefore(item, from.children[oldIndex ?? 0] ?? null);
        if (from === to) return;
        void moveApplication(item.dataset.id!, to.dataset.status as ApplicationStatus);
      },
    });
    return () => sortable.destroy();
  }, []);

  return (
    <section class="panel flex w-[17rem] shrink-0 flex-col">
      <h2 class="placard flex items-baseline justify-between border-b border-line px-3 py-2">
        <span class={statusTone(status)}>{status}</span>
        <span class="readout">{items.length}</span>
      </h2>
      <div ref={list} data-status={status} class="flex min-h-20 flex-1 flex-col gap-px bg-line">
        {items.map((app) => (
          <Card key={app.id} app={app} />
        ))}
      </div>
    </section>
  );
}

/* The same three controls the advert inbox carries, for the same reason: a
   board that only shows is one nobody reads twice once it has sixty cards on
   it, forty of them rejected. */
function Controls() {
  const total = applications.value.length;
  const shown = visible.value.length;

  return (
    <>
      <Toolbar
        search={{
          label: 'Filter the applications',
          placeholder: 'Filter by role, employer, source or note',
          value: search.value,
          onInput: (value) => (search.value = value),
        }}
        selects={[
          {
            label: 'Which applications to show',
            value: onlyDue.value ? 'due' : 'all',
            options: [
              ['all', 'Everything'],
              ['due', 'Waiting on you'],
            ],
            onChange: (value) => (onlyDue.value = value === 'due'),
          },
          {
            label: 'How to order each column',
            value: sort.value,
            options: [
              ['saved', 'Last saved'],
              ['score', 'Best fit first'],
              ['due', 'Soonest follow-up'],
            ],
            onChange: (value) => (sort.value = value as Sort),
          },
        ]}
      />
      <p class="mb-3 text-sm text-ink-faint" aria-live="polite">
        {!loaded.value
          ? 'Loading…'
          : total
            ? `${shown === total ? total : `${shown} of ${total}`} saved. Drag a card to another column to change its status.`
            : 'Nothing saved yet. Start a CV, or take an advert across from Jobs.'}
      </p>
    </>
  );
}

export default function BoardApp() {
  useEffect(() => {
    let asked = false;
    return boot(
      () => {
        /* Once per load: the route skips anything checked in the last 24 hours, so this is cheap. */
        if (!asked) {
          asked = true;
          void api('/api/admin/recheck', { method: 'POST' }).then(loadApplications, () => {});
        }
        return loadApplications();
      },
      { poll: loadApplications },
    );
  }, []);

  return (
    <div>
      <Controls />
      <div class="flex items-start gap-3 overflow-x-auto pb-3">
        {APPLICATION_STATUSES.map((status) => (
          <Column key={status} status={status} items={columns.value[status]} />
        ))}
      </div>
    </div>
  );
}
