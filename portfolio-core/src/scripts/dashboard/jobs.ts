/**
 * The jobs screens that are still hand-written DOM: one advert, and one advert
 * being edited.
 *
 * Three routes rather than one panel. What each page shares with the rest of
 * the dashboard (session, toasts, confirmation, markdown) comes from
 * `../shell`, so this file only holds what an advert actually is.
 *
 * `/dashboard/jobs`            the inbox, a Preact island: `components/dashboard/inbox/`
 * `/dashboard/jobs/{id}`       one advert: read it, assess it, take it to a CV
 * `/dashboard/jobs/{id}/edit`  the same advert, correctable
 *
 * The id is in the URL, which is the point of the split: an advert can be
 * bookmarked, reloaded and linked to, and the back button walks the inbox
 * rather than the tabs.
 */

import { $, api, ask, el, fmt, initShell, markdownView, run, toast } from '../shell';
import { wireTidy } from '../format';
import { blockers, CONSTRAINT_KEYS, CONSTRAINT_LABEL, salaryOf } from '../../lib/jobs';
import type { ConstraintVerdict, Fit, FitLevel, JobDetail } from '../../lib/jobs';
import type { Application } from '../../lib/documents';
import { fit as fitPalette } from '@profile/theme';
import { FIT_COLOUR, fetchApplications } from '../../components/dashboard/applications';

/** How full a requirement's bar is drawn. Red is not empty: it is a met bar's opposite, not its absence. */
const FIT_WIDTH: Record<FitLevel, number> = { green: 100, amber: 55, red: 18 };

const FIT_WORD: Record<FitLevel, string> = { green: 'met', amber: 'partial', red: 'not met' };

/* A constraint is not a third band of the same scale, so it does not borrow the
   fit palette's middle colour. `unknown` is the advert being silent, which is
   neither good news nor bad, and drawing it amber would read as a warning about
   something nobody has looked at. */
const STOP_COLOUR: Record<ConstraintVerdict, string> = {
  yes: fitPalette.good,
  no: fitPalette.bad,
  unknown: 'var(--color-ink-faint)',
};

const STOP_WORD: Record<ConstraintVerdict, string> = { yes: 'yes', no: 'no', unknown: 'not stated' };

/** The advert this page is about, read off the markup the route rendered. */
const pageJobId = (): string => $('[data-job-id]').dataset.jobId!;

/** The advert's own line: employer, place, contract, money, date. */
const metaOf = (job: JobDetail): string =>
  [job.company, job.location, job.contract, salaryOf(job), job.posted ? `Posted ${fmt(job.posted)}` : '']
    .filter(Boolean)
    .join(' · ');

/* -------------------------------------------------------------------------- */
/* one advert                                                                  */
/* -------------------------------------------------------------------------- */

function fitList(title: string, hint: string, items: string[], tone: string): HTMLElement | null {
  if (!items.length) return null;

  return el(
    'div',
    {},
    el('p', { class: 'placard text-[0.56rem]' }, title),
    el('p', { class: 'mt-1 text-xs text-ink-faint' }, hint),
    el(
      'ul',
      { class: 'mt-2 space-y-1.5' },
      ...items.map((item) =>
        el(
          'li',
          { class: 'flex gap-2 text-sm leading-relaxed text-ink-dim' },
          el('span', { class: `${tone} font-mono` }, '—'),
          item,
        ),
      ),
    ),
  );
}

function renderFit(fit: Fit): void {
  const section = $('[data-fit]');
  section.hidden = false;

  const colour = FIT_COLOUR[fit.level];

  const dial = section.querySelector<HTMLElement>('[data-fit-dial]')!;
  dial.textContent = String(fit.score);
  dial.style.borderColor = colour;
  dial.style.color = colour;

  const bar = section.querySelector<HTMLElement>('[data-fit-bar]')!;
  bar.style.width = `${fit.score}%`;
  bar.style.background = colour;

  section.querySelector('[data-fit-verdict]')!.textContent = fit.verdict;
  section.querySelector('[data-fit-note]')!.textContent =
    fit.reason ??
    (fit.reasoned
      ? 'Read from the advert against your record and your private record. Nothing here is claimed for you.'
      : 'Keyword read of the advert, not a reasoned one.');

  /* Said in full sentences rather than as a count. "Blocked (2)" is a number to
     go and decode; naming both stops is the whole answer, and the answer is
     usually the reason not to spend the evening. */
  const stopped = blockers(fit);
  const stop = section.querySelector<HTMLElement>('[data-fit-stop]')!;
  stop.hidden = !stopped.length;
  stop.textContent = stopped.length
    ? `You could not take this job as the advert stands. ${stopped
        .map((key) => fit.constraints[key].note || `${CONSTRAINT_LABEL[key]}: no.`)
        .join(' ')} That is separate from the ${fit.score} below, which is still what your record can evidence.`
    : '';

  section.querySelector('[data-fit-constraints]')!.replaceChildren(
    ...CONSTRAINT_KEYS.map((key) => {
      const one = fit.constraints[key];
      return el(
        'div',
        { class: 'flex items-baseline gap-3 border border-line bg-hull-2 px-3 py-2' },
        el(
          'span',
          {
            class: 'shrink-0 font-mono text-[0.62rem] uppercase tracking-[0.12em]',
            style: `color:${STOP_COLOUR[one.verdict]}`,
          },
          STOP_WORD[one.verdict],
        ),
        el(
          'span',
          { class: 'min-w-0 flex-1' },
          el('span', { class: 'block text-sm text-ink' }, CONSTRAINT_LABEL[key]),
          one.note ? el('span', { class: 'block text-xs leading-relaxed text-ink-faint' }, one.note) : null,
        ),
      );
    }),
  );

  section.querySelector('[data-fit-requirements]')!.replaceChildren(
    ...fit.requirements.map((req) =>
      el(
        'div',
        { class: 'flex items-center gap-3' },
        el(
          'span',
          { class: 'h-2 w-24 shrink-0 bg-hull-3' },
          el('span', {
            class: 'block h-full',
            style: `width:${FIT_WIDTH[req.level]}%;background:${FIT_COLOUR[req.level]}`,
          }),
        ),
        el(
          'span',
          { class: 'min-w-0 flex-1' },
          el('span', { class: 'block text-sm text-ink' }, req.requirement),
          req.evidence ? el('span', { class: 'block text-xs text-ink-faint' }, req.evidence) : null,
        ),
        el(
          'span',
          {
            class: 'shrink-0 font-mono text-[0.62rem] uppercase tracking-[0.12em]',
            style: `color:${FIT_COLOUR[req.level]}`,
          },
          FIT_WORD[req.level],
        ),
      ),
    ),
  );

  section.querySelector('[data-fit-lists]')!.replaceChildren(
    ...([
      fitList('Strengths', 'What your record already answers in this advert.', fit.strengths, 'text-signal'),
      fitList('Weaknesses', 'What is thin or absent for this advert.', fit.weaknesses, 'text-caution'),
      fitList('Reasons to join', 'What the advert itself offers.', fit.reasonsToJoin, 'text-signal'),
      fitList('Reasons to pause', 'What to read twice before applying.', fit.reasonsToPause, 'text-amber'),
    ].filter(Boolean) as HTMLElement[]),
  );
}

/** The advert this route names, or an error where the page would have been. */
async function readJob(id: string): Promise<JobDetail> {
  const payload = await api(`/api/admin/jobs?id=${encodeURIComponent(id)}`);
  return payload.job as JobDetail;
}

/**
 * The advert, taken to the CV screen as a new application.
 *
 * A new one every time, deliberately: the alternative is overwriting whichever
 * application happened to be loaded, which is how somebody loses a tailored CV
 * to a mis-click.
 *
 * The application is written before the browser goes anywhere, so it has an id
 * and therefore an address. That is the difference between a CV screen that
 * says which job it is for after a reload and one that has quietly forgotten —
 * nothing about the advert travels in memory or in storage.
 */
async function takeToApplication(job: JobDetail, button: HTMLButtonElement): Promise<void> {
  await run(button, async () => {
    const payload = await api('/api/admin/applications', {
      method: 'PUT',
      body: JSON.stringify({
        application: {
          id: `app-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          company: job.company,
          role: job.title,
          jobAd: job.description,
          source: 'Imported advert',
          /* The row and the employer's page, as fields rather than as a
             sentence in the notes. Both screens can then link back, and the
             inbox can say a row has already been taken up instead of silently
             offering to take it up a second time. */
          jobId: job.id,
          url: job.url || job.externalUrl || '',
          /* And the verdict, if this advert has one. It was paid for, it is
             about this exact advert, and the writer is the one thing that most
             needs it. @see `fitNotes`. */
          fit: job.fit,
          notes: '',
          status: 'draft',
        },
      }),
    });
    location.href = `/dashboard/cv/${encodeURIComponent(payload.application.id)}`;
  });
}

export function initJobDetail(): void {
  const id = pageJobId();
  let job: JobDetail | null = null;
  /** An application already made from this advert, if there is one. */
  let started: Application | null = null;

  const advert = markdownView('', 'max-h-[42rem] overflow-auto border border-line bg-hull-2 p-4 !text-xs');
  $('[data-job-text]').replaceChildren(advert.node);

  const show = (loaded: JobDetail): void => {
    job = loaded;
    document.title = `${loaded.title || 'Advert'}, Jobs`;
    $('[data-job-title]').textContent = loaded.title || 'Untitled advert';
    $('[data-job-meta]').textContent = metaOf(loaded);
    advert.set(loaded.description || '_No advert text was captured._');

    const link = $<HTMLAnchorElement>('[data-job-link]');
    link.href = loaded.url || loaded.externalUrl || '#';
    link.hidden = !(loaded.url || loaded.externalUrl);

    /* A verdict already on the row is shown on arrival. Without this the panel
       stayed hidden until Assess fit was pressed again in the same visit, so an
       advert carrying a full assessment opened looking exactly like one nobody
       had ever read: the list showed a score, the advert's own screen showed
       nothing, and the way to see it again was to press the button that spends
       a model call. It does not spend one, because the route serves a cached
       verdict for unchanged advert text, but nothing on screen said so and the
       button is the one thing here that reads as expensive.

       @see `decorate` on the way out, which writes what the record settles over
       whatever was stored, so what is rendered here is current even when the
       verdict is not. */
    if (loaded.fit) renderFit(loaded.fit);
  };

  /**
   * Whether this advert has already been taken up, and saying so.
   *
   * "Use for CV & letter" makes a new application every time, which is
   * deliberate — the alternative is a mis-click overwriting a tailored CV. What
   * it was missing is the other half: nothing said one already existed, so the
   * way to find work started an hour ago was to guess, and the way to make a
   * second copy of it by accident was to press the obvious button.
   */
  const showStarted = (apps: Application[]): void => {
    started = apps.find((app) => app.jobId === id) ?? null;

    const open = $<HTMLAnchorElement>('[data-job-app]');
    open.hidden = !started;
    const use = $<HTMLButtonElement>('[data-job-use]');

    if (started) {
      open.href = `/dashboard/cv/${encodeURIComponent(started.id)}`;
      open.textContent = `Open application (${started.status || 'draft'})`;
      use.textContent = 'Start a second application';
    }
  };

  initShell({
    onReady: async () => {
      await Promise.all([
        readJob(id).then(show),
        /* Not fatal: the advert is what this page is for. Without this the
           button simply reads as it always did. */
        fetchApplications().then(showStarted).catch(() => {}),
      ]).catch((error) => toast((error as Error).message, 'error'));
    },
  });

  $<HTMLButtonElement>('[data-job-fit]').addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    void run(button, async () => {
      if (!job) return;
      try {
        const payload = await api('/api/admin/jobs', {
          method: 'POST',
          /* The id is what lets the verdict be kept: the route stores it on this
             row and hands it straight back next time rather than paying for it
             again. @see `POST /api/admin/jobs`. */
          body: JSON.stringify({ id: job.id, jobAd: job.description, company: job.company, role: job.title }),
        });
        renderFit(payload.fit as Fit);
      } catch (error) {
        /* Written into the panel as well as toasted, because a failed
           assessment stores nothing: the row keeps no verdict, so a reload
           shows an advert that looks like it was never assessed, and the only
           evidence of what went wrong was a toast that had already faded. That
           is the same silence as an assessment that quietly degraded, and it
           was reached here by a model service that was not running.

           Rethrown so `run` still toasts it and still clears the busy state.
           This adds a trace that survives, it does not replace the report. */
        const section = $('[data-fit]');
        section.hidden = false;
        const stop = section.querySelector<HTMLElement>('[data-fit-stop]')!;
        stop.hidden = false;
        stop.textContent = `This advert was not assessed: ${(error as Error).message} Nothing has been stored, so press Assess fit again once it is fixed.`;
        throw error;
      }
    });
  });

  $<HTMLButtonElement>('[data-job-use]').addEventListener('click', (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    void (async () => {
      if (!job) return;
      /* Only when there is already one. A second application to the same job is
         a real thing to want — a different angle, a re-application months
         later — so this asks rather than refuses. */
      if (
        started &&
        !(await ask(
          `An application for this advert already exists (${started.status || 'draft'}). Start a second one? The first is left alone.`,
          'Start another',
        ))
      ) {
        return;
      }
      await takeToApplication(job, button);
    })();
  });
}

/* -------------------------------------------------------------------------- */
/* editing one advert                                                          */
/* -------------------------------------------------------------------------- */

const jobFields = (): (HTMLInputElement | HTMLTextAreaElement)[] =>
  Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-job-field]'));

/**
 * The stored advert, into the edit form.
 *
 * Each control names the field it carries, so adding one is a line of markup
 * and nothing here.
 */
function fillJobForm(job: JobDetail): void {
  for (const input of jobFields()) {
    const value = job[input.dataset.jobField as keyof JobDetail];
    input.value = value === null || value === undefined ? '' : String(value);
  }
}

/**
 * The form, back into an advert.
 *
 * Salary comes through a number input, which reports an empty box as an empty
 * string. `null` is what the record means by "the advert did not say", and `0`
 * is not the same claim.
 */
function collectJob(job: JobDetail): Record<string, unknown> {
  const edited: Record<string, unknown> = { ...job };

  for (const input of jobFields()) {
    const value = input.value.trim();
    edited[input.dataset.jobField!] =
      (input as HTMLInputElement).type === 'number' ? (value === '' ? null : Number(value)) : value;
  }
  return edited;
}

export function initJobEdit(): void {
  const id = pageJobId();
  const detailHref = `/dashboard/jobs/${encodeURIComponent(id)}`;
  let job: JobDetail | null = null;

  /* The advert is markdown, and the same container renders it whether it was
     just loaded or is being typed into. An advert arrives from a scraper and
     arrives wrong often enough — a title with the board's suffix on it, a
     description that swallowed the similar-jobs rail — that correcting it
     without going back to the page it came from is the point. */
  const preview = markdownView('', 'max-h-[32rem] overflow-auto border border-line bg-hull-2 p-4 !text-xs');
  $('[data-job-preview]').replaceChildren(preview.node);

  initShell({
    onReady: () =>
      readJob(id)
        .then((loaded) => {
          job = loaded;
          document.title = `Editing ${loaded.title || 'advert'}, Jobs`;
          $('[data-job-title]').textContent = loaded.title || 'Untitled advert';
          fillJobForm(loaded);
          preview.set(loaded.description || '_No advert text was captured._');
        })
        .catch((error) => toast((error as Error).message, 'error')),
  });

  const body = $<HTMLTextAreaElement>('[data-job-field="description"]');

  body.addEventListener('input', () => preview.set(body.value));

  /* The advert laid out again, in the advert's own words. What is sent is the
     textarea rather than the stored row, so a correction typed a moment ago is
     laid out with the rest, and what comes back is put in the box and nowhere
     else. @see `POST /api/admin/format`, which refuses any answer whose words
     differ from what it was sent. */
  wireTidy({
    field: body,
    button: $<HTMLButtonElement>('[data-job-format]'),
    revert: $<HTMLButtonElement>('[data-job-revert]'),
    what: 'job advert',
    mode: 'markdown',
    onChange: (text) => preview.set(text),
  });

  /**
   * A `PUT` upserts on the id, which `collectJob` carries, so this updates the
   * row rather than stacking a second one beside it. Everything still goes
   * through `coerceJob` server-side: the dashboard is no more trusted than the
   * scraper was, and it is the same door.
   *
   * A verdict already paid for survives the write. If the advert's wording
   * changed it no longer matches its `fitKey` and is refused on the next read,
   * which is exactly right — it was an assessment of an advert that no longer
   * exists. @see `POST /api/admin/jobs`.
   */
  $<HTMLButtonElement>('[data-job-save]').addEventListener('click', (event) => {
    void run(event.currentTarget as HTMLButtonElement, async () => {
      if (!job) return;
      await api('/api/admin/jobs', { method: 'PUT', body: JSON.stringify({ jobs: [collectJob(job)] }) });
      location.href = detailHref;
    });
  });

  /**
   * The row and nothing else: an application already made from this advert is a
   * separate record with its own copy of the wording, so deleting the row it
   * came from cannot take a tailored CV with it.
   */
  $<HTMLButtonElement>('[data-job-delete]').addEventListener('click', (event) => {
    void run(event.currentTarget as HTMLButtonElement, async () => {
      if (!job) return;
      const label = job.title || 'this advert';
      if (!(await ask(`Delete "${label}"? Applications made from it are not touched.`, 'Delete'))) return;

      await api('/api/admin/jobs', { method: 'DELETE', body: JSON.stringify({ id: job.id }) });
      location.href = '/dashboard/jobs';
    });
  });
}
