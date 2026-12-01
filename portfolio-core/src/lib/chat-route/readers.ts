import { applicationRow, readApplications, readInbox, readPublicContent } from '../records';
import { defaultContent, getSiteContent } from '../content';
import { getPrivateData } from '../private-data';
import { listTokens, readAccessLog } from '../tokens';
import { listAgentTokens } from '../agent-tokens';
import { listCaptures } from '../../models/imports';
import { blockers, seniorityCap } from '../jobs';
import { answersFrom, type ReadResource } from '../chat';

/* -------------------------------------------------------------------------- */
/* readers                                                                     */
/* -------------------------------------------------------------------------- */

/** How much of a long field survives in a LIST of rows. */
const BRIEF = 400;

/**
 * A row's long text, cut, with the cut MADE VISIBLE and the way to the rest of
 * it named.
 *
 * The silent version of this line cost a real conversation: the panel read the
 * inbox, got four hundred characters of an advert ending mid-sentence with
 * nothing to say it had been cut, and told the owner their saved advert was
 * truncated — of the record, which was intact. A model cannot tell a cut from
 * an ending unless it is told, and the owner cannot tell either.
 */
const brief = (text: unknown, path: string): unknown =>
  typeof text === 'string' && text.length > BRIEF
    ? `${text.slice(0, BRIEF)}… [cut for this list — read this resource again with path "${path}" for the whole of it]`
    : text;

/**
 * Some records carry more than the model has any use for, and two of them carry
 * things it must not see at all. `hash` is the digest an access token is
 * verified against; it is stripped here rather than trusted to a prompt.
 * Documents and adverts are trimmed because a saved application holds a whole
 * CV, and thirty of those is the entire context window spent on nothing.
 *
 * `whole` is set when the caller named a PATH, which is a request for one field
 * of one row rather than the collection. The trims above exist to stop thirty
 * rows filling the window; they have no business narrowing an answer to "show
 * me this advert", and doing so left the model with no way to reach the text at
 * all — it followed the outline `fit` handed it, asked for the exact path, and
 * got the same four hundred characters back.
 *
 * It lifts a LENGTH trim and nothing else. Dropping `cv` and `letter` is not a
 * length trim wearing the same coat: those two are the reason `PANEL_RESOURCES`
 * can list `applications` at all, since each carries a name, an address, a
 * telephone number and an email. `whole` is set from the mere presence of a
 * path, so a panel caller naming `0.cv` would have set it and been handed the
 * document. That strip stays unconditional.
 */
/**
 * A saved application as the model may see it, whatever it asked for.
 *
 * Pure, exported and separate from the reader that calls it because this strip
 * — not `PANEL_RESOURCES` — is what keeps a device secret away from the owner's
 * address and telephone number, and a boundary that a self-check cannot reach
 * is a boundary held by whoever reads the file next. @see `test-chat.mjs`.
 *
 * The strip is `applicationRow`, the one the list route shares. What is added
 * here is the cut advert and the way back to the rest of it.
 */
export function applicationRows(list: any[], whole: boolean): unknown[] {
  return list.map((app, i) => ({
    ...applicationRow(app),
    jobAd: whole ? app.jobAd : brief(app.jobAd, `${i}.jobAd`),
  }));
}

const READERS: Record<ReadResource, (whole: boolean) => Promise<unknown>> = {
  content: async () => (await readPublicContent()) ?? defaultContent,
  private: () => getPrivateData(),

  /**
   * The contact slice, and only it — what an application form actually asks.
   *
   * A narrower door onto `private` rather than a new store: it is derived on
   * every read, nothing is copied anywhere, and a field added to `contact`
   * appears here without being added twice.
   *
   * Two fields are held back — see `ANSWERS_WITHHELD`, which is where the
   * reason lives and what `test-chat.mjs` holds to it.
   */
  answers: async () => answersFrom((await getPrivateData()).contact as Record<string, unknown>),

  tokens: async () => (await listTokens()).map(({ hash: _hash, ...rest }) => rest),
  agents: async () => (await listAgentTokens()).map(({ hash: _hash, ...rest }) => rest),

  log: async () => (await readAccessLog()).slice(0, 60),

  applications: async (whole) => applicationRows(await readApplications(), whole),

  /**
   * The inbox as rows worth triaging, not as whole adverts.
   *
   * A stored row carries the advert twice over, the verdict whole, and the hash
   * the verdict is keyed on. None of that decides WHICH row, which is the only
   * question a list gets asked, and all of it counts against the size that
   * decides whether the list survives `fit` at all. On a large inbox
   * the rows digested to more than twice the limit, so the model was handed an
   * outline plus the shape of row zero and set off reading rows one at a time.
   * It ran out of rounds before it reached the roles it had been asked about,
   * which is the failure the digest was written for, one inbox larger.
   *
   * So the verdict is flattened to the three fields that sort a list: what it
   * scored, what that band is called, and which hard constraints say the job
   * cannot be taken. `blockers` is the same function the inbox sorts on, so a
   * row that reads blocked here is a row that sank there. The whole verdict is
   * one path read away, and the note in `fit` already says how.
   *
   * The verdict sentence is not among them, and leaving it out is the point:
   * `digest` drops any string past eighty characters, so a long list carrying
   * them measures far more, misses the cap, and arrives as an outline
   * with the sentences dropped anyway. Seven short fields per row fit. The
   * sentence is one path read away for the handful of rows worth naming.
   */
  jobs: async (whole) => {
    const list = await readInbox();
    if (whole) return list;
    const content = await getSiteContent(); // stored fits predate the seniority cap, so cap on read
    return list.map((job, i) => {
      const fit = job.fit && seniorityCap(job.fit, job.title, content);
      return {
        row: i,
        id: job.id,
        title: job.title,
        company: job.company,
        location: job.location,
        ...(fit
          ? { score: fit.score, level: fit.level, blocked: blockers(fit).join(", ") || "nothing" }
          : { score: null, level: "unassessed" }),
      };
    });
  },

  captures: () => listCaptures(30),
};

export { READERS };
