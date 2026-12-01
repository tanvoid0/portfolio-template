/**
 * Scrapes an Indeed job advert.
 *
 * Why a file of its own, when the generic reader already returns the page text:
 * captures from Indeed arrive labelled `page`, and `jobFromCapture` refuses
 * anything not in `ADVERT_SOURCES` — correctly, since the generic reader has no
 * idea whether it is looking at an advert or a company blog. Indeed adverts
 * would be relayed, read in full, and dropped on the floor for exactly that
 * reason. This file exists so a capture can say what it is.
 *
 * Indeed's advert is flatter than LinkedIn's and, unlike LinkedIn, it carries a
 * SALARY. That is the field the screener's floor is made of, so it is worth
 * reading rather than leaving in prose: `salaryText` goes back verbatim and the
 * server parses it, where the parse is testable under node.
 *
 * ## Scope, and why it matters less here than on LinkedIn
 *
 * `/viewjob` renders one advert with no list beside it, so `document.body` is
 * not the disaster it is on a LinkedIn search page. But `/jobs?...&vjk=<id>`
 * puts the same advert in a right-hand pane next to thirty others, and there
 * the generic reader would sweep the lot. So the cascade looks for the advert
 * container first and only falls back to the page when there is nothing else.
 *
 * ## Selectors
 *
 * `data-testid` attributes survive Indeed's rebuilds better than class names,
 * which are hashed, so each cascade leads with one and keeps the older id
 * (`#jobDescriptionText`, `#salaryInfoAndJobType`) behind it. Those two ids have
 * outlived several redesigns and cost a line each to keep.
 *
 * ponytail: no wait-for-load path of the sort `linkedin-job.js` needs. Indeed
 * ships the advert in the server-rendered HTML on `/viewjob`, so there is no
 * skeleton to catch. If the pane layout ever starts filling by fetch, the
 * upgrade is that file's promise protocol, not a sleep here.
 */

(() => {
  const clean = (value) => (value ?? '').replace(/\s+/g, ' ').trim();

  const pick = (...selectors) => {
    for (const selector of selectors) {
      const found = document.querySelector(selector);
      const text = clean(found?.innerText);
      if (text) return text;
    }
    return '';
  };

  /* The advert's own container, so a capture from the split-pane search view
     does not drag in the listings beside it. */
  const root =
    document.querySelector('.jobsearch-RightPane') ??
    document.querySelector('.jobsearch-BodyContainer') ??
    document.querySelector('main') ??
    document.body;

  const title = pick(
    '[data-testid="jobsearch-JobInfoHeader-title"]',
    '.jobsearch-JobInfoHeader-title',
    'h1',
  );

  /* The company block carries a review-score footnote marker beside the name,
     and it lands inside `innerText` — a capture stores "Acme§".
     Trailing punctuation that is not part of a name goes; the ampersands and
     full stops that ARE part of one ("Smith & Sons", "Example.ai") stay. */
  const company = pick(
    '[data-testid="inlineHeader-companyName"]',
    '[data-testid="jobsearch-JobInfoHeader-companyName"]',
    'div[data-company-name="true"]',
  ).replace(/[^\p{L}\p{N})\].]+$/u, '');

  const location = pick(
    '[data-testid="inlineHeader-companyLocation"]',
    '[data-testid="jobsearch-JobInfoHeader-companyLocation"]',
    '[data-testid="job-location"]',
  );

  /* Reads as "£65,000 - £75,000 a year - Permanent, Full-time": the pay and the
     contract run together in one line, in an order that varies. Handed over
     whole rather than split here — @see `parseSalary` on the server. */
  const salaryText = pick(
    '#salaryInfoAndJobType',
    '[data-testid="jobsearch-OtherJobDetailsContainer"]',
    '#jobDetailsSection',
  );

  /* The "Job details" chips: Permanent, Full-time, Remote — and the pay again,
     which is the one to leave out. `contract` is rendered as the row's working
     pattern and read as one, so a pay chip in it puts "£65,000 - £80,000 a year"
     where "Permanent" belongs, and the number is already in `salaryText`. */
  const pills = [
    ...new Set(
      [...root.querySelectorAll('[data-testid$="-tile"] , .js-match-insights-provider-tvvxwd')]
        .map((node) => clean(node.innerText))
        .filter((text) => text && text.length < 60 && !/[£$€]|\ba\s+year\b/i.test(text)),
    ),
  ].slice(0, 8);

  const description = pick('#jobDescriptionText', '[data-testid="jobDescriptionText"]');

  return {
    title,
    company,
    /** Location alone here, where LinkedIn's equivalent is a run-on meta line. */
    meta: location,
    pills,
    description,
    salaryText,

    /** The advert's container, not the page. @see the note on scope above. */
    rawText: clean(root.innerText).slice(0, 100_000),
    pageTitle: clean(document.title),
  };
})();
