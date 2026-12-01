/**
 * Scroll choreography, shared by every profile.
 *
 * The behaviour is the same on all of them — reveal on enter, track which
 * section is being read, report scroll depth, open and close the mobile
 * navigation — and it was copied into each layout, which meant a fix to the
 * spy band or an Escape handler landed on one site and not the other.
 *
 * What is shared is the *contract*, not the appearance. This file finds
 * elements by attribute and sets state on them; every profile decides what
 * that state looks like in its own stylesheet. Nothing here has an opinion
 * about a colour, a shape or an axis.
 *
 *   .reveal / .reveal-left / .reveal-line
 *       Gains `is-visible` once, when it first enters the viewport. What the
 *       three names animate is the profile's business; the class names are
 *       shared only so one observer can watch all of them.
 *
 *   section[id]
 *       The unit the spy tracks. Its id is what a rail link points at.
 *
 *   [data-rail-link="<section id>"]
 *       Gets `aria-current="true"` while that section is the one being read.
 *
 *   [data-chapter-source] inside a section, [data-active-chapter] outside
 *       The readout is filled with a *clone* of the active section's own
 *       placard rather than a string copied off it, so it carries every
 *       language the placard does and stays correct across the switch.
 *       Optional: a profile without the readout simply has neither.
 *
 *   --scroll-progress on <html>
 *       0 at the top of the document, 1 at the bottom. A number, with no unit
 *       and no axis, so a site may draw it as a
 *       vertical bar or a horizontal line without this file knowing.
 *
 *   [data-header]
 *       Gets `data-scrolled="true"` once the page has left the top.
 *
 *   [data-nav-toggle] / [data-nav-panel]
 *       The mobile disclosure, closed by a link, by the button, or by Escape.
 *
 * Reduced motion is honoured here rather than in each stylesheet: the reveal
 * targets are marked visible immediately, and snapping is never enabled.
 */

export interface ScrollOptions {
  /** How far into the viewport an element must come before it reveals. */
  revealRootMargin?: string;
  revealThreshold?: number;
  /** The band a section has to occupy to count as the one being read. */
  spyRootMargin?: string;
  /** Pixels of scroll before the header is told it has left the top. */
  headerAt?: number;
  /** Opt in to scroll snapping. The stylesheet decides what snaps. */
  snap?: boolean;
}

export function initScroll(options: ScrollOptions = {}): void {
  const {
    revealRootMargin = '0px 0px -10% 0px',
    revealThreshold = 0.06,
    spyRootMargin = '-45% 0px -45% 0px',
    headerAt = 16,
    snap = false,
  } = options;

  const root = document.documentElement;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canObserve = 'IntersectionObserver' in window;

  /* Reveal on enter --------------------------------------------------------- */

  const revealTargets = document.querySelectorAll<HTMLElement>('.reveal, .reveal-left, .reveal-line');

  if (reduceMotion || !canObserve) {
    // Not "skip the animation" but "start at the end of it": without this the
    // page stays at opacity 0 for anyone who asked for less movement.
    revealTargets.forEach((el) => el.classList.add('is-visible'));
  } else {
    /* Anything already in the first viewport is visible from the first paint.
       The observer's root margin and threshold exist to time a reveal for
       content scrolled INTO view; applied to the hero they held the one screen
       a recruiter reads before deciding whether to scroll at opacity zero for
       up to a second. Measured on desktop and at 375px. */
    /* A hidden tab, a prerender and a background load all report a height of
       zero, and the observer never fires in them either, so with no fallback
       the page arrives blank when the tab is fronted. Assume one screen. */
    const fold = window.innerHeight || document.documentElement.clientHeight || 900;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: revealRootMargin, threshold: revealThreshold },
    );
    revealTargets.forEach((el) => {
      if (el.getBoundingClientRect().top < fold) el.classList.add('is-visible');
      else observer.observe(el);
    });
  }

  /* Which section is being read --------------------------------------------- */

  const sections = Array.from(document.querySelectorAll<HTMLElement>('section[id]'));
  const railLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-rail-link]'));
  const chapterOut = document.querySelector<HTMLElement>('[data-active-chapter]');

  if (sections.length && (railLinks.length || chapterOut) && canObserve) {
    const spy = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (!visible) return;

        const id = visible.target.id;
        for (const link of railLinks) {
          link.setAttribute('aria-current', link.dataset.railLink === id ? 'true' : 'false');
        }

        const source = visible.target.querySelector('[data-chapter-source]');
        if (chapterOut && source) {
          chapterOut.replaceChildren(...Array.from(source.cloneNode(true).childNodes));
        }
      },
      { rootMargin: spyRootMargin, threshold: [0, 0.25, 0.5, 1] },
    );
    sections.forEach((section) => spy.observe(section));
  }

  /* Depth ------------------------------------------------------------------- */

  const header = document.querySelector<HTMLElement>('[data-header]');
  let ticking = false;

  function onScroll(): void {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      const max = root.scrollHeight - window.innerHeight;
      const depth = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      root.style.setProperty('--scroll-progress', String(depth));
      if (header) header.dataset.scrolled = window.scrollY > headerAt ? 'true' : 'false';
      ticking = false;
    });
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  // A resize changes the denominator — an unread page that becomes shorter
  // would otherwise report itself as still only half read.
  window.addEventListener('resize', onScroll, { passive: true });
  onScroll();

  if (snap && !reduceMotion) root.classList.add('snap-enabled');

  /* Mobile navigation -------------------------------------------------------- */

  const navToggle = document.querySelector<HTMLButtonElement>('[data-nav-toggle]');
  const navPanel = document.querySelector<HTMLElement>('[data-nav-panel]');

  function closeNav(returnFocus = false): void {
    navToggle?.setAttribute('aria-expanded', 'false');
    navPanel?.setAttribute('hidden', '');
    // Only when Escape closed it: a tap on a link is on its way somewhere
    // else, and stealing focus back to the button would undo that.
    if (returnFocus) navToggle?.focus();
  }

  navToggle?.addEventListener('click', () => {
    if (navToggle.getAttribute('aria-expanded') === 'true') {
      closeNav();
    } else {
      navToggle.setAttribute('aria-expanded', 'true');
      navPanel?.removeAttribute('hidden');
    }
  });

  navPanel?.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => closeNav()));

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && navToggle?.getAttribute('aria-expanded') === 'true') {
      closeNav(true);
    }
  });
}
