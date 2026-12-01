/**
 * Everything the shared backend needs to know about this particular trade.
 *
 * `src/lib` and `src/pages/api` are the same code for every deployment. The
 * places where they would otherwise have to say something trade-specific —
 * what the AI is forbidden to invent, what a strong CV bullet looks like here,
 * which content arrays are worth counting on the dashboard — read it from this
 * file instead.
 *
 * Every profile must export `content`, `scoring`, `prompts` and `overview`
 * with these shapes. Nothing here is secret and nothing here reaches the
 * client bundle uninspected: it is all copy and small pure functions.
 */

import settings from '@instance/settings.json' with { type: 'json' };
import type { SiteContent } from './data/types';
import type { PrivateData } from './data/private-default';

/* -------------------------------------------------------------------------- */
/* content shape                                                               */
/* -------------------------------------------------------------------------- */

export const content = {
  /**
   * Guard for a restored private record. Same job as `isSiteContent`, for the
   * half of the data that never reaches a static page.
   */
  isPrivateData(value: unknown): value is PrivateData {
    const d = value as PrivateData;
    return (
      !!d &&
      typeof d === 'object' &&
      typeof d.contact === 'object' &&
      d.contact !== null &&
      Array.isArray(d.engagements) &&
      Array.isArray(d.documents)
    );
  },

  /**
   * Guard for anything arriving from a restore file or the dashboard's JSON
   * editor. Checks the arrays this profile cannot render without — a restore
   * that silently dropped `projects` would leave the homepage half-empty.
   */
  isSiteContent(value: unknown): value is SiteContent {
    const c = value as SiteContent;
    return (
      !!c &&
      typeof c === 'object' &&
      typeof c.profile === 'object' &&
      c.profile !== null &&
      Array.isArray(c.employment) &&
      Array.isArray(c.stackGroups) &&
      Array.isArray(c.projects)
    );
  },
};

/* -------------------------------------------------------------------------- */
/* CV scoring                                                                  */
/* -------------------------------------------------------------------------- */

export const scoring = {
  /** What a bullet should be quantified *with*, in this trade's own units. */
  quantifyWith: 'time, cost, volume, quality, safety, people or another figure the record holds',

  /**
   * Why a missing certifications section matters here — and it matters less
   * than it does in a licensed trade. Nobody is refused an interview for
   * holding no cloud certificate, but the degree and any named certification
   * are still what a keyword filter looks for first.
   */
  noCertifications:
    'No certifications listed. If your work needs none that is fine, but a keyword filter looks for named certifications, and an empty section gives it nothing to match.',

  /** Appended to the hint for the international hiring region. */
  internationalHint:
    'Name skills, tools and qualifications in the advert’s own words. Say where you can work if the advert asks.',
};

/* -------------------------------------------------------------------------- */
/* job fit                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The traffic light on the job-fit panel.
 *
 * Not taken from `signal`/`amber`/`caution`, and the reason is worth writing
 * down: those three names mean different things in different looks. `amber` is
 * the accent whatever its colour, so shared code reading them straight could
 * draw a traffic light inverted.
 *
 * Green-amber-red is a convention with a fixed meaning, like a tick or a cross.
 * It is not branding, so each profile states it once, against its own ground.
 * This one is dark, so the values are the light end of each hue.
 */
export const fit = {
  good: '#4ade80',
  warn: '#fbbf24',
  bad: '#f87171',
};

/* -------------------------------------------------------------------------- */
/* which summary leads                                                         */
/* -------------------------------------------------------------------------- */

/**
 * The advert-keyed choice of summary. The record holds one summary per identity
 * it can honestly lead with (`profile.summaries`), and
 * `instance/settings.json` says which words in an advert pick which one. Read by
 * the shared generate route with a fallback, so one summary never needs this.
 *
 * Keep a rule narrow: a title match, or three mentions in the opening of the
 * advert. One passing mention is not what the advert is about.
 */
const configured = (settings as { summaryVariants?: SummaryVariants }).summaryVariants;

export const variants = configured && {
  labels: configured.labels,
  fallback: configured.fallback,
  pick(jobAd: string, role = ''): string {
    const head = `${role}\n${jobAd.slice(0, 1_500)}`;
    const rule = configured.rules.find(
      ({ title, body }) => new RegExp(title, 'i').test(role) || (head.match(new RegExp(body, 'gi'))?.length ?? 0) >= 3,
    );
    return rule?.key ?? configured.fallback;
  },
};

interface SummaryVariants {
  fallback: string;
  labels: Record<string, string>;
  /** Regular expressions, matched without case. */
  rules: { key: string; title: string; body: string }[];
}

/* -------------------------------------------------------------------------- */
/* AI prompts                                                                  */
/* -------------------------------------------------------------------------- */

export const prompts = {
  /**
   * The nouns a model must never fabricate. Spelled out rather than left to
   * "do not invent anything", because a specific list is what actually stops a
   * plausible-sounding framework or a rounded-up percentage appearing on a CV.
   */
  neverInvent:
    'an employer, client, qualification, certification, skill, tool, figure or date',

  /** What the meta description is supposed to convey. */
  seoBrief:
    'Say what they do, where they are based, and one concrete thing from the record.',

  /** What a cover letter's evidence paragraph should reach for. */
  letterEvidence:
    'a concrete piece of work from the source data and what came of it, with a figure only where the record gives one',

  /** Which of the advert's terms the CV should mirror back. */
  mirrorTerms:
    'skills, tools, methods, qualifications and seniority terms',

  /**
   * The trade-specific evidence handed to the model alongside the profile.
   * Only ever facts already in the content — the prompts forbid inventing, so
   * this is the whole universe of what may be said.
   */
  evidence(c: SiteContent) {
    return {
      technologies: [...new Set(c.stackGroups?.flatMap((g) => g.items.map((i) => i.name)) ?? [])],
      employers: c.employment?.map((e) => e.company) ?? [],
      projects: c.projects?.map((p) => p.name) ?? [],
      systems: c.systems?.map((s) => s.id) ?? [],
      /* The measured claims, so the model can reuse a number but never mint
         one. Anything not in this list does not exist. */
      measured: [
        ...(c.employment?.flatMap((e) => e.impact.map((i) => i.value)) ?? []),
        ...(c.systems?.flatMap((s) => s.results.map((r) => `${r.before} → ${r.after}`)) ?? []),
      ],
    };
  },
};

/* -------------------------------------------------------------------------- */
/* language                                                                    */
/* -------------------------------------------------------------------------- */

export const i18n = {
  /**
   * Keys this profile never wants offered for translation, on top of the list
   * in `@lib/i18n`, which is the shared one and has never heard of a package
   * name.
   *
   * Everything below is an identifier in every language: a technology name, a
   * repository, a URL, a version. "PostgreSQL" is "PostgreSQL" in a German
   * advert, and a panel that offers to translate it is a panel nobody trusts.
   */
  neverTranslateKeys: [
    'stack',
    'technologies',
    'repoUrl',
    'liveUrl',
    'slug',
    'issuer',
    'language',
    'lastUsed',
    'diagram',
    'before',
    'after',
  ],
  /* Deliberately NOT here: `impact` and `metrics`. Both hold a prose label
     beside a plain value — "Turnaround time" is a phrase and
     belongs in the panel; the "3 days → 1 day" beside it is caught by `value`,
     which the shared list already skips. */
};

/* -------------------------------------------------------------------------- */
/* dashboard overview                                                          */
/* -------------------------------------------------------------------------- */

export const overview = {
  /** Where to go and add words when the homepage reads thin. */
  thinContentHint:
    'Add detail to your role responsibilities, project outcomes and the decisions on the systems section, then publish.',

  /**
   * The counts shown for the private record, in display order. Same idea as
   * `contentStats`, for the half of the data the dashboard keeps behind the
   * sign-in.
   */
  recordStats(p: PrivateData): { label: string; value: string }[] {
    return [
      { label: 'Engagements recorded', value: String(p.engagements?.length ?? 0) },
      { label: 'Documents on file', value: String(p.documents?.length ?? 0) },
    ];
  },

  /**
   * The counts shown on the overview's content panel, in display order. The
   * dashboard renders whatever this returns, so a profile with no notion of
   * "systems" simply does not list one.
   */
  contentStats(c: SiteContent): { label: string; value: string }[] {
    const technologies = c.stackGroups?.reduce((n, g) => n + g.items.length, 0) ?? 0;
    const quantified = c.employment?.reduce((n, e) => n + e.impact.length, 0) ?? 0;
    return [
      { label: 'Roles listed', value: String(c.employment?.length ?? 0) },
      { label: 'Projects listed', value: String(c.projects?.length ?? 0) },
      { label: 'Technologies listed', value: String(technologies) },
      { label: 'Systems documented', value: String(c.systems?.length ?? 0) },
      { label: 'Quantified claims', value: String(quantified) },
      { label: 'Practices listed', value: String(c.practices?.length ?? 0) },
    ];
  },
};
