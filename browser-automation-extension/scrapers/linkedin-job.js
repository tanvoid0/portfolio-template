/**
 * Scrapes a LinkedIn job advert.
 *
 * Separate from the profile reader because the pages have nothing in common,
 * and separate from the generic one because of a specific failure the generic
 * one has here: on `/jobs/search-results/?currentJobId=…` the advert sits in a
 * right-hand pane beside a list of ninety-nine OTHER adverts, and taking
 * `main.innerText` swept all of them in. The first live capture led with about
 * two thousand characters of unrelated listings before reaching the job the
 * user was actually looking at.
 *
 * So the whole point of this file is SCOPE: find the details pane and read only
 * inside it. `rawText` is still the safety net, but it is the pane's text, not
 * the page's.
 *
 * Each cascade also carries the LOGGED-OUT layout, which is a different set of
 * class names entirely (`.show-more-less-html__markup`, `.topcard__*`,
 * `.description__job-criteria-item`) rather than a variation on the same ones.
 * A `/jobs/view/` link arriving from an email or a job board opens in it, and
 * before these were added `description` came back empty on every such page.
 * Only `.details-pane__content` earns a place in the pane list;
 * `.decorated-job-posting__details` is its sibling, holding the description
 * without the top card, so selecting it lost title, company and meta.
 *
 * ## The third layout, and why `document.title` is now in here
 *
 * There is a LOGGED-IN `/jobs/view/<id>` render — the one you land on from a
 * job alert while signed in — that shares nothing with either of the above.
 * Measured on it: no `#job-details`, none of the four pane classes, no `h1`
 * anywhere on the page, no `application/ld+json`, no `og:` meta. Every class on
 * the advert is a content hash (`p._59162b76._87a65fb2…`), so there is no
 * selector to add — a cascade cannot reach a name that is regenerated per
 * build.
 *
 * What survives is `document.title`, which LinkedIn renders as
 * `"<role> | <company> | LinkedIn"` on an advert and as
 * `"<n> <something> Jobs in <where> | LinkedIn"` on a search. Three parts means
 * an advert; two means a listing page, where the cascades work anyway and this
 * must not fire. That is the whole of the test.
 *
 * The description is deliberately NOT recovered on that layout. `main` there
 * holds one advert rather than a list, so `rawText` already carries it and the
 * server substitutes `rawText` for an empty description — @see
 * `jobFromCapture`. Guessing at the description block by its heading would mean
 * matching "About the job", which is a different string in every locale.
 *
 * ponytail: `meta` and `pills` stay empty on the hashed layout for the same
 * reason, so an advert captured there reaches the inbox without its location
 * line or its Remote/Full-time pills. `rawText` carries both as prose. The
 * upgrade path is LinkedIn restoring a stable attribute, not a cleverer guess.
 *
 * ## Why this can return a promise
 *
 * On a search page the details pane is filled by a fetch after the row is
 * clicked, and until it lands the pane reads "Loading job details" — about
 * ninety characters. Captured then, the advert stored is a title and nothing
 * else, and nothing downstream rejects it: `coerceJob` sees a title and keeps
 * the row. So a capture that has clearly caught the skeleton waits for the pane
 * and captures again.
 *
 * It waits by returning a promise, which `chrome.scripting.executeScript`
 * awaits — the same protocol `pick.js` already runs on. The synchronous path is
 * kept for the case that matters most: a pane that is ALREADY full returns its
 * object directly, so the common capture does not depend on that behaviour at
 * all. If an injection host ever failed to await, the cost would be a visible
 * "the reader found nothing" on a page still loading, not a bad record.
 *
 * ponytail: LinkedIn's class names are generated and version-suffixed, so every
 * selector below is a cascade rather than a single guess, ending at a
 * structural fallback. When they all miss, `rawText` still carries the advert
 * and the capture stays useful to a model.
 */

(() => {
  const clean = (value) => (value ?? '').replace(/\s+/g, ' ').trim();

  /** First selector that yields non-empty text. */
  const pick = (root, selectors) => {
    for (const selector of selectors) {
      for (const node of root.querySelectorAll(selector)) {
        const text = clean(node.innerText);
        if (text) return text;
      }
    }
    return '';
  };

  /**
   * `"Senior/Lead Product Designer | Hooli | LinkedIn"` to its parts, or
   * null for any other page title.
   *
   * A leading `(3) ` is the unread-notification count, which LinkedIn prepends
   * to whatever the title would otherwise be.
   */
  const fromPageTitle = () => {
    const parts = clean(document.title)
      .replace(/^\(\d+\)\s*/, '')
      .split('|')
      .map(clean);
    /* Counted from the end, because a job title may contain pipes of its own:
       "Account Manager | $40/hr Remote | Stark Hiring | LinkedIn"
       has four parts, was rejected by an exact count of three, and reached the
       inbox as a row with a company, an advert and no title at all. Recruiters
       put the rate, the location and the stack after a pipe constantly.

       The last two fields are fixed and the title is whatever precedes them,
       with its own pipes put back. A LISTING page still fails the length test,
       which is the distinction that matters: "40 Office Manager Jobs in
       Springfield | LinkedIn" is two parts and must not be read as an advert. */
    if (parts.length < 3 || parts[parts.length - 1] !== 'LinkedIn') return null;

    const company = parts[parts.length - 2];
    const title = parts.slice(0, -2).join(' | ');
    return title && company ? { title, company } : null;
  };

  /**
   * Enough text to be an advert rather than a spinner.
   *
   * Measured: a pane still fetching reads about ninety characters, a loaded one
   * several thousand. The shortest real advert seen is well over a thousand, so
   * this sits far from both. An advert genuinely shorter than this still
   * relays — it just costs the wait first.
   */
  const READY = 500;
  const ready = (result) => (result.description || result.rawText).length >= READY;

  /**
   * The pane's text with the furniture that is not this advert removed.
   *
   * On the logged-in `/jobs/view/` layout `<main>` holds the similar-jobs rail,
   * the global footer and the language picker as well as the advert, so
   * `pane.innerText` came back as 6,194 characters of which about 4,700 were
   * other employers. That is not cosmetic. The description cascade finds
   * nothing on this layout, so the server substitutes this string for it: the
   * keyword fit read scored "week ago", "posted" and "alumni work" as
   * requirements of the role, and a CV tailored against it would be tailored
   * against a page naming eleven companies nobody applied to.
   *
   * Cut structurally, not by heading. "More jobs" and "About the company" are
   * different strings in every locale, while a link to `/jobs/search-results/`
   * is a link to somebody else's advert in all of them, and `<footer>` is an
   * element rather than a word.
   *
   * The descent is there because this layout wraps the page in a chain of
   * single-child divs: the pane's own child list is one node, and filtering it
   * decides nothing. It stops at the first level that branches, which is the
   * row the rail and the footer are siblings on.
   *
   * ponytail: falls back to the whole pane whenever the filter leaves less than
   * a spinner's worth of text. Wrong-but-whole beats right-but-empty, and a
   * layout that defeats this reads exactly as it did before. The upgrade path
   * is a stable attribute on the advert, not a longer selector list.
   */
  const advertText = (pane) => {
    const whole = clean(pane.innerText);

    /* Searched from the document rather than the pane: an offset that is not in
       `whole` comes back -1 and drops out below, so a marker that turns out to
       live outside the pane costs nothing, while one nested somewhere this code
       did not predict is still found. An earlier attempt filtered the pane's
       own child elements and cut nothing at all, because the rail is not a
       child of the level that branches. */
    const markers = [
      ...document.querySelectorAll('a[href*="/jobs/search-results/"], footer'),
    ].map((node) => clean(node.innerText));

    const starts = markers.map((text) => (text ? whole.indexOf(text) : -1)).filter((at) => at > READY);

    return starts.length ? whole.slice(0, Math.min(...starts)).trim() : whole;
  };

  /**
   * Whether LinkedIn's own status block says the application went in.
   *
   * Read from the status block rather than from the advert, and the difference
   * is the whole point. This was `/Application submitted/i.test(raw)` against
   * `advertText(pane)`, which is mostly the job DESCRIPTION: free text written
   * by whoever posted the advert. A description that
   * says what happens after an application is submitted therefore reported the owner as
   * having applied. `/api/admin/ingest` acts on the flag by moving the matching
   * application to `applied`, and an application marked sent is one the board
   * stops working, so the failure is a job somebody believes they applied for
   * and never did. Trusting the employer's own prose to say whether the owner
   * submitted a form was the mistake, not the phrase.
   *
   * No block found means UNKNOWN, and unknown reports false, which is the state
   * this field was in before it existed. LinkedIn rehashes these class names,
   * so a layout none of them reach loses the bookkeeping and keeps the record
   * honest, which is the right way round for the two to fail.
   */
  const appliedFrom = (pane) => {
    const block = [
      '.jobs-s-apply',
      '.artdeco-inline-feedback--success',
      '.job-details-jobs-unified-top-card__container--two-pane',
      '.jobs-unified-top-card',
    ]
      .map((selector) => pane.querySelector(selector) ?? document.querySelector(selector))
      .find(Boolean);

    return block ? /\bApplication submitted\b/i.test(clean(block.innerText)) : false;
  };

  const capture = () => {
    /**
     * The details pane.
     *
     * `#job-details` is the description container and has survived several
     * redesigns; climbing from it finds the pane whatever the wrapper is called
     * this month. The named panes are tried first because they are tighter when
     * they exist, and `main` is the last resort — on a `/jobs/view/` page there
     * is only one advert, so the noise problem does not arise there anyway.
     */
    const pane =
      document.querySelector(
        '.jobs-search__job-details, .jobs-details, .job-view-layout, .details-pane__content',
      ) ??
      document.getElementById('job-details')?.closest('section, article, div[class*="jobs"]') ??
      document.querySelector('main') ??
      document.body;

    const description = pick(pane, [
      '#job-details',
      '.jobs-description-content__text',
      '.jobs-box__html-content',
      '.jobs-description__container',
      '.show-more-less-html__markup',
      '.description__text',
      'article',
    ]);

    /* The top card: title, company, then a line carrying location, posting age
       and applicant count run together. It is kept whole rather than parsed into
       fields — the separator and the order both change by locale, and a wrong
       split is worse than an unsplit string a model can read. */
    const title = pick(pane, [
      '.job-details-jobs-unified-top-card__job-title',
      '.jobs-unified-top-card__job-title',
      '.top-card-layout__title',
      'h1',
    ]);

    const company = pick(pane, [
      '.job-details-jobs-unified-top-card__company-name',
      '.jobs-unified-top-card__company-name',
      '.topcard__org-name-link',
      'a[href*="/company/"]',
    ]);

    const meta = pick(pane, [
      '.job-details-jobs-unified-top-card__primary-description-container',
      '.job-details-jobs-unified-top-card__tertiary-description-container',
      '.jobs-unified-top-card__primary-description',
      '.topcard__flavor-row',
    ]);

    /* Remote/hybrid/on-site and full-time/contract, which LinkedIn renders as a
       row of pills rather than labelled fields. Collected as a list because which
       pills appear varies by advert. */
    const pills = [
      ...pane.querySelectorAll(
        '.job-details-preferences-and-skills__pill, .job-details-jobs-unified-top-card__job-insight, .jobs-unified-top-card__job-insight, .description__job-criteria-item',
      ),
    ]
      .map((node) => clean(node.innerText))
      .filter(Boolean)
      .filter((value, i, all) => all.indexOf(value) === i);

    /* Only when the cascade found nothing. On the two layouts it does reach,
       the top card is the better answer — it is the advert's own title rather
       than a title tag LinkedIn is free to decorate. */
    const named = title && company ? null : fromPageTitle();

    const chosenTitle = title || named?.title || '';
    const raw = advertText(pane);

    /**
     * The location, recovered from the top card's text when the cascade missed.
     *
     * `meta` comes back empty on the hashed logged-in layout for the same
     * reason everything else does, and the server puts `meta` straight into the
     * row's `location`. Across a LinkedIn search that meant every
     * single row reached the inbox with no location at all, which is the field
     * that decides whether a job is commutable and the second thing anybody
     * triages on after the stack.
     *
     * The top card reads `<company?> <title> <location> · <age> · <applicants>`,
     * so the location is what sits between the title and the first separator.
     * The comment above used to say picking the location out of the meta line
     * was a guess this file refused to make. That still holds where there IS a
     * meta line to keep whole. Here there is none, and one recovered field
     * beats the empty string that a whole-line policy actually delivers.
     *
     * ponytail: `·` is a separator rather than a word, so it survives
     * translation where "ago" and "applicants" would not. Bounded to 80
     * characters, because anything longer means the shape was misread and a
     * wrong location is worse than none.
     */
    const located = () => {
      if (!chosenTitle) return '';
      const at = raw.indexOf(chosenTitle);
      if (at < 0) return '';

      const after = raw.slice(at + chosenTitle.length);
      const stop = after.indexOf(' · ');
      const found = stop > 0 ? clean(after.slice(0, stop)) : '';
      return found.length <= 80 ? found : '';
    };

    return {
      title: chosenTitle,
      company: company || named?.company || '',
      /** Location, posting age and applicant count, unparsed. */
      meta: meta || located(),
      pills,
      description,

      /**
       * The advert's own pane, not the page. This is the line that stops a
       * search-results capture dragging in every other listing on screen.
       */
      rawText: raw.slice(0, 100_000),
      pageTitle: clean(document.title),

      /**
       * Whether this advert says the application has already gone in.
       *
       * LinkedIn replaces the Easy Apply button with an "Application status"
       * block reading "Application submitted <time> ago".
       * `appliedFrom` reads it out of that block alone. It used to test the
       * whole pane, which is mostly the description the employer wrote.
       *
       * This exists so that pressing Submit is the only thing the owner has to
       * do. The status of an application is a fact about the world, and the
       * page states it; asking a person to also type it into a dashboard is
       * asking them to tell a database something the database could have read.
       *
       * Deliberately NOT keyed on the Easy Apply button being gone as well,
       * though it is. An advert that was never Easy Apply has no such button
       * either, and "no apply button" would then mean "applied" on every
       * external-ATS advert in the inbox.
       *
       * English only, like every other rule in this file. A localised advert
       * reports nothing rather than something wrong, and nothing is the state
       * this has always been in.
       */
      applied: appliedFrom(pane),

      /**
       * Whether this page was being RENDERED when it was read.
       *
       * Chrome runs no rendering steps for a hidden tab, so an advert whose
       * description is hydrated lazily never arrives in one: measured on this
       * layout, 1,391 characters of top card and footer against 6,211 for the
       * same URL in a foreground tab, with the whole description missing. The
       * queue's work tab is opened with `active: false`, so that is the normal
       * case rather than the exception.
       *
       * Reported rather than worked around, because it cannot be worked around
       * here — the fix is a visible tab, and the caller is the one that can
       * refuse to save half an advert. @see `doRead`.
       */
      hidden: document.visibilityState !== 'visible',
    };
  };

  const first = capture();
  if (ready(first)) return first;

  /* Six seconds, then send whatever is there. Giving up and relaying the thin
     capture beats a Relay button that never returns: a capture that is visibly
     empty is something the owner can see and press again. */
  return new Promise((resolve) => {
    const deadline = Date.now() + 6000;
    const tick = () => {
      const next = capture();
      if (ready(next) || Date.now() >= deadline) resolve(next);
      else setTimeout(tick, 250);
    };
    setTimeout(tick, 250);
  });
})();
