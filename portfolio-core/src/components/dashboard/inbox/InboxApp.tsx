/**
 * The jobs inbox, as one Preact island.
 *
 * The same screen as before, with the same filters, search, sort, paging and
 * reachability rule, rebuilt as components over the signals in `store.ts`. What
 * is new is that "Assess this page" no longer reports through one text line:
 * every row says for itself whether it is queued, being read, read or failed,
 * and a failed row has its own Retry.
 *
 * Mounted by `mount.ts` from an ordinary module script, not a `client:*`
 * directive, for the CSP reason written on `DocumentScreen.astro`.
 */

import { useEffect, useState } from 'preact/hooks';
import { fmt } from '@core/scripts/shell';
import { blockers, CONSTRAINT_LABEL, salaryOf, type Fit, type JobDetail } from '@lib/jobs';
import { boot } from '../boot';
import { BusyButton, useAction } from '../document/shared';
import { Toolbar } from '../Toolbar';
import { FIT_COLOUR } from '../applications';
import { button } from '@core/ui/button';
import {
  assess,
  assessFocused,
  assessNote,
  assessPage,
  at,
  canAssess,
  cancel,
  clearInbox,
  filter,
  fitOf,
  importBoard,
  load,
  narrowTo,
  onScreen,
  page,
  pages,
  recheckOpen,
  PER_PAGE,
  readRows,
  search,
  sort,
  status,
  taken,
  total,
  waiting,
  working,
  type ImportForm,
} from './store';

/* -------------------------------------------------------------------------- */
/* the side panel                                                              */
/* -------------------------------------------------------------------------- */

function SidePanel() {
  const [form, setForm] = useState<ImportForm>({ provider: 'greenhouse', board: '', match: '', limit: '10', anywhere: false });
  const [note, setNote] = useState('');
  const [importing, runImport] = useAction();
  const [assessing, runAssess] = useAction();
  const [refreshing, runRefresh] = useAction();
  const [clearing, runClear] = useAction();
  const [rechecking, runRecheck] = useAction();
  const edit = (fields: Partial<ImportForm>) => setForm({ ...form, ...fields });
  // Nothing starts while a run is reading: the list re-reads when it ends, and a second call would race it.
  const wait = working.value;

  return (
    <div class="panel rivets p-6 xl:sticky xl:top-10">
      <h2 class="placard">Import a board</h2>
      <p class="mt-2 text-xs leading-relaxed text-ink-faint">
        An employer's public board, filtered to the places your record says you can work. The board token is the
        employer's name in the board address, the same word for all four hosts, and the host is which of them the
        employer happens to pay.
      </p>

      <label for="provider" class="placard mt-4 block text-[0.56rem]">
        Board host
      </label>
      <select
        id="provider"
        class="field mt-1.5"
        value={form.provider}
        onChange={(e) => edit({ provider: (e.currentTarget as HTMLSelectElement).value })}
      >
        <option value="greenhouse">Greenhouse</option>
        <option value="lever">Lever</option>
        <option value="ashby">Ashby</option>
        <option value="workable">Workable</option>
      </select>
      <p class="mt-1.5 text-xs leading-relaxed text-ink-faint">
        The address says which: <span class="readout">boards.greenhouse.io/globex</span>,{' '}
        <span class="readout">jobs.lever.co/globex</span>, <span class="readout">jobs.ashbyhq.com/globex</span>,{' '}
        <span class="readout">apply.workable.com/globex</span>. Wrong host, and the import reports a board that does not
        exist rather than an employer who is not hiring. The exception is Workable, where an account with nothing posted
        answers exactly like one that is not hiring.
      </p>

      <label for="board" class="placard mt-3 block text-[0.56rem]">
        Board token
      </label>
      <input
        id="board"
        type="text"
        autocomplete="off"
        spellcheck={false}
        class="field mt-1.5"
        placeholder="globex"
        value={form.board}
        onInput={(e) => edit({ board: (e.currentTarget as HTMLInputElement).value })}
      />

      <label for="match" class="placard mt-3 block text-[0.56rem]">
        Match
      </label>
      <input
        id="match"
        type="text"
        autocomplete="off"
        spellcheck={false}
        class="field mt-1.5"
        placeholder="nurse, designer, analyst"
        value={form.match}
        onInput={(e) => edit({ match: (e.currentTarget as HTMLInputElement).value })}
      />
      <p class="mt-1.5 text-xs leading-relaxed text-ink-faint">
        Plain text over the title and the location, comma separated, and an advert matching any one of them is taken.
        The words chosen decide everything: one word often finds nothing, because
        employers title the same job differently and put the detail in the body.
      </p>

      <label for="limit" class="placard mt-3 block text-[0.56rem]">
        Most to take
      </label>
      <input
        id="limit"
        type="number"
        min="1"
        max="50"
        class="field mt-1.5"
        value={form.limit}
        onInput={(e) => edit({ limit: (e.currentTarget as HTMLInputElement).value })}
      />

      <label class="mt-3 flex items-start gap-2 text-xs leading-relaxed text-ink-dim">
        <input
          type="checkbox"
          class="mt-0.5"
          checked={form.anywhere}
          onChange={(e) => edit({ anywhere: (e.currentTarget as HTMLInputElement).checked })}
        />
        <span>Anywhere. Keeps the roles your record cannot reach, for a move or a job worth relocating for.</span>
      </label>

      <BusyButton
        class={button({ variant: 'primary', class: 'mt-4 w-full' })}
        busy={importing}
        disabled={wait || importing}
        onClick={() =>
          void runImport(async () => {
            setNote('');
            setNote(await importBoard(form));
          })
        }
      >
        Import
      </BusyButton>
      <p class="mt-2 text-xs leading-relaxed text-ink-faint">{note}</p>

      <h2 class="placard mt-8 border-t border-line pt-6">Imported adverts</h2>
      <BusyButton
        class={button({ class: 'mt-3 w-full' })}
        busy={assessing}
        disabled={wait || assessing}
        onClick={() => void runAssess(assessPage)}
      >
        Assess this page
      </BusyButton>
      {waiting.value > 0 && (
        <button type="button" class={button({ class: 'mt-2 w-full' })} onClick={cancel}>
          Cancel the {waiting.value} still waiting
        </button>
      )}
      <p class="mt-1.5 text-xs leading-relaxed text-ink-faint">
        Reads every unassessed advert on the page against your record, one after another, and files what it decides on
        each row. Each one is a model call, so narrow the list first and let the page decide how many that is. Progress
        shows on the rows, and Cancel stops the ones that have not started.
      </p>
      <p class="mt-2 text-xs leading-relaxed text-ink-faint">{assessNote.value}</p>

      <BusyButton
        class={button({ class: 'mt-3 w-full' })}
        busy={refreshing}
        disabled={wait || refreshing}
        onClick={() => void runRefresh(load)}
      >
        Refresh
      </BusyButton>
      <BusyButton
        class={button({ class: 'mt-2 w-full' })}
        busy={rechecking}
        disabled={wait || rechecking}
        onClick={() => void runRecheck(recheckOpen)}
      >
        Check for closed adverts
      </BusyButton>
      <BusyButton
        class={button({ variant: 'danger', class: 'mt-2 w-full' })}
        busy={clearing}
        disabled={wait || clearing}
        onClick={() => void runClear(clearInbox)}
      >
        Clear imported adverts
      </BusyButton>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* the list                                                                    */
/* -------------------------------------------------------------------------- */

function Filters() {
  return (
    <Toolbar
      search={{
        label: 'Filter the inbox',
        placeholder: 'Filter by role, employer or place',
        value: search.value,
        onInput: (value) => narrowTo(search, value),
        shortcut: true,
      }}
      selects={[
        {
          label: 'Which adverts to show',
          value: filter.value,
          options: [
            ['open', 'Ones you could take'],
            ['all', 'Everything'],
            ['blocked', 'Ones you could not'],
            ['assessed', 'Assessed'],
            ['unassessed', 'Not assessed yet'],
            ['untaken', 'No application yet'],
            ['taken', 'Has an application'],
          ],
          onChange: (value) => narrowTo(filter, value),
        },
        /* Ordering, not filtering. "As imported" stays the default: a job you
           cannot take sinks below one you can whichever of these is chosen, and
           the score is only ever allowed to order what is left. */
        {
          label: 'How to order the list',
          value: sort.value,
          options: [
            ['imported', 'As imported'],
            ['score', 'Best fit first'],
          ],
          onChange: (value) => narrowTo(sort, value),
        },
      ]}
    />
  );
}

/**
 * The row's score, or the fact that nobody has asked for one.
 *
 * "Not read" is not a zero and must not look like one: an advert nobody has
 * assessed and an advert assessed at 4 are opposite situations. Only a reasoned
 * verdict shows a number. The keyword fallback is a guess made without a model,
 * and putting it on the row in the same type as a real one is how a guess gets
 * treated as an answer.
 *
 * `relative` lifts it over the row's link, so the verdict tooltip still shows.
 */
function Score({ fit }: { fit?: Fit }) {
  return fit?.reasoned ? (
    <span
      class="relative block font-display text-lg font-600 leading-none"
      style={`color:${FIT_COLOUR[fit.level]}`}
      title={fit.verdict || 'Fit against your record'}
    >
      {fit.score}
    </span>
  ) : (
    <span class="block font-mono text-[0.62rem] uppercase tracking-[0.12em] text-ink-faint">not read</span>
  );
}

/** This row's own part in an assess run: waiting, being read, read, failed with a way to try again, or a button to start. */
function RowAssess({ job }: { job: JobDetail }) {
  const row = assess.value[job.id];
  const label = 'mt-1.5 block font-mono text-[0.62rem] uppercase tracking-[0.12em]';

  if (row?.state === 'queued') return <span class={`${label} text-ink-faint`}>queued</span>;
  if (row?.state === 'done') return <span class={label} style={`color:${FIT_COLOUR.green}`}>read</span>;
  if (row?.state === 'running') {
    return (
      <BusyButton busy class={button({ size: 'sm', busy: true, class: 'relative mt-1.5' })}>
        Reading
      </BusyButton>
    );
  }

  if (row?.state === 'failed') {
    return (
      <div class="relative mt-1.5 flex flex-col items-end gap-1">
        <span class="line-clamp-2 max-w-[16rem] text-xs leading-snug" style={`color:${FIT_COLOUR.red}`} title={row.error}>
          {row.error}
        </span>
        <button
          type="button"
          class={button({ size: 'sm' })}
          disabled={working.value}
          onClick={() => void readRows([job])}
        >
          Retry
        </button>
      </div>
    );
  }

  return canAssess(job) ? (
    <button
      type="button"
      class={button({ size: 'sm', class: 'relative mt-1.5' })}
      disabled={working.value}
      onClick={() => void readRows([job])}
    >
      Assess
    </button>
  ) : null;
}

/**
 * One advert.
 *
 * The title is a link rather than a button because an advert is a page: middle
 * click opens it in a tab, and back returns to the inbox without the panel
 * having to remember anything. It is stretched over the row (`after:`) so the
 * whole row still opens it, with the application link and the buttons lifted
 * above that with `relative`.
 */
function Row({ job }: { job: JobDetail }) {
  const fit = fitOf(job);
  const stopped = blockers(fit);
  const application = taken.value.get(job.id);

  return (
    <div
      data-job-row={job.id}
      class={`relative flex w-full items-center gap-4 border border-line px-4 py-3 text-left transition-colors hover:border-amber ${
        /* Dimmed rather than hidden. The record is what makes a row
           unreachable, and the record changes: a notice period served or a
           visa granted turns these back into jobs, so they stay on the page
           where that is visible. */
        stopped.length ? 'bg-hull opacity-60' : 'bg-hull-2'
      }`}
    >
      <div class="min-w-0 flex-1">
        <a href={`/dashboard/jobs/${encodeURIComponent(job.id)}`} class="block min-w-0 after:absolute after:inset-0">
          <span class="block truncate text-sm font-600 text-ink">{job.title || 'Untitled advert'}</span>
          <span class="mt-0.5 block truncate text-xs text-ink-dim">
            {[job.company, job.location].filter(Boolean).join(' · ') || 'No employer or place stated'}
          </span>
        </a>
        {job.closedAt && (
          <span class="mt-1 block font-mono text-[0.62rem] uppercase tracking-[0.12em]" style={`color:${FIT_COLOUR.red}`}>
            Closed
          </span>
        )}
        {stopped.length > 0 && (
          <span
            class="mt-1 block truncate font-mono text-[0.62rem] uppercase tracking-[0.12em]"
            style={`color:${FIT_COLOUR.red}`}
          >
            {`cannot take: ${stopped.map((key) => CONSTRAINT_LABEL[key].toLowerCase()).join(', ')}`}
          </span>
        )}
        {/* An application already made from this row. It reads as the state it
            is in rather than as "applied", because a draft nobody sent and an
            interview booked are not the same news. A link, and no Assess button
            beside it: the decision has been made. */}
        {application && (
          <a
            href={`/dashboard/cv/${encodeURIComponent(application.id)}`}
            class="relative mt-1 block truncate font-mono text-[0.62rem] uppercase tracking-[0.12em] hover:underline"
            style={`color:${FIT_COLOUR.green}`}
          >
            {`application: ${application.status || 'draft'}`}
          </a>
        )}
      </div>
      <div class="shrink-0 text-right">
        {/* The score, where the choosing happens. A number nobody can see is a
            number nobody bought. It is drawn in the fit palette but it never
            reorders anything: `byReachability` decides that. */}
        <Score fit={fit} />
        <span class="block font-mono text-[0.68rem] text-ink-dim">{salaryOf(job)}</span>
        <span class="mt-0.5 block font-mono text-[0.62rem] text-ink-faint">
          {job.posted ? fmt(job.posted) : 'no date'}
        </span>
        <RowAssess job={job} />
      </div>
    </div>
  );
}

function Pager() {
  if (total.value <= PER_PAGE) return null;

  const from = at.value * PER_PAGE;
  const turn = (by: number): void => {
    page.value = at.value + by;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div class="mt-4 flex items-center justify-between gap-4 border-t border-line pt-4">
      <button type="button" class={button({ size: 'sm' })} disabled={at.value === 0} onClick={() => turn(-1)}>
        Back
      </button>
      <p class="font-mono text-[0.68rem] text-ink-faint">
        {`${from + 1} to ${Math.min(from + PER_PAGE, total.value)} of ${total.value}`}
      </p>
      <button
        type="button"
        class={button({ size: 'sm' })}
        disabled={at.value >= pages.value - 1}
        onClick={() => turn(1)}
      >
        More
      </button>
    </div>
  );
}

export default function InboxApp() {
  useEffect(() => {
    /* The scheduler, a pack run and a second tab all write to this inbox.
       Thirty seconds is well under the time an assessment takes, so a row's
       verdict lands on screen about when it lands on the row. Skipped while
       this tab is reading rows itself: the run refreshes the list when it
       ends, and a refresh half way would reshuffle rows under the reader. */
    const stop = boot(load, { poll: () => (working.value ? Promise.resolve() : load()) });

    // `a` assesses the focused row. The key is declared once in
    // scripts/shortcuts.ts and arrives here as an event; the row is whichever
    // one holds focus, its link or its own button.
    const onAssess = () =>
      assessFocused((document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-job-row]')?.dataset.jobRow);
    addEventListener('shortcut:assess', onAssess);

    return () => {
      stop();
      removeEventListener('shortcut:assess', onAssess);
    };
  }, []);

  return (
    <div class="grid grid-cols-1 gap-8 xl:grid-cols-[22rem_minmax(0,1fr)] xl:items-start">
      <SidePanel />

      <div>
        <Filters />
        <p class="mb-3 text-sm text-ink-faint">{status.value}</p>
        <div class="grid grid-cols-1 gap-2">
          {onScreen.value.map((job) => (
            <Row key={job.id} job={job} />
          ))}
        </div>
        <Pager />
      </div>
    </div>
  );
}
