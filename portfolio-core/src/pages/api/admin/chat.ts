import type { APIRoute } from 'astro';
import { eventStream, fail, readJsonBody, sameOriginOk, clientId } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { rateLimit, LIMITS } from '../../../lib/rate-limit';
import { LLM_HINT, turnBudget, upstream } from '../../../lib/llm';
import {
  addUsage,
  buildJobProposal,
  coerceAsk,
  coerceSteps,
  promptFor,
  NO_USAGE,
  ROLE_AGENTS,
  READ_RESOURCES,
  ownerInstructions,
  toContents,
  PANEL_PROMPT,
  WRAP_UP,
  type BrowserStep,
  type ChatUsage,
  type Part,
} from '../../../lib/chat';
import { applicationRows } from '../../../lib/chat-route/readers';
import { PANEL_DENIES, PANEL_RESOURCES, pairedCaller, toolsFor } from '../../../lib/chat-route/caller';
import { streamModel, thinkingFor } from '../../../lib/chat-route/model-stream';
import { browserProposal, picture, runApprovedSteps } from '../../../lib/chat-route/browser';
import { READ_TOOLS, ROUTING, deleteProposal, editProposal, readingTool } from '../../../lib/chat-route/tools';

/* The readers, the model call and the tools live in `lib/chat-route/`. These
   stay importable from this path, which is where `scripts/test-chat.mjs` loads them. */
export { applicationRows, PANEL_RESOURCES, toolsFor, thinkingFor, ROUTING };

export const prerender = false;

/**
 * The dashboard assistant.
 *
 * Reads happen here, in the loop, because they are safe: everything the tools
 * can reach is already on a screen the caller is signed in to. Edits to what
 * the owner has written do not happen here at all — a `propose_*` call ends the
 * loop and hands a diff back to the browser, and the browser sends the approved
 * result through the ordinary admin routes, which validate the shape and record
 * the edit.
 *
 * `run_role` is the one carve-out and it is worth stating exactly, because the
 * line above used to read "no code path in this file saves anything". It runs
 * the pipeline's own steps — the fit assessment, the tailoring, the adversarial
 * read — and each of those stores its answer where the dashboard already reads
 * it. What it writes is the pipeline's working, never the owner's prose: a
 * verdict on an advert, a draft nobody has sent, findings about that draft.
 * `browser_read` with `save` set has worked this way since captures existed,
 * for the same reason. The rule that holds is the narrower and more useful one:
 * **nothing the model writes leaves this dashboard.** A draft is still read by
 * a person, and Submit is still a human finger.
 *
 * It reaches those steps by calling the sibling routes in process rather than
 * by reimplementing them. That is not a shortcut: the rate limit, the fit
 * cache, the coercion and the audit trail all live in those routes, and a
 * second copy of any of them here would be a second answer to the same
 * question.
 *
 * The same split governs the relay. `browser_open` and `browser_read` queue a
 * command and wait for it, because looking at a page is a read. `click` and
 * `type` are never queued from a tool call at all: they arrive back as
 * `approved`, on the request AFTER the human said yes to them, and this route
 * runs that sequence and then asks the model to explain what happened. So the
 * model can compose an action and it can describe one, but it cannot be the
 * thing that starts it.
 *
 * Absent from `ROUTE_SCOPES`, so no agent token can reach it. That is the right
 * default and not an oversight: this route reads the private record and can
 * describe an edit to any part of it, which is broader than any single scope,
 * and a credential minted for one narrow job should not inherit all of them
 * through a chat box.
 *
 * @see ../../../lib/chat.ts — the tools, the diff and the proposal shape
 * @see ../../../lib/chat-route/ for the readers, the model call and the tools this route runs
 */

/* -------------------------------------------------------------------------- */
/* route                                                                       */
/* -------------------------------------------------------------------------- */

interface ChatBody {
  messages?: { role?: string; text?: string }[];
  /**
   * A browser sequence the human has just approved in the panel.
   *
   * It arrives with the next message rather than through a route of its own so
   * that running it and reporting on it are one turn: the model sees what
   * actually happened and answers about it, instead of the panel printing a raw
   * result nobody explains.
   */
  approved?: { steps?: unknown };
  /**
   * Standing instructions the owner set in the client, appended to the system
   * prompt for this turn only. Stored in the client rather than here because
   * the dashboard and each paired browser want different ones — the panel is
   * used beside job adverts and the dashboard is not.
   */
  instructions?: string;
}

/** What the assistant did, echoed back so the panel can show its working. */
interface CallRecord {
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  error?: string;
  /* How long it took. A browser tool waits on a real browser, so "which step
     was slow" is the first question when a turn runs out of time, and it is
     unanswerable after the fact unless it is measured here. */
  ms?: number;
}

/* Open, read, scroll, look, check the fit, read again, answer is seven rounds
   before the model has said anything, and the turn's own deadline stops it long
   before this number does. It is a backstop against a model that loops, not the
   budget: the budget is `deadline` and the reserve computed against it.

   Twelve rather than eight because the browser verbs multiplied and the queue
   stopped being the slow part: a command used to wait up to a second and a half
   to be picked up and now arrives in about a quarter of one, so several steps
   fit in the time one used to. */
const MAX_ROUNDS = 12;

export const POST: APIRoute = async ({ request }) => {
  /* Two callers. A signed-in person on the dashboard, and the Page Relay side
     panel holding a device secret. The second gets a narrower assistant — see
     `PANEL_RESOURCES` — and is limited per pairing rather than per address,
     because the pairing is the subject being limited. */
  const paired = await pairedCaller(request);
  if (paired === 'invalid') {
    return fail(401, "This browser's pairing is not valid any more. Pair it again from the dashboard.");
  }

  const panel = paired !== 'none';

  /* The origin check guards the COOKIE path, and only that path. It and the
     CSRF token exist to stop a third-party page riding a session the browser
     attaches by itself; a caller presenting a device secret is riding nothing —
     it had to be holding the secret, and its origin is `chrome-extension://…`,
     which matches no host and never will.
       Checked in this order rather than up front, because up front is where it
     was, and it rejected every request the extension made: the panel runs in a
     browser that is often signed in to the dashboard as well, so Chrome
     attaches the session cookie to a request that never asked for it, and the
     bearer-without-cookie escape hatch in `sameOriginOk` stops applying.
       Same reasoning, same shape as the extension's verbs on `pair`, `ingest`
     and `commands`, all of which omit this check for the same reason. */
  if (!panel) {
    if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

    const guard = await requireAdmin(request);
    if ('error' in guard) return guard.error;
  }

  const allowed = panel ? PANEL_RESOURCES : READ_RESOURCES;
  const tools = toolsFor(allowed);

  const limit = await rateLimit('generate', panel ? `pair:${paired}` : clientId(request), LIMITS.generate);
  if (!limit.allowed) return fail(429, `Too many messages. Try again in ${limit.retryAfter} seconds.`);

  /* Bound here rather than read inside the stream: the null check has to
     narrow the value the closure below captures, and a fresh read in there
     would not carry that narrowing. */
  const up = upstream();
  if (!up) return fail(503, `No model service is configured, so the assistant cannot run. ${LLM_HINT}`);

  const body = await readJsonBody<ChatBody>(request, 256 * 1024);
  const history = (body?.messages ?? [])
    .filter((m) => typeof m?.text === 'string' && m.text.trim())
    .slice(-20);

  if (!history.length) return fail(400, 'Nothing to answer.');

  /* Which playbooks go with this conversation is read off what the owner has
     said. A browser is in play whatever they said when the caller IS the panel,
     or has just approved a sequence. @see `promptFor`. */
  const ownerWords = history
    .filter((m) => m.role !== 'model')
    .map((m) => m.text)
    .join('\n');
  const base = promptFor(ownerWords, panel || Boolean(body?.approved));
  const prompt = panel ? `${base}\n\n${PANEL_PROMPT}` : base;

  /* Last, so the owner's own instructions are read against a prompt that has
     already said what this assistant cannot do. @see `ownerInstructions`. */
  const standing = ownerInstructions(body?.instructions);
  const system = standing ? `${prompt}\n\n${standing}` : prompt;

  // What each message is allowed to cost is `toContents`'s business.
  const contents = toContents(history);

  /* Everything above answers in JSON, because a request that never started is
     not a conversation. From here on the reply is a stream of events, and the
     browser tells the two apart by the content type. */
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;

      const send = (event: Record<string, unknown>): void => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          // The reader went away mid-turn. Stop writing; the loop checks `open`.
          open = false;
        }
      };

      /* A tool call is announced when it starts and again when it finishes, both
         under the same index, so the panel can show "reading the record" while
         the record is being read rather than only once it already has been. */
      const calls: CallRecord[] = [];
      const announce = (record: CallRecord): number => {
        const index = calls.push(record) - 1;
        send({ t: 'tool', i: index, name: record.name, args: record.args });
        return index;
      };
      const settle = (index: number, record: CallRecord): void => {
        send({
          t: 'tool',
          i: index,
          name: record.name,
          args: record.args,
          result: record.result,
          error: record.error,
          ms: record.ms,
          done: true,
        });
      };

      /* One budget for the whole turn. Every browser tool waits on a real
         browser, and the loop may call several — without a shared clock a
         single turn can outlive the function it runs in.

         Sized to the upstream rather than to the strictest of them. The 55
         seconds is the serverless function's number; against a local model one
         call is allowed 120, so a single slow round was permitted to outlive
         the turn containing it and the reserve below could not be honoured.
         @see `turnBudget`. */
      const deadline = Date.now() + turnBudget(upstream());

      /* Whether this turn ended by putting a card in front of the human. It
         outlives the round loop because the "I could not finish that" fallback
         below has to know: a proposal IS the answer, and a turn that ends on
         one has said what it had to say without writing a word. */
      let handed = false;

      /* Where the relay currently is, as far as this turn knows. Only ever set
         from something the browser actually reported. */
      let atUrl = '';

      /* Rounds are separated by a blank line in the transcript. Without it, text
         said before a tool call runs straight into the text said after it. */
      let spoke = false;

      /* What the turn has cost so far, a round at a time. Sent with `done`, so
         it is read there rather than reconstructed from the transcript. */
      let usage: ChatUsage = NO_USAGE;

      /* Whether the turn has reached a role or a page, after which every round
         thinks. The first one does regardless: it decides what the turn is.
         @see `ROUTING`. */
      let composing = false;

      try {
        /* An approved sequence runs BEFORE the model is asked anything, and its
           outcome is handed over as an ordinary turn. The model is not consulted
           about whether to run it — the human already decided that — it is only
           asked to explain what came back. */
        if (body?.approved) {
          const steps = coerceSteps(body.approved.steps);
          if ('error' in steps) {
            send({ t: 'error', v: (steps as { error: string }).error });
            controller.close();
            return;
          }

          const record: CallRecord = { name: 'approved_steps', args: { steps: steps as BrowserStep[] } };
          const index = announce(record);
          record.result = await runApprovedSteps(steps as BrowserStep[], deadline);
          settle(index, record);

          contents.push({
            role: 'user',
            parts: [
              {
                text:
                  'The steps I approved have now run in my browser. Here is exactly what happened, in order. ' +
                  'Tell me the outcome in a sentence or two, and say what is left to do if it stopped early.\n' +
                  JSON.stringify(record.result).slice(0, 8_000),
              },
            ],
          });
        }

        /* The longest round so far, which is what the reserve below is built
           from. A flat fifteen seconds was sized for a fast hosted model, and
           against a local one — where a single round can take twenty — it meant
           the check fired after round one every time and the assistant could
           never take a second step. Measuring instead of guessing lets a fast
           model use all eight rounds and a slow one use as many as genuinely
           fit, without either number being written down. */
        let slowestRound = 0;

        /* Which limit ended the loop, recorded where it happens rather than
           inferred afterwards. Inferring it was wrong on its first outing: the
           loop stops a whole reserve SHORT of the deadline, so a turn killed by
           the clock still has eight to twenty-five seconds on it and reads as
           having run out of rounds. Defaults to `steps` because falling out of
           the `for` is exactly that. */
        let stoppedFor: 'time' | 'steps' | 'closed' = 'steps';

        for (let round = 0; round < MAX_ROUNDS; round++) {
          /* Another model call plus the tool call after it will not fit. Stop
             cleanly with whatever has been said rather than being killed
             mid-answer. The floor keeps the very first estimate honest: one fast
             round is not evidence that the next one will be fast. */
          const reserve = Math.max(8_000, Math.min(slowestRound * 1.5, 25_000));
          if (round > 0 && Date.now() > deadline - reserve) {
            stoppedFor = 'time';
            break;
          }
          if (!open || request.signal.aborted) {
            stoppedFor = 'closed';
            break;
          }

          const startedRound = Date.now();

          /* The last round answers instead of reaching for a tool it does not
             have. @see `WRAP_UP` — this is the round it exists for. */
          const last = round === MAX_ROUNDS - 1;
          if (last) contents.push({ role: 'user', parts: [{ text: WRAP_UP }] });

          let said = false;
          const { parts, usage: spent } = await streamModel(
            contents,
            up,
            system,
            last ? [] : tools,
            (delta) => {
              if (!said && spoke) send({ t: 'text', v: '\n\n' });
              said = true;
              spoke = true;
              send({ t: 'text', v: delta });
            },
            round === 0 || composing,
          );
          usage = addUsage(usage, spent);
          contents.push({ role: 'model', parts });

          const requested = parts.map((p) => p.functionCall).filter((c): c is NonNullable<typeof c> => Boolean(c));
          if (!requested.length) break;
          composing ||= requested.some((call) => !ROUTING.has(call.name));

          /* Reads are answered and the loop continues. A proposal ends the turn —
             it is a question for the human, and there is nothing to tell the model
             until they answer it. A proposal that could not be built is not an
             error for the user: it is a correction for the model, so it goes back
             as a tool response and the loop runs again. */
          let proposed = false;
          const responses: Part[] = [];

          /* Screenshots taken this round, added after the tool answers so the
             model reads what it asked for and then sees what came back. */
          const pictures: Part[] = [];

          for (const call of requested) {
            const args = call.args ?? {};
            const record: CallRecord = { name: call.name, args };
            const index = announce(record);

            try {
              if (READ_TOOLS.has(call.name)) {
                // Not offering a tool does not stop a model naming it.
                if (panel && PANEL_DENIES.has(call.name)) throw new Error(`${call.name} is not available in this panel.`);
                const result = await readingTool(request, call.name, args, allowed, deadline, panel ? paired : '', ownerWords);

                // Whatever the browser last said it was looking at, for the card. Only a
                // browser tool says: a stored row has a url too, and it is not this page.
                const seen = (result as Record<string, unknown> | null)?.url;
                if (call.name.startsWith('browser_') && typeof seen === 'string' && seen) atUrl = seen;

                record.result = result;

                /* A screenshot is split in two on the way back. The tool answer
                   says a picture was taken and where from; the picture itself
                   goes into the next user turn as an image part, because a
                   `functionResponse` holding a data URL is, to the model, a very
                   long string it cannot see. The panel gets the whole thing and
                   shows the thumbnail. @see `shot` in the extension's
                   `commands.js`. */
                const carried = (result as Record<string, unknown> | null)?.image !== undefined;
                if (carried) {
                  /* The image comes OUT of the tool answer whether or not it
                     survived `picture` — a data URL left in a `functionResponse`
                     is, to the model, a megabyte of characters it cannot see,
                     and the one that failed the check is the one most likely to
                     be the megabyte. */
                  const shot = picture(result);
                  if (shot) pictures.push(shot);

                  responses.push({
                    functionResponse: {
                      name: call.name,
                      response: {
                        result: {
                          ...(result as Record<string, unknown>),
                          image: shot ? '(shown below)' : '(the picture did not come back in a form I can look at)',
                        },
                      },
                    },
                  });
                } else {
                  responses.push({ functionResponse: { name: call.name, response: { result } } });
                }
              } else if (
                call.name === 'propose_edit' ||
                call.name === 'propose_delete' ||
                call.name === 'propose_job' ||
                call.name === 'propose_browser' ||
                call.name === 'ask_user'
              ) {
                /* Belt and braces: the panel is not offered these tools at all,
                   so reaching here means the model invented the name.

                   The refusal REDIRECTS rather than just refusing, because a
                   dead end is what produced the worst behaviour seen from this
                   route: told only that it could not do the thing, a model
                   answered by writing an approval card in prose — "review the
                   details below, once you approve, the job will be added" —
                   with nothing to approve and nothing added. A tool error is a
                   correction the model gets to act on in the next round, so it
                   is worth spending it on the name of the tool that works. */
                /* `ask_user` is not on that list: it performs nothing, so the
                   panel renders its card exactly as the dashboard does. */
                if (panel && call.name !== 'propose_browser' && call.name !== 'ask_user') {
                  throw new Error(
                    call.name === 'propose_job'
                      ? 'There is no proposal card in this panel, so nothing you write here can be approved or saved — never tell the owner otherwise. To put the advert on screen into the Jobs inbox, call browser_read with save set to true: that stores the page and files it as a job. Do that now instead.'
                      : 'There is no proposal card in this panel, so nothing you write here can be approved or saved — never tell the owner otherwise. Changes to the record are made in the dashboard: say which panel does it and what to change.',
                  );
                }

                const proposal =
                  call.name === 'propose_edit'
                    ? await editProposal(args)
                    : call.name === 'propose_delete'
                      ? await deleteProposal(args)
                      : call.name === 'propose_job'
                        ? buildJobProposal(args, String(args?.reason ?? '').slice(0, 400))
                        : call.name === 'ask_user'
                          ? coerceAsk(args)
                          : browserProposal(args, atUrl);

                proposed = true;
                handed = true;
                send({ t: 'proposal', v: proposal });
              } else {
                throw new Error(`Unknown tool "${call.name}".`);
              }
            } catch (error) {
              const message = (error as Error).message;
              record.error = message;
              responses.push({ functionResponse: { name: call.name, response: { error: message } } });
            }

            settle(index, record);
          }

          slowestRound = Math.max(slowestRound, Date.now() - startedRound);

          if (proposed) break;
          contents.push({ role: 'user', parts: responses });

          /* The pictures go in as their own turn rather than beside the tool
             answers: Gemini refuses a `user` turn that mixes `functionResponse`
             parts with anything else, and the OpenAI mapping wants a separate
             message for the same reason. */
          if (pictures.length) {
            contents.push({
              role: 'user',
              parts: [{ text: 'This is what that page looks like right now.' }, ...pictures],
            });
          }
        }

        /* Only reachable now by running out of TIME rather than out of rounds:
           the last round is spent answering. A turn killed by the deadline has
           said nothing and has no round left to say it in, and an empty answer
           with no reason for it is the worst thing to leave on screen.

           A turn that ended on a card is not that turn. `ask_user` made this
           visible — a question needs no preamble, so the common case is a card
           with no prose in front of it — but every proposal could hit it, and
           "I could not finish that" printed under a card that is sitting there
           waiting to be approved is worse than saying nothing at all. */
        /* Naming what already landed is the whole of this branch's job.

           It used to say "the number of steps allowed" whatever had happened,
           and that was wrong twice over on the turn that exposed it: the cause
           was the clock rather than the round count, and two assessments had
           already run, cost two model calls and been written to their rows. A
           person was told their turn failed while the work sat finished in the
           database, and the advice — narrow the question — was the opposite of
           what to do, because a stored verdict is re-read for free. */
        if (!spoke && !handed) {
          const finished = calls.filter((call) => call.result !== undefined && !call.error);
          const done = finished
            .filter((call) => call.name === 'run_role')
            .map(
              (call) =>
                `${ROLE_AGENTS[String(call.args.role ?? '')]?.name ?? 'A role'} on ${String(call.args.jobId ?? call.args.applicationId ?? '')}`,
            );

          const ranOut = stoppedFor === 'closed' ? 'room' : stoppedFor;
          send({
            t: 'text',
            v: done.length
              ? `I ran out of ${ranOut} before writing the answer, but the work finished and is stored: ${done.join('; ')}. Ask again and I will read the saved result rather than paying for it twice.`
              : finished.length
                ? `I ran out of ${ranOut} before writing the answer. ${finished.length} ${finished.length === 1 ? 'step' : 'steps'} completed and nothing was left half-done. Ask for less at once.`
                : `I ran out of ${ranOut} before I could answer. Try asking for one thing at a time.`,
          });
        }
        send({ t: 'done', usage });
      } catch (error) {
        send({ t: 'error', v: (error as Error).message });
      } finally {
        open = false;
        try {
          controller.close();
        } catch {
          // Already closed because the reader went away. Nothing to do.
        }
      }
    },
  });

  return eventStream(stream);
};
