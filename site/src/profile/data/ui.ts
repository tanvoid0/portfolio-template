/**
 * Every word of chrome on this profile's own pages.
 *
 * Nothing here is content — content is in `site.ts` and is edited from the
 * dashboard. This is the furniture: section titles, button labels, the words
 * around a number.
 *
 * It lives in one file rather than inside the components for one reason: a
 * second language has to be a data change. A string typed into a `.astro` file
 * is a string the translation panel cannot see and nobody remembers to look
 * for. Everything below is `L10n`, holds a plain value today, and becomes a map
 * the day a locale is added.
 *
 * `{token}` placeholders are substituted by the component that renders them.
 */

import { LOCALE } from '@lib/region';
import type { L10n } from '@lib/i18n';

export const ui = {
  header: {
    nav: 'Section navigation',
    toggleNav: 'Toggle navigation',
    toggleTheme: 'Dark mode',
    home: 'home',
    requestRecord: 'Get in touch',
    requestRecordShort: 'Email',
    requestRecordLong: 'Get in touch',
    skipToContent: 'Skip to content',
    cvCta: 'CV',
  },

  hero: {
    available: 'Open to work',
    /** The heading when the record does not say what is being looked for. */
    about: 'About',
    lookingFor: 'Looking for',
    getInTouch: 'Get in touch',
    recordCta: 'See the work',
    /* The second button on the first screen. Deliberately not the filled one:
       a reader who wants the work reads the case, and a reader who is
       screening wants the document. Both are one click, neither is hidden
       behind the other. */
    cvCta: 'Download CV',
    caseEyebrow: 'case',
    accessCta: 'Request record',
    scroll: 'Scroll',
    /** The manifest block down the right of the hero. */
    manifest: 'whoami',
    role: 'role',
    at: 'at',
    based: 'based',
    experience: 'experience',
    stack: 'primary stack',
    status: 'status',
  },

  sections: {
    stack: {
      title: 'What I work with',
      lead: 'Skills, grouped.',
    },
    work: {
      title: 'Work record',
      lead: 'Where I have worked.',
    },
    projects: {
      title: 'Projects',
      lead: 'What each one was for, what I did, and what came of it.',
    },
    /* The homepage slideshow: every live project the hero is not already
       selling, one at a time, with the installer where there is one. */
    featured: {
      title: 'Selected work',
      lead: 'Open one for the detail.',
    },
    experience: {
      title: 'Experience',
      lead: 'Work and study.',
    },
    systems: {
      title: 'One system, properly',
      lead: 'One system end to end: what it was built against, what each decision cost, and what changed.',
    },
    practice: {
      title: 'How I work',
      lead: 'Habits, and the languages the work can be done in.',
    },
    certs: {
      title: 'Education & certification',
      lead: 'Degrees, certificates and anything else worth mentioning.',
    },
    testimonials: {
      title: 'References',
      lead: 'From people I have worked with.',
    },
    contact: {
      title: 'Contact',
      lead: 'About a role, or anything on this page.',
    },
  },

  stack: {
    filterLabel: 'Filter',
    filterGroup: 'Filter technologies',
    all: 'Everything',
    searchLabel: 'Search skills',
    searchPlaceholder: 'Search skills',
    searchCount: '{n} of {total} shown',
    /* Before anything is typed. The open set is a sample, so "all shown" over
       a few tiles would be false. */
    searchTotal: '{total} listed',
    searchEmpty: 'No skill matches that.',
    kindLabel: {
      language: 'Languages',
      framework: 'Frameworks',
      infra: 'Delivery & ops',
      data: 'Data & messaging',
      tooling: 'Testing & tooling',
      ai: 'Models & agents',
      other: 'Other',
    } as Record<string, L10n>,
    levelLabel: {
      1: 'Learning',
      2: 'Works with help',
      3: 'Works independently',
      4: 'Owns it',
      5: 'Sets the standard',
    } as Record<number, L10n>,
    gaugeLabel: '{skill}: {level} ({n} of 5)',
    years: '{n} yrs',
    current: 'current',
    lastUsed: 'last used {year}',
    empty: 'Nothing matches this filter.',
    more: 'Everything else',
  },

  work: {
    current: 'Current',
    present: 'present',
    /* Joins the two ends of a date range. A word rather than a dash, which
       reads as generated text in anything a person reads. */
    to: 'to',
    team: 'Team',
    impact: 'What changed',
    duties: 'Responsibilities',
    stack: 'Tools',
    year: 'yr',
    month: 'mo',
  },

  /* The screenshot strip. Every one of these is read by a screen reader and by
     nobody else — the controls themselves are two arrows and a row of marks. */
  gallery: {
    region: 'Screenshots',
    previous: 'Previous screenshot',
    next: 'Next screenshot',
    /** Prefixed to the shot's own caption on each jump button. */
    show: 'Screenshot',
  },

  projects: {
    /* The product's own description, from its repository, ahead of the case
       study: what it does before how it was built. */
    whatItDoes: 'What it does',
    platforms: 'Runs on',
    packages: 'Packages',
    problem: 'Problem',
    approach: 'Approach',
    outcome: 'Outcome',
    stack: 'Stack',
    repo: 'Repository',
    live: 'Live',
    readMore: 'Read the full case',
    back: 'All projects',
    /** The slideshow's primary action when the repository has a release. */
    download: 'Download {tag}',
    /** The metric `content.ts` derives from GitHub. Its value is the count. */
    releases: 'Releases shipped, latest {tag}',
    /* The homepage slideshow's controls. Heard, not seen: the buttons are
       arrows and the jump row is the products' own names. */
    slideshow: {
      region: 'Shipped products',
      previous: 'Previous product',
      next: 'Next product',
    },

    /* The index at /projects. */
    indexTitle: 'Projects',
    indexLead: 'Search by name, by what it does, or by what it was made with.',
    seeAll: 'See all {n} projects',
    filterAll: 'Everything',
    searchLabel: 'Search projects',
    searchPlaceholder: 'Search: name, stack, what it does',
    noMatch: 'Nothing matches that. Clear the search.',

    kindLabel: {
      product: 'Product',
      'open-source': 'Open source',
      internal: 'Internal',
      side: 'Side project',
    } as Record<string, L10n>,
    statusLabel: {
      live: 'Live',
      'in-progress': 'In progress',
      archived: 'Archived',
    } as Record<string, L10n>,
    empty: 'No projects published yet.',

    /* The end of a case study. Whoever reached it read the whole thing, which
       makes it the best-qualified moment on the site to offer the next step. */
    moreTitle: 'Next',
    nextCase: 'Next project',
    prevCase: 'Previous project',
    closingTitle: 'Read the whole thing?',
    closingLead:
      'That is the public depth. The per-engagement detail, the certificates and the full contact details are released by an issued link.',
    closingCta: 'Request an access link',
  },

  /* The homepage's before-and-after: the record's one stat that holds a
     `before → after` value, set as two figures side by side. */
  proof: {
    before: 'Before',
    after: 'After',
    /* Counts down in whole seconds from the slow figure, starting when the
       comparison scrolls into view, so the reader feels the number. */
    waiting: 'At the old speed: {n}s still to go.',
    waited: 'At the old speed, it would only now be done.',
    others: 'The rest of the evidence',
    /* With no before and after above them, there is no "rest" to speak of. */
    alone: 'In numbers',
  },

  systems: {
    context: 'Context',
    constraints: 'Constraints',
    decisions: 'Decisions',
    decision: 'Decision',
    tradeoff: 'Trade-off',
    why: 'Why',
    results: 'Results',
    before: 'before',
    after: 'after',
    diagramTitle: 'Topology',
    /* Filled from the diagram's own edges, so the description cannot name a
       system the drawing is not of. It used to describe the API
       whichever system the record put first. */
    diagramAlt: 'Architecture diagram of {name}: {edges}.',
    diagramEdge: '{from} to {to}',
    diagramEdgeLabelled: '{from} to {to} ({label})',
  },

  practice: {
    categoryLabel: {
      testing: 'Testing',
      delivery: 'Delivery',
      operations: 'Operations',
      collaboration: 'Collaboration',
    } as Record<string, L10n>,
    languagesTitle: 'Languages',
    languagesNote: 'With how well each is spoken.',
  },

  certs: {
    title: 'Certificates',
    statusLabel: {
      passed: 'Held',
      'in-progress': 'In progress',
      planned: 'Planned',
    } as Record<string, L10n>,
    academicTitle: 'Education',
    achievementsTitle: 'Achievements',
  },

  testimonials: {
    empty: 'No references published yet.',
  },

  contact: {
    directEyebrow: 'Direct line',
    directTitle: 'Get in touch',
    directLead:
      'For a role, a contract, or a question about anything on this page.',
    email: 'Email',
    based: 'Based',
    github: 'GitHub',
    linkedin: 'LinkedIn',
    workAuth: 'Work authorisation',
    notice: 'Notice period',
    enquirySubject: 'About a role',
    enquiryBody: 'Hello,\n\nI am getting in touch about a role.\n\n',

    /* The CV block. It sits in the direct half because it is not a favour
       being asked for — it is the document a recruiter needs before they can
       put a name forward, and making them request it costs a day for no
       protection. What it withholds is real and is stated: no phone number, no
       postal address, nothing the gated record exists to hold. */
    cvTitle: 'CV',
    cvLead:
      'The same facts as this page, laid out as a plain document.',
    cvCta: 'Open the CV',
    cvNote: 'Opens as a document. Print it or save it as PDF from there. No phone number or postal address on it.',

    accessEyebrow: 'For hiring teams',
    accessTitle: 'Detailed record access',
    accessLead:
      'The CV above is the summary. A link adds what a public page leaves off, such as contact details and documents. Released to one recipient at a time.',
    accessPoints: [
      'Issued to one person or one company, and revocable at any time.',
      'Scoped: a link releases only the sections it was issued for.',
      'Expires, and can be limited to a number of views.',
      'Optionally tied to the recipient’s email address, so a forwarded link is useless.',
    ] as L10n<string[]>,
    accessCta: 'Request record',
    accessSubject: 'Access link request',
    accessBody:
      'Hello,\n\nI would like an access link to the detailed record.\n\nCompany:\nRole:\nWhat I need to see:\n\n',
    mailtoFallback: 'If your mail client does not open, write to {email}.',
    /* The print stylesheet strips the artwork and lays the page out as a text
       record. That is a real thing a recruiter does, and nothing on the page
       said it was supported. */
    printCta: 'Print or save as PDF',
    printNote: 'Prints as a text record.',
    haveLink:
      'Already have a link? Open it directly; no account or sign-in is required. Opening it sets one strictly necessary cookie so the record stays open while you read it; nothing on these public pages sets any. See the {privacy}.',
    /* Used in place of `haveLink` when PUBLIC_GA_MEASUREMENT_ID is set, so the
       claim stays exact once analytics can set a cookie. Must keep `{privacy}`. */
    haveLinkAnalytics:
      'Already have a link? Open it directly; no account or sign-in is required. Opening it sets one strictly necessary cookie so the record stays open while you read it. The public pages set an analytics cookie only if you allow it. See the {privacy}.',
    privacyLink: 'privacy notice',
  },

  /* The token-gated record at /r/<code>. Rendered in the browser by
     `render-record.ts`, but read by the same people the public pages are. */
  privateRecord: {
    contactTitle: 'Contact, availability & authorisation',
    contactScope: 'Released scope: contact',
    engagementsTitle: 'Engagement record',
    engagementsScope: 'Released scope: engagements',
    documentsTitle: 'Degrees, certificates & references',
    documentsScope: 'Released scope: documents',

    fullName: 'Full name',
    phone: 'Phone',
    email: 'Email',
    address: 'Address',
    dateOfBirth: 'Date of birth',
    nationality: 'Nationality',
    workAuthorisation: 'Work authorisation',
    permit: 'Visa / status',
    noticePeriod: 'Notice period',
    salaryExpectation: 'Salary expectation',
    remotePreference: 'Remote / hybrid',
    commutableTo: 'Commutable to',
    linkedin: 'LinkedIn',
    github: 'GitHub',

    entries: '{n} entries',
    oneEntry: '1 entry',
    period: 'Period',
    client: 'Client',
    system: 'Work',
    stack: 'Tools',
    basis: 'Ownership',
    ownershipLabel: {
      owned: 'Owned end to end',
      shared: 'Shared ownership',
      contributed: 'Contributed to',
    } as Record<string, L10n>,
    outcome: 'Outcome',

    issued: 'Issued',
    expires: 'Expires',
    noExpiry: 'No expiry',
    reference: 'Reference',
    viewCopy: 'View copy',
    onRequest: 'Copy available on request',
    noScopes: 'This link carries no released sections. Please request an updated link.',
  },

  /* The release shelf at /downloads. Nothing here names a project — the list is
     read from GitHub at build time, so a string that named one would be the one
     place that could disagree with it. */
  downloads: {
    title: 'Download the software',
    lead: 'The projects that ship an installer, and the newest build of each. Straight from the GitHub release: no mirror, no sign-up.',
    platformLabel: {
      windows: 'Windows',
      macos: 'macOS',
      linux: 'Linux',
      android: 'Android',
    } as Record<string, L10n>,
    /* The picker groups the shelf by where a program runs, so a reader scanning
       for "something I can install on my laptop" is not reading a screenful of
       tiles to find it. The kind is read from the release's own files. */
    kindLabel: {
      desktop: 'Desktop',
      hybrid: 'Desktop and mobile',
      mobile: 'Mobile',
      web: 'Web',
    } as Record<string, L10n>,
    archLabel: {
      /* A mac user knows which of the two they bought; nobody knows they own an
         aarch64. Everywhere else the compiler's word is the common one. */
      appleSilicon: 'Apple Silicon',
      intel: 'Intel',
      arm64: 'ARM64',
      'x86-64': 'x86-64',
      x86: 'x86',
      universal: 'Universal',
    } as Record<string, L10n>,
    installTitle: 'Or install from the terminal',
    copy: 'Copy command',
    copied: 'Copied',
    shellLabel: {
      sh: 'macOS / Linux',
      powershell: 'Windows PowerShell',
    } as Record<string, L10n>,
    previousTitle: 'Previous versions ({n})',
    fileCount: '{n} files',
    notes: 'Release notes',
    count: '{n} downloads',
    tagline: 'Free, straight from the GitHub release: no mirror, no sign-up.',
    emptyTitle: 'Downloads',
    empty: 'Nothing to download here yet.',
    freshness:
      'Versions are read at build time, so this page shows the release that was current at the last deploy. The release-notes link is always the live one.',
  },

  /* The filter bar shared by the Projects index and the Downloads shelf: one
     search box, platform toggles, a frameworks menu and a sort. The copy lives
     in one place so the two pages never drift apart. */
  filters: {
    searchLabel: 'Search',
    searchPlaceholder: 'Search by name, stack or what it does',
    platformsLabel: 'Platform',
    frameworksLabel: 'Frameworks',
    frameworksSearch: 'Filter frameworks',
    frameworksCount: '{n} selected',
    sortLabel: 'Sort',
    sortOption: {
      featured: 'Featured',
      name: 'Name',
      recentProjects: 'Recently updated',
      recentDownloads: 'Recently released',
      stars: 'Most stars',
    } as Record<string, L10n>,
    clear: 'Clear filters',
    count: '{shown} of {total}',
    noMatch: 'Nothing matches those filters. Clear one to widen the search.',
  },

  /* The analytics consent banner. It renders only when PUBLIC_GA_MEASUREMENT_ID
     is set at build time; with no key there is no Google request, no cookie and
     no banner. Declining is one click, as easy as allowing, by law. */
  consent: {
    message:
      'This site uses Google Analytics to count visits, which sets cookies on your device. It stays off until you allow it.',
    accept: 'Allow analytics',
    decline: 'No thanks',
    learnMore: 'Privacy notice',
  },

  footer: {
    blurb: 'A public profile and a token-gated professional record.',
    nav: 'Footer navigation',
    sections: 'Sections',
    contact: 'Contact',
    privacy: 'Privacy',
    rights: 'All rights reserved.',
    views: '{n} page views',
    downloads: '{n} downloads',
    build: 'Static build',
    backToTop: 'Back to top',
  },

  blog: {
    title: 'Blog',
    lead: 'Notes and articles.',
    empty: 'No posts yet. The first one will appear here.',
    all: 'All posts',
    rss: 'RSS feed',
    filters: 'Filter posts',
    search: 'Search posts',
    category: 'Category',
    tags: 'Tags',
    series: 'Series',
    count: '{shown} of {total} posts',
    noMatch: 'No posts match.',
    clear: 'Clear filters',
    readingTime: '{n} min read',
    views: '{n} views',
    updated: 'Updated {date}',
    contents: 'On this page',
    copy: 'Copy',
    copied: 'Copied',
    copyFailed: 'Not copied',
    part: 'Part {n} of {total}',
    previous: 'Previous part',
    next: 'Next part',
    related: 'Keep reading',
  },
} as const;

/** A post's date, the same on the server and in every time zone. */
export const formatDate = (iso: string): string =>
  new Intl.DateTimeFormat(LOCALE, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso));

/**
 * Fills `{name}` placeholders. Localised strings keep their substitutions in
 * the sentence rather than concatenated around it, because word order moves
 * between languages and a number does not always land in the same place twice.
 */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => String(values[key] ?? match));
}

export default ui;
