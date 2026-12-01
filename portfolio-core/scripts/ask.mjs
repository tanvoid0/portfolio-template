#!/usr/bin/env node
/**
 * One turn with the dashboard assistant, from a terminal.
 *
 *   pnpm ask "Which unassessed rows are worth a read?"
 *   pnpm ask "And the Globex one?" --chat triage-1
 *   pnpm ask - < question.txt              the question on stdin
 *   pnpm ask "..." --json                  {"answer": "...", "usage": {...}}
 *
 * ## Why this exists
 *
 * The assistant is the part of this app that decides: it reads the record and
 * the inbox itself and runs the three roles. Calling it by hand means a session,
 * a CSRF header and an event stream to put back together. This prints the answer
 * as it arrives and, last, one line of what the turn cost: input, output,
 * thinking and cached tokens, and rounds.
 *
 * ## Conversations
 *
 * The route keeps nothing between turns, the client sends the history, and
 * `--chat <id>` is that client. It loads the stored conversation with that id (a
 * new id starts one), sends its question and answer turns, and when the answer
 * has finished saves the exchange back through `/api/admin/chats` in the shape
 * the dashboard writes, so the conversation is there to read or carry on in the
 * panel. Without `--chat` nothing is stored.
 *
 * ## Credentials and failures
 *
 * A session, never a token: no agent token reaches the assistant at any scope.
 * `lib/credentials.mjs` says what to run when there is none.
 *
 * A proposal (an edit, a deletion, an advert, a browser sequence) is not
 * applied here. The route never writes, and approving one is the owner's click
 * in the dashboard; this says one was made.
 *
 * Exit status is 1 when the stream ends without `done`, or when the server
 * refused the turn before it started.
 */
import { loadCredentials } from './lib/credentials.mjs';
import { call, orStdin, parse, sseEvents, wireTurns } from './lib/cli.mjs';

const USAGE = 'pnpm ask "<message>" [--chat <id>] [--json]';

try {
  const { values: flags, positionals } = parse(
    process.argv.slice(2),
    { chat: { type: 'string' }, json: { type: 'boolean' } },
    USAGE,
  );
  const text = orStdin(positionals.join(' ')).trim();
  if (!text) throw new Error(`Usage: ${USAGE}`);

  const creds = loadCredentials({ session: true });

  let stored = { title: '', turns: [] };
  if (flags.chat) {
    const got = await call(creds, `/api/admin/chats?id=${encodeURIComponent(flags.chat)}`);
    if (got.status === 200) stored = got.body.chat;
    else if (got.status !== 404) throw new Error(`Could not read conversation ${flags.chat}. ${got.body?.error ?? `HTTP ${got.status}`}`);
  }

  /* The route keeps the last twenty and refuses a body over 256 KB, so a long
     conversation is cut here rather than turned away there. */
  const messages = [...wireTurns(stored.turns), { role: 'user', text }].slice(-20);
  const sent = await call(creds, '/api/admin/chat', { method: 'POST', body: JSON.stringify({ messages }) });

  /* A request refused before the turn began answers in JSON, not events. */
  if (!sent.stream) throw new Error(sent.body?.error ?? `HTTP ${sent.status}`);

  let answer = '';
  let usage;
  let finished = false;
  let proposal;
  let failed;
  let buffer = '';
  const decoder = new TextDecoder();

  try {
    for await (const chunk of sent.stream) {
      const read = sseEvents(buffer + decoder.decode(chunk, { stream: true }));
      buffer = read.rest;

      for (const event of read.events) {
        const piece = String(event.v ?? '');
        if (event.t === 'text') {
          answer += piece;
          if (!flags.json) process.stdout.write(piece);
        } else if (event.t === 'done') {
          finished = true;
          usage = event.usage;
        } else if (event.t === 'proposal') proposal = event.v?.kind ?? 'unknown';
        else if (event.t === 'error') failed = piece;
      }
    }
  } catch {
    /* A connection that dropped mid-answer is an answer that did not finish,
       and is said so below rather than as "terminated". */
  }

  if (failed || !finished) {
    if (answer && !flags.json) console.log(); // the error should not land on the end of the partial answer
    throw new Error(failed || 'The answer stopped before it finished.');
  }

  answer = answer.trim();

  if (flags.json) {
    console.log(JSON.stringify({ answer, usage, ...(proposal && { proposal }) }));
  } else {
    if (answer) console.log();
    if (proposal) {
      console.error(`The assistant proposed a "${proposal}" change. Nothing was applied: approve it in the dashboard.`);
    }
    const spent = ['input', 'output', 'thinking', 'cached', 'rounds'].map((key) => `${key} ${usage?.[key] ?? 0}`);
    console.error(process.stderr.isTTY ? `\x1b[2musage: ${spent.join(', ')}\x1b[0m` : `usage: ${spent.join(', ')}`);
  }

  if (flags.chat && answer) {
    const line = text.replace(/\s+/g, ' ');
    const chat = {
      id: flags.chat,
      title: stored.title || (line.length > 44 ? `${line.slice(0, 44)}…` : line),
      at: Date.now(),
      turns: [...stored.turns, { role: 'user', text }, { role: 'model', text: answer, usage }],
    };
    const saved = await call(creds, '/api/admin/chats', { method: 'PUT', body: JSON.stringify({ chat }) });
    if (saved.status !== 200) throw new Error(`Answered, but the conversation was not saved. ${saved.body?.error ?? `HTTP ${saved.status}`}`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
