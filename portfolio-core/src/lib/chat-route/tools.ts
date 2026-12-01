import { readApplications, readInbox } from '../records';
import { getSiteContent } from '../content';
import { getPrivateData } from '../private-data';
import { appendAccessLog } from '../tokens';
import { modelSource } from '../documents';
import { keywordFit } from '../jobs';
import { fetchPage } from '../fetch-page';
import {
  buildEdit,
  fit,
  fitPage,
  getPath,
  knownAddress,
  UNKNOWN_ADDRESS,
  DELETE_RESOURCES,
  EDIT_RESOURCES,
  READ_RESOURCES,
  type DeleteResource,
  type EditResource,
  type Proposal,
  type ReadResource,
} from '../chat';
import { READERS } from './readers';
import { runCommand } from './browser';
import { roleTool } from './roles';

/* -------------------------------------------------------------------------- */
/* tool dispatch                                                               */
/* -------------------------------------------------------------------------- */

const isRead = (v: unknown): v is ReadResource => READ_RESOURCES.includes(v as ReadResource);
const isEdit = (v: unknown): v is EditResource => EDIT_RESOURCES.includes(v as EditResource);
const isDelete = (v: unknown): v is DeleteResource => DELETE_RESOURCES.includes(v as DeleteResource);

async function readTool(
  args: Record<string, any>,
  allowed: readonly ReadResource[],
  pairing: string,
): Promise<unknown> {
  const resource = args?.resource;
  if (!isRead(resource)) throw new Error(`Unknown resource "${resource}".`);
  if (!allowed.includes(resource)) {
    throw new Error(`"${resource}" can only be read from the dashboard, not from the extension panel.`);
  }

  /* The one read a device secret can make into the private record, so it is the
     one read that has to leave a trace. A pairing does not expire and is not
     view-capped, and without this a stolen one could read the owner's contact
     details on every page they visit and the owner would have nothing to find.
     Same list the access links write to, because it is the same question: who
     read the record, and when. */
  if (resource === 'answers' && pairing) {
    await appendAccessLog({
      at: new Date().toISOString(),
      tokenId: pairing,
      label: 'Page Relay panel',
      outcome: 'granted',
      agent: 'extension',
      country: '',
    });
  }

  const path = typeof args?.path === 'string' ? args.path.trim() : '';
  const value = await READERS[resource](Boolean(path));
  return fit(path ? getPath(value, path) : value);
}

/**
 * How much of an advert the record can evidence.
 *
 * The interesting property is what does NOT come back. `keywordFit` needs the
 * whole record — the public content and the private one — to decide what is
 * evidenced, and the panel is deliberately not allowed to read the private
 * half. Doing the arithmetic here and returning only the verdict keeps both
 * facts true at once: the answer is computed against everything, and nothing
 * of the record leaves. The terms in the result are the ADVERT's own words,
 * which the caller supplied, so the reply carries nothing it did not already
 * know.
 *
 * Deterministic and free, so it is offered to every caller and costs a round
 * rather than a request. The reasoned assessment stays where it was, behind
 * `POST /api/admin/jobs` and the dashboard's own rate limit: a second model
 * call nested inside a chat turn is the fastest way to spend this route's
 * budget without noticing.
 */
async function fitTool(args: Record<string, any>): Promise<unknown> {
  const id = typeof args?.jobId === 'string' ? args.jobId.trim() : '';

  let advert = typeof args?.jobAd === 'string' ? args.jobAd.trim() : '';
  let company = typeof args?.company === 'string' ? args.company.trim() : '';
  if (id) {
    const job: any = (await readInbox()).find((row) => row?.id === id);
    if (!job) throw new Error(`No advert with id "${id}" in the inbox. Read jobs first.`);
    advert = String(job.description ?? job.jobAd ?? '').trim() || advert;
    company = String(job.company ?? '').trim() || company;
  }

  if (!advert) throw new Error('Pass jobId for an advert in the inbox, or jobAd for its text.');

  const [content, priv] = await Promise.all([getSiteContent(), getPrivateData().catch(() => null)]);
  const fit = keywordFit(advert.slice(0, 20_000), JSON.stringify(modelSource(content, priv)), company);

  /* `requirements` is the same terms again, one per row, and this result is
     re-sent on every later round of the turn. The two lists say it once. */
  const { requirements: _requirements, ...rest } = fit;
  return rest;
}

/* -------------------------------------------------------------------------- */
/* a page, without the browser                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Reads a public page from the server, so an advert behind a link can become a
 * row without the extension being installed at all.
 *
 * The relay is still the better door for anything that needs a session or that
 * refuses a server, and the error says so rather than leaving the model to
 * guess. What this buys is the ordinary case: the owner pastes a link, and the
 * advert is read and proposed in one turn. The guards are `fetchPage`'s.
 */
async function fetchUrlTool(args: Record<string, any>): Promise<unknown> {
  try {
    /* Deliberately not a `url` key: the loop reads that off a tool result to
       label a browser proposal with the page the relay is on, and a server-side
       fetch has not moved the relay anywhere. */
    return await fetchPage(args?.url);
  } catch (error) {
    throw new Error(
      `${(error as Error).message} Job boards often refuse a server outright: browser_open and browser_read go through the owner's own browser instead.`,
    );
  }
}

/** What one delete would remove, in a line, so the approval card is not just an id. */
function describe(record: any): string {
  if (!record || typeof record !== 'object') return String(record ?? 'this record');
  const fields = ['label', 'title', 'role', 'company', 'organisation', 'url', 'status', 'createdAt', 'at'];
  const shown = fields.filter((f) => record[f]).map((f) => `${f}: ${String(record[f]).slice(0, 120)}`);
  return shown.length ? shown.join('\n') : JSON.stringify(record).slice(0, 400);
}

async function deleteProposal(args: Record<string, any>): Promise<Proposal> {
  const resource = args?.resource;
  const id = typeof args?.id === 'string' ? args.id.trim() : '';
  if (!isDelete(resource)) throw new Error(`"${resource}" is not a collection anything can be deleted from.`);
  if (!id) throw new Error('An id is required.');

  /* The trimmed rows: this is a card asking "delete this one?", so it wants
     enough of the record to recognise it and no more. */
  const list = (await READERS[resource](false)) as any[];
  const found = Array.isArray(list) ? list.find((r) => r?.id === id) : null;
  if (!found) throw new Error(`No record with id "${id}" in ${resource}. Read the collection first.`);

  return {
    kind: 'delete',
    resource,
    id,
    reason: String(args?.reason ?? '').slice(0, 400),
    preview: describe(found),
  };
}

async function editProposal(args: Record<string, any>): Promise<Proposal> {
  const resource = args?.resource;
  if (!isEdit(resource)) throw new Error(`"${resource}" cannot be edited by path.`);

  const edits = Array.isArray(args?.edits) ? args.edits : [];
  const clean = edits
    .filter((e: any) => typeof e?.path === 'string' && typeof e?.value === 'string')
    .map((e: any) => ({ path: e.path.trim(), value: e.value }));
  if (!clean.length) throw new Error('No usable edits: each needs a "path" and a "value".');

  /* Whole: this value is the BEFORE side of a diff the owner approves. A
     trimmed one would show an edit against text that was never in the record. */
  const current = await READERS[resource](true);
  const proposal = buildEdit(resource, current, clean, String(args?.reason ?? '').slice(0, 400));

  if (!proposal.changes.length) {
    throw new Error('Every one of those values is already what the record says. Nothing to propose.');
  }
  return proposal;
}

/**
 * The tools that answer inside the loop rather than ending the turn.
 *
 * Named as a set rather than as a chain of `||` because the list is now long
 * enough that adding to it in one place and forgetting the other is a real
 * mistake: a tool missing here falls through to "unknown tool" and the model
 * is told it invented a name it was offered.
 */
const READ_TOOLS = new Set([
  'read_data',
  'check_fit',
  'run_role',
  'fetch_url',
  'browser_open',
  'browser_read',
  'browser_look',
  'browser_scroll',
]);

/**
 * The reads after which the next round only has to pick another read, so it
 * does not need to think. Everything else, a role or a page, leaves a proposal
 * or a verdict to be composed from what came back, and the turn thinks again
 * from there. @see `thinkingFor`.
 *
 * ponytail: a read of the record that precedes a `propose_edit` loses its
 * thinking too. Upgrade path is keying it to whether the owner asked for a
 * change, which needs the message read rather than the tools named.
 */
export const ROUTING: ReadonlySet<string> = new Set(['read_data', 'check_fit', 'browser_open']);

/** Runs one of them. The browser ones are given whatever is left of the turn. */
async function readingTool(
  request: Request,
  name: string,
  args: Record<string, any>,
  allowed: readonly ReadResource[],
  deadline: number,
  pairing: string,
  ownerWords: string,
): Promise<unknown> {
  if (name === 'fetch_url' || name === 'browser_open') {
    const records = [await readInbox(), await readApplications(), await getSiteContent()];
    if (!knownAddress(String(args?.url ?? ''), ownerWords, records)) throw new Error(UNKNOWN_ADDRESS);
  }

  switch (name) {
    case 'read_data':
      return readTool(args, allowed, pairing);
    case 'check_fit':
      return fitTool(args);
    case 'run_role':
      return roleTool(request, args, deadline);
    case 'fetch_url':
      return fetchUrlTool(args);
    case 'browser_open':
      return runCommand('navigate', String(args?.url ?? '').trim(), '', deadline - Date.now());
    case 'browser_look':
      return runCommand('shot', '', '', deadline - Date.now());
    case 'browser_scroll': {
      /* Scrolling on its own answers nothing — what was wanted is whatever is
         now on screen. Doing both here rather than making the model ask twice
         halves the round trips on the one flow that needs it most: a long advert
         that arrives truncated. */
      await runCommand('scroll', String(args?.selector ?? '').trim(), '', deadline - Date.now());
      return fitPage(await runCommand('extract', '', '', deadline - Date.now()));
    }
    default:
      /* A page read is re-sent on every later round, and nothing else bounded
         it: the extension caps the text and the control list separately, and
         the two together are most of what a form costs. @see `fitPage`. */
      return fitPage(
        await runCommand(
          args?.save === true ? 'read' : 'extract',
          String(args?.selector ?? '').trim(),
          '',
          deadline - Date.now(),
        ),
      );
  }
}

export { READ_TOOLS, deleteProposal, editProposal, readingTool };
