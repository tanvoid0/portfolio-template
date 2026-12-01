#!/usr/bin/env node
/**
 * Turns an imported advert into everything needed to apply to it.
 *
 *   pnpm pack:apply imported-globex-support-engineer
 *   pnpm pack:apply <jobId> <jobId> ... [--out DIR] [--letter] [--review] [--redraft]
 *
 * ## Why this exists
 *
 * Four steps, always the same four, always in this order: read the advert off
 * the job inbox, generate a CV tailored to it, save that as an application so
 * the verdict and the document live together, and render the files a portal
 * will ask for. Done by hand it is easy to get wrong and to pay for twice.
 *
 * `--review` adds a fifth: an adversarial read of what was just written, by a
 * different prompt with the finished document in front of it. That is a separate
 * call rather than a stricter instruction to the generator, because the
 * generator already has the instruction, already checks its own output, and can
 * still claim something that is nowhere in the record.
 * Blocking findings are printed after the files are written. They are printed,
 * never applied: nothing in this script rewrites a document.
 *
 * `--redraft` closes that gap where it is worth closing. It implies `--review`,
 * and it drafts a second time with the first read back's findings as the
 * instruction, then reads that draft back too. Two calls become four, so it is a
 * flag rather than the default, and it is the right flag for anything actually
 * being sent: a first draft answering nobody is how a claim the record cannot
 * evidence reaches an employer. `--review` alone still means read it back once
 * and tell me.
 *
 * ## What it writes
 *
 * An application row per job, `status: 'draft'`, keyed on the job id with the
 * `imported-` prefix dropped. Its `notes` carry the stored fit verdict and the
 * `unsupported` list, because those are the two things a person needs in front
 * of them before deciding to send it and neither survives anywhere else.
 *
 * **`unsupported` is the line to read.** Each entry is a claim the CV makes
 * that the record cannot evidence. Empty is the normal case. A non-empty one is
 * not a formatting problem, it is a sentence going to an employer with nothing
 * behind it, and it is what gets asked about in the interview.
 *
 * Nothing here applies to anything. It prepares; a person sends.
 *
 * ## Credentials
 *
 * `PORTFOLIO_TOKEN` from `.env`, which is the credential this actually wants.
 * Every route it calls, jobs, generate, critique and applications, is one an
 * agent token reaches at its own scope; none of them is behind the dashboard
 * password. Demanding a session anyway meant a person had to type a password
 * into a terminal before an agent could draft anything, for no gain in safety.
 *
 * `COOKIE` and `CSRF` are still read, from the environment and then from
 * `JOB/session.env`, for a run that already has a session exported. `drive.mjs`
 * genuinely needs one, because the command queue takes no token; this does not.
 * `JOB/` is gitignored. `lib/credentials.mjs` finds all of it, the same way for
 * every script here, and with neither says which command mints one.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { apiClient } from './lib/credentials.mjs';

/* A dropped connection is one job's failure, not the batch's: `api` returns it
   as `{ ok: false, error }` rather than throwing. */
const api = apiClient();

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : fallback;
};

const out = flag('out', 'JOB/out');
const wantLetter = argv.includes('--letter');
const wantRedraft = argv.includes('--redraft');
/* A redraft with nothing to answer is just a second draft, so the read back
   comes with it rather than being asked for twice. */
const wantReview = argv.includes('--review') || wantRedraft;
/* Two, and the ceiling is deliberate. A writer and a reviewer with no round
   limit is how an evening disappears, and the third round has never yet said
   anything the second did not. */
const rounds = wantRedraft ? 2 : 1;
const ids = argv.filter((arg, i) => !arg.startsWith('--') && !argv[i - 1]?.startsWith('--'));

if (!ids.length) {
  console.error('Usage: pnpm pack:apply <jobId> [<jobId> ...] [--out DIR] [--letter] [--review] [--redraft]');
  console.error('Job ids come from GET /api/admin/jobs.');
  process.exit(1);
}

mkdirSync(out, { recursive: true });

let failed = 0;

for (const id of ids) {
  const { job, error } = await api(`/api/admin/jobs?id=${encodeURIComponent(id)}`);
  if (!job) {
    /* The route's own answer, not a guess: a refused token reads as "no such
       advert" otherwise, and the message naming the fix is thrown away. */
    console.error(`${id}: ${error ?? 'no such advert in the inbox.'}`);
    failed += 1;
    continue;
  }

  const kinds = wantLetter ? ['cv', 'letter'] : ['cv'];
  const documents = {};
  const fit = job.fit ?? {};
  let unsupported = [];
  let blockers = [];
  let application = null;

  /**
   * What the last read back found, per kind, and the whole reason there is a
   * second round.
   *
   * Without it the Writer and the Recruiter are not a loop, they are two
   * buttons. The Recruiter files "these bullets claim what the record cannot
   * evidence", the Writer regenerates from the same record and the same advert
   * knowing nothing of it, and whether the fabrication comes back is chance.
   * The dashboard has fed the findings into the next tailoring since the day it
   * was noticed; this script printed them and drafted again from scratch.
   *
   * A draft answering a review can introduce a fresh fabrication while it does
   * so, which is why the read back runs again after the last draft rather than
   * only between drafts.
   */
  const answers = {};

  for (let round = 1; round <= rounds; round += 1) {
    let regressed = false;

    for (const kind of kinds) {
      const reply = await api('/api/admin/generate', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          jobAd: job.description,
          company: job.company,
          role: job.title,
          ...(answers[kind] ? { notes: answers[kind] } : {}),
        }),
      });

      if (!reply?.ok || !reply.document) {
        console.error(`${id}: ${kind} generation failed. ${String(reply?.error ?? '').slice(0, 300)}`);
        failed += 1;
        regressed = true;
        /* Round one has nothing to fall back on. A later round keeps the draft
           it already has rather than losing it to a failed answer. */
        if (round === 1) documents[kind] = null;
        continue;
      }

      documents[kind] = reply.document;
      if (kind === 'cv') unsupported = reply.unsupported ?? [];
    }

    if (regressed && round > 1) break;
    if (!documents.cv) break;

    /**
     * Rename the documents the way a person would.
     *
     * The model picks `filename`, and it picks inconsistently: one advert came
     * back `Alex_Sample_CV_Initech` and the next `Alex_Sample_CV_Software_
     * Engineer`. Two problems in one. A recruiter opening an attachment
     * sees the filename before anything else, and a row of underscores reads as
     * machine output rather than as somebody's CV. And naming by ROLE rather than
     * employer collides: two companies both hiring a "Software Engineer" write
     * over each other's file in the output directory, silently, so the wrong CV
     * gets attached to the right job.
     *
     * Company is the discriminator that actually differs per application, and
     * spaces are what a person types.
     */
    /* Windows forbids these nine in a filename, and a run of spaces reads as a
       mistake rather than a name. */
    const tidy = (value) =>
      value
        .replace(/[\\/:*?"<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    const who = documents.cv.header?.name ?? '';
    if (who && job.company) {
      documents.cv.filename = tidy(`${who} CV - ${job.company}`);
      if (documents.letter) documents.letter.filename = tidy(`${who} Cover Letter - ${job.company}`);
    }


    /* The advert's own reference, so a reply naming it can be matched back. */
    const reference = job.url?.match(/jobs\/view\/(\d+)/)?.[1];
    /* Where the advert came from, read off its own URL rather than assumed. Naming
       LinkedIn regardless is wrong for an advert imported from an employer's
       board. The board is the thing to name,
       because it is where a follow-up would go back to. */
    const host = (() => {
      try {
        return new URL(job.url ?? '').hostname.split('.').slice(-2).join('.');
      } catch {
        return '';
      }
    })();
    const source = reference ? 'LinkedIn' : host || 'unknown';

    application = {
      id: id.replace(/^imported-/, ''),
      company: job.company,
      role: job.title,
      reference: reference ? `LinkedIn ${reference}` : job.url || '',
      jobAd: job.description,
      ...(documents.cv ? { cv: documents.cv } : {}),
      ...(documents.letter ? { letter: documents.letter } : {}),
      status: 'draft',
      source,
      notes: [
        fit.score ? `Fit ${fit.score}/${fit.level}: ${fit.verdict ?? ''}` : 'Not assessed.',
        `Pause: ${(fit.reasonsToPause ?? []).join(' | ') || 'none recorded'}`,
        `Unsupported claims in the CV: ${unsupported.join(', ') || 'none'}`,
      ].join(' '),
    };

    const saved = await api('/api/admin/applications', { method: 'PUT', body: JSON.stringify({ application }) });
    if (!saved?.ok) {
      console.error(`${id}: could not save the application. ${String(saved?.error ?? '').slice(0, 300)}`);
      failed += 1;
      application = null;
      break;
    }

    /**
     * The second reader, and the reason it is a second call.
     *
     * `generate` already forbids introducing a claim the record does not support
     * and already checks its own output for one. A document can still claim
     * something with nothing behind it, which is what a writer
     * marking its own homework looks like. This asks a different prompt, with the
     * document in front of it rather than being written by it.
     *
     * The requirements go over from the verdict already on the row, because the
     * critique route deliberately cannot read the job inbox itself: it is scoped
     * for documents, not for adverts. @see `POST /api/admin/critique`.
     *
     * Findings are printed, never applied. Nothing here rewrites a document.
     */
    blockers = [];
    if (wantReview) {
      for (const kind of kinds) {
        if (!documents[kind]) continue;

        const reply = await api('/api/admin/critique', {
          method: 'POST',
          body: JSON.stringify({
            id: application.id,
            kind,
            jobAd: job.description,
            requirements: fit.requirements ?? [],
          }),
        });

        if (!reply?.ok || !reply.critique) {
          console.error(`${id}: ${kind} critique failed. ${String(reply?.error ?? '').slice(0, 300)}`);
          failed += 1;
          continue;
        }

        const findings = reply.critique.findings ?? [];
        for (const finding of findings) {
          if (finding.blocking) blockers.push(`${kind}/${finding.where}: ${finding.problem}`);
        }
        /* Every finding, not only the blocking ones, because that is what the
           dashboard hands the next tailoring and the two should not disagree
           about what a read back said. */
        answers[kind] = findings
          .map((finding) => `${finding.blocking ? 'Blocking. ' : ''}${finding.where}: ${finding.problem}`)
          .join('\n');
        if (!reply.critique.reasoned) console.error(`${id}: ${kind} ${reply.critique.reason ?? ''}`);
      }
    }

    /* Nothing to answer is the end of it, whatever the round limit says. */
    if (!Object.values(answers).some(Boolean)) break;
  }

  if (!application) continue;

  /* Rendering is `render-document.mjs`'s job and it already knows how to reach
     Chrome. Shelling out keeps one renderer rather than two that drift. */
  for (const kind of kinds) {
    if (!documents[kind]) continue;
    try {
      execFileSync(
        process.execPath,
        ['node_modules/@portfolio/core/scripts/render-document.mjs', application.id, '--kind', kind, '--out', out, '--pdf'],
        { stdio: 'inherit' },
      );
    } catch {
      console.error(`${id}: ${kind} saved but did not render. Run render-document.mjs yourself.`);
      failed += 1;
    }
  }

  console.log(
    `${application.id}  fit ${fit.score ?? '?'}/${fit.level ?? '?'}  unsupported: ${unsupported.join(', ') || 'none'}`,
  );

  /* Loud, and after the render rather than instead of it. The files are still
     wanted; what must not happen is one of them being sent without anybody
     having read this. A blocking finding is a sentence going to an employer with
     nothing behind it, or the plainest signal in the document that a model wrote
     it, and neither is a formatting preference. */
  for (const line of blockers) console.error(`  BLOCKING  ${line}`);
  if (wantReview && !blockers.length) console.log('  reviewed, nothing blocking');
}

if (!existsSync(out)) console.error(`Nothing was written to ${out}.`);
process.exit(failed ? 1 : 0);
