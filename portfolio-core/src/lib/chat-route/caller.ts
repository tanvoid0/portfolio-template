import { verifyPairedBrowser } from '../pairing';
import { READ_RESOURCES, TOOL_DECLARATIONS, type ReadResource } from '../chat';

/* -------------------------------------------------------------------------- */
/* who is asking                                                               */
/* -------------------------------------------------------------------------- */

/**
 * What the Page Relay side panel may read.
 *
 * A device secret is not the dashboard password. It exchanges for the ingest
 * key and the command key, which reach the capture queue and the command queue
 * and nothing else — so a panel that could read the private record, the access
 * tokens or the access log would quietly make a pairing worth far more than the
 * two keys it hands out, and a stolen one worth the same. The panel gets the
 * subset that matches what the extension is for: the public copy, and the
 * job/application/capture pipeline it feeds.
 *
 * `answers` is the one deliberate exception, and it is a real widening of this
 * boundary rather than a tidy-up of it. The panel is the only surface where the
 * application form and the assistant are on screen at once, so filling one from
 * the dashboard means reading the form, leaving it, and typing the answers back
 * by hand. What it releases is the contact slice minus date of birth and
 * nationality — narrower than the `contact` scope an access link already hands
 * to a stranger, but under weaker controls: a link expires, is view-capped and
 * is logged, and a pairing does none of those by itself. `readTool` therefore
 * logs every read of it against the pairing, which is what makes a stolen
 * pairing visible. It is the only door onto `private` from here.
 *
 * It is NOT the only way the panel reaches the owner's contact details, and
 * this list on its own does not make it one: a saved application holds a whole
 * CV and cover letter, both of which carry a name, an address, a telephone
 * number and an email. `applications` trims those out of a listing, so what
 * actually holds the line is that trim — not this array. Anything that lets a
 * panel caller read an application untrimmed reopens the boundary regardless of
 * what is written here. @see the `applications` reader.
 *
 * @see ../pairing.ts — what a device secret is worth, and why
 */
export const PANEL_RESOURCES: readonly ReadResource[] = [
  'content',
  'answers',
  'applications',
  'jobs',
  'captures',
];

/**
 * The tools a caller gets.
 *
 * The panel loses the `propose_*` writes entirely rather than having them fail
 * on approval: applying an approved edit goes through `PUT /api/admin/content`
 * and an approved advert through `PUT /api/admin/jobs`, neither of which a
 * device secret can reach, so a proposal card in the panel would be a button
 * that cannot work. `read_data`'s enum is narrowed to match, so the model picks
 * a readable resource instead of discovering the refusal one round later.
 *
 * `fetch_url` goes with them. The panel is beside a browser that already has
 * an allowlist the owner set, and a server-side fetch obeys no allowlist at
 * all — handing one to a device secret would widen a pairing past the two keys
 * it exchanges for.
 */
export const PANEL_DENIES = new Set(['propose_edit', 'propose_delete', 'propose_job', 'fetch_url', 'run_role']);

export function toolsFor(allowed: readonly ReadResource[]): unknown[] {
  const full = TOOL_DECLARATIONS as unknown as any[];
  if (allowed.length === READ_RESOURCES.length) return full;

  return full
    .filter((tool) => !PANEL_DENIES.has(tool.name))
    .map((tool) =>
      tool.name === 'read_data'
        ? {
            ...tool,
            parameters: {
              ...tool.parameters,
              properties: {
                ...tool.parameters.properties,
                resource: { ...tool.parameters.properties.resource, enum: [...allowed] },
              },
            },
          }
        : tool,
    );
}

/**
 * Resolves a `pfb_` bearer to the paired browser presenting it.
 *
 * Checked here rather than in `requireAdmin`, and deliberately: that guard
 * reads every bearer as an agent token, and teaching it a third credential
 * would offer that credential to all fifteen admin routes at once. One route
 * knows about pairings, and it is this one.
 */
async function pairedCaller(request: Request): Promise<'none' | 'invalid' | string> {
  const bearer = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!bearer.startsWith('pfb_')) return 'none';

  const auth = await verifyPairedBrowser(bearer);
  return auth.status === 'ok' ? auth.browser.id : 'invalid';
}

export { pairedCaller };
