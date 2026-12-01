/**
 * The one definition of the public content: `instance/content.json`, the stored
 * record, and every write to either. `types.ts` derives the TypeScript types
 * from it, so a field exists in one place.
 *
 * Objects are strict: a misspelt or undeclared field is an error that names its
 * path, never a value silently dropped.
 *
 * ## Languages
 *
 * Anything a person *reads as prose* is `l10n(…)`: either a plain value, which
 * shows in every language, or a map keyed by the locale codes in
 * `data/locales.ts`. See `@lib/i18n`. Technology, product, company and
 * institution names, URLs, dates, levels, tags and every `id` stay plain:
 * translating them is a bug.
 */

import { z } from 'astro/zod';

const l10n = <T extends z.ZodType>(base: T) =>
  z.union([base, z.record(z.string(), base)], { error: 'must be a value, or a map of language code to value' });

const text = l10n(z.string());
const list = l10n(z.array(z.string()));
/** Technology names, never translated. */
const stack = z.array(z.string());

export const profileSchema = z.strictObject({
  /** As it appears on a contract. Never translated. */
  name: z.string().min(1, 'a name is needed'),
  headline: text,
  roleTitles: list.describe('job titles sought; the first sits above the name on the share card. Empty is fine'),
  summary: text,
  /**
   * Named variants of `summary`, one per identity the record can honestly lead
   * with. `theme.variants.pick` chooses one from the advert; `summary` stays
   * the public one and the fallback.
   */
  summaries: z.record(z.string(), text).optional(),
  shortSummary: text,
  /** Phrases within `shortSummary` to render bold, per language. */
  shortSummaryEmphasis: list.optional(),
  location: text,
  locationRegion: text,
  countryCode: z.string(),
  /** Public contact address. Required: the contact and access links are built from it. */
  email: z.string().min(1, 'a public contact address is needed: the site links to it'),
  linkedin: z.string(),
  /** Profile URL, not a repository. Shown in the header and on the CV. */
  github: z.string(),
  availability: text,
  workAuth: text,
  /** In prose: "one month", "immediately". */
  noticePeriod: text,
  yearsExperience: z.number(),
  /** schema.org `jobTitle`. Emitted in the base locale only. */
  jobTitleForSchema: text,
  /** schema.org `knowsAbout` beyond the stack. */
  knowsAbout: z.array(z.string()).optional(),
  /** schema.org `seeks.name`: the role being looked for. */
  soughtRole: text.optional(),
  languagesSpoken: z.array(z.strictObject({ name: text, level: text, code: z.string() })),
  /** Homepage <title> and meta description. Built from name and summary when unset. */
  seoTitle: text.optional(),
  seoDescription: text.optional(),
});

/* Anything else renders as "Invalid Date", so it is refused on the way in. */
const yearMonth = z.string().regex(/^\d{4}(-(0[1-9]|1[0-2]))?$/, 'yyyy-mm, or yyyy when the month is not known');

/** One job. `impact` is what a hiring manager reads; `duties` is the rest. */
export const employmentSchema = z.strictObject({
  id: z.string(),
  role: text,
  company: z.string(),
  companyShort: z.string(),
  location: text,
  country: text,
  start: yearMonth.describe('yyyy-mm, or yyyy when the month is not known'),
  end: yearMonth.nullable().describe('yyyy-mm or yyyy, or null for the present job'),
  team: text,
  summary: text,
  duties: list,
  /** The numbers, kept apart from `duties`: `cv.ts` renders these first. */
  impact: z.array(z.strictObject({ metric: text, value: z.string() })),
  stack,
  tags: z.array(z.string()),
});

/** What is used, how deeply, and how recently. */
export const stackGroupSchema = z.strictObject({
  id: z.string(),
  label: text,
  kind: z.enum(['language', 'framework', 'infra', 'data', 'tooling', 'ai', 'other']),
  icon: z.string(),
  blurb: text,
  items: z.array(
    z.strictObject({
      name: z.string(),
      /* The three ratings are the owner's own to state, so none is required. */
      level: z.number().min(1).max(5).optional().describe('1 to 5, the owner\'s own rating'),
      years: z.number().optional(),
      lastUsed: z.string().optional().describe("a year, or 'current'"),
      note: text.optional(),
    }),
  ),
});

/** Anything shipped: a product, a service, a package, a side project. */
export const projectSchema = z.strictObject({
  id: z.string(),
  /** Also the `/projects/<slug>` URL. */
  slug: z.string(),
  name: z.string(),
  kind: z.enum(['product', 'open-source', 'internal', 'side']),
  status: z.enum(['live', 'in-progress', 'archived']).describe('only "live" projects are listed on the site'),
  period: z.string(),
  role: text,
  /** One line, for the card. */
  tagline: text,
  problem: text,
  approach: text,
  outcome: list,
  stack,
  repoUrl: z.string(),
  liveUrl: z.string(),
  /** Where the releases live when the source repository ships none. */
  releasesUrl: z.string().optional(),
  /**
   * A project that is really several downloadable apps. Each gets its own card
   * on /downloads, picked out of the shared release by file-name prefix, and
   * its logo read out of `dir` in the source repository by `sync:showcase`.
   */
  apps: z
    .array(
      z.strictObject({
        slug: z.string(),
        name: z.string(),
        tagline: text,
        assetPrefix: z.string(),
        screenshot: z.string().optional(),
        dir: z.string().optional(),
      }),
    )
    .optional(),
  /** Set by `expandApps` only: this card is one app of a grouped project. */
  assetPrefix: z.string().optional(),
  /** Published libraries that belong to the project. */
  packages: z.array(z.strictObject({ name: z.string(), url: z.string(), description: text.optional() })).optional(),
  /** Figures worth showing on the card. */
  metrics: z.array(z.strictObject({ label: text, value: z.string() })),
  /** Long-form, only rendered on the project's own page. */
  detail: list.optional(),
  /** Paths under `instance/public/`. */
  icon: z.string().optional(),
  screenshots: z.array(z.strictObject({ src: z.string(), alt: text, caption: text.optional() })).optional(),
});

/** One system, explained the way a decision record explains it. `diagram` draws it. */
export const systemSchema = z.strictObject({
  id: z.string(),
  name: text,
  context: text,
  constraints: list,
  decisions: z.array(z.strictObject({ decision: text, tradeoff: text, why: text })),
  results: z.array(z.strictObject({ metric: text, before: z.string(), after: z.string() })),
  stack,
  diagram: z.strictObject({
    nodes: z.array(
      z.strictObject({
        id: z.string(),
        label: z.string(),
        kind: z.enum(['client', 'service', 'store', 'queue', 'external']),
        x: z.number(),
        y: z.number(),
      }),
    ),
    edges: z.array(z.strictObject({ from: z.string(), to: z.string(), label: z.string().optional() })),
  }),
});

/** How the work is done: testing, delivery and operations habits. */
export const practiceSchema = z.strictObject({
  name: text,
  detail: text,
  category: z.enum(['testing', 'delivery', 'operations', 'collaboration']),
});

export const certificationSchema = z.strictObject({
  code: z.string(),
  title: text,
  issuer: z.string(),
  status: z.enum(['passed', 'in-progress', 'planned']),
  issued: z.string().describe('year, or empty when it has not happened yet'),
});

export const educationSchema = z.strictObject({
  /** The abbreviation, used unchanged in a CV. */
  degree: z.string(),
  field: text,
  institution: z.string(),
  location: text,
  start: z.union([z.literal(''), yearMonth]).describe('yyyy or yyyy-mm, empty when not known'),
  end: z.union([z.literal(''), yearMonth]).describe('yyyy or yyyy-mm, empty when not known'),
  note: text.optional(),
});

export const achievementSchema = z.strictObject({ title: text, detail: text, year: z.string() });

export const testimonialSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  role: text,
  company: z.string(),
  quote: text,
  rating: z.number().min(1).max(5),
  date: z.string().describe('yyyy-mm'),
});

export const statSchema = z.strictObject({ label: text, value: z.string(), unit: z.string().optional(), note: text });

/* -------------------------------------------------------------------------- */
/* collections: whatever a field needs that the fixed sections do not          */
/* -------------------------------------------------------------------------- */

const fieldType = z.enum(['text', 'number', 'date', 'url', 'image', 'list']);

/**
 * A list of anything: publications, licences, hours logged, exhibitions. The
 * owner declares its fields as data, and a layout section draws it.
 */
export const collectionSchema = z
  .strictObject({
    label: text,
    fields: z.array(z.strictObject({ key: z.string(), label: text, type: fieldType })),
    items: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.array(z.string())]))),
  })
  .superRefine((collection, context) => {
    const types = new Map(collection.fields.map((field) => [field.key, field.type]));
    collection.items.forEach((item, index) => {
      for (const [key, value] of Object.entries(item)) {
        const type = types.get(key);
        const wanted = type === 'number' ? typeof value === 'number' : type === 'list' ? Array.isArray(value) : typeof value === 'string';
        if (!type) context.addIssue({ code: 'custom', path: ['items', index, key], message: 'not one of this collection\'s fields' });
        else if (!wanted) context.addIssue({ code: 'custom', path: ['items', index, key], message: `wants a ${type}` });
      }
    });
  });

export const siteContentSchema = z.strictObject({
  profile: profileSchema,
  employment: z.array(employmentSchema),
  stackGroups: z.array(stackGroupSchema),
  projects: z.array(projectSchema),
  systems: z.array(systemSchema),
  practices: z.array(practiceSchema),
  certifications: z.array(certificationSchema),
  education: z.array(educationSchema),
  achievements: z.array(achievementSchema),
  testimonials: z.array(testimonialSchema),
  stats: z.array(statSchema),
  /** Keyed by a short name, which a layout section names as its `source`. */
  collections: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]*$/, 'a short name like publications'), collectionSchema).optional(),
});

/** Everything wrong with `value` as site content, one `path: reason` line each. */
export function contentProblems(value: unknown): string[] {
  const result = siteContentSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.') || 'content'}: ${issue.message}`);
}

/** Throws, naming each bad path. Called before every write of the record. */
export function assertContent(value: unknown): void {
  const problems = contentProblems(value);
  if (problems.length) throw new Error(`Content validation failed:\n  ${problems.join('\n  ')}`);
}

/* -------------------------------------------------------------------------- */
/* instance/settings.json                                                     */
/* -------------------------------------------------------------------------- */

export const settingsSchema = z.strictObject({
  /** True while `instance/` still holds the made-up demo person. */
  demo: z.boolean().optional(),
  /** Empty uses the address the host provides. */
  siteUrl: z.union([z.literal(''), z.url()]),
  /** Like `en-GB`: dates, money and the spelling asked of a model. */
  locale: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/, 'a locale like en-GB or en-US'),
  currency: z.string().regex(/^[A-Z]{3}$/, 'a three letter currency code like GBP'),
  /** Turns on region-only features: `uk` has the sponsor register check. */
  region: z.string(),
  /** Offers access links on the public pages. They need the dashboard set up. */
  accessLinks: z.boolean().optional(),
  /** Counts page views with Vercel Web Analytics. The privacy notice then says so. */
  pageViews: z.boolean().optional(),
  /** What only the owner can state on the privacy notice. */
  privacy: z
    .strictObject({
      /** The legal grounds for keeping data, as a paragraph. */
      legalBasis: z.string().optional(),
      /** Who a visitor can complain to. */
      authority: z.string().optional(),
    })
    .optional(),
  /** Colours and type. See `looks.mjs`. */
  look: z.enum(['editorial', 'clean', 'technical']).optional(),
  /** The favicon and wordmark. The look decides when unset. */
  mark: z.enum(['initials', 'prompt']).optional(),
  /** Colour overrides on top of the look, by palette token, as `#rrggbb`. */
  colors: z
    .strictObject({
      light: z.record(z.string(), z.string().regex(/^#[0-9a-fA-F]{6}$/)).optional(),
      dark: z.record(z.string(), z.string().regex(/^#[0-9a-fA-F]{6}$/)).optional(),
    })
    .optional(),
  /** Which of `profile.summaries` an advert gets, by regular expression. */
  summaryVariants: z
    .strictObject({
      fallback: z.string(),
      labels: z.record(z.string(), z.string()),
      rules: z.array(z.strictObject({ key: z.string(), title: z.string(), body: z.string() })),
    })
    .optional(),
});

export function settingsProblems(value: unknown): string[] {
  const result = settingsSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.') || 'settings'}: ${issue.message}`);
}

/** JSON Schema of the content, one of its sections, or the settings, for tools to read. */
export function jsonSchema(section?: string): unknown {
  const shape: Record<string, z.ZodType> = siteContentSchema.shape;
  const chosen = section === 'settings' ? settingsSchema : section === 'layout' ? layoutSchema : section ? shape[section] : siteContentSchema;
  if (!chosen) throw new Error(`No section "${section}". One of: ${Object.keys(shape).join(', ')}, settings, layout.`);
  return z.toJSONSchema(chosen);
}

/* -------------------------------------------------------------------------- */
/* instance/layout.json: which sections each page shows, in what order         */
/* -------------------------------------------------------------------------- */

/** Blocks that draw a fixed part of the record. */
const fixedBlocks = ['hero', 'intro', 'stats', 'projects', 'diagram', 'skills', 'contact', 'work', 'practices', 'education', 'references'] as const;
/** Blocks that draw the collection named in `source`. */
const dataBlocks = ['cards', 'table', 'timeline', 'tiles', 'bars', 'line', 'matrix', 'gallery'] as const;
/** Blocks that carry their own words, or a component of your own. */
const ownBlocks = ['text', 'quote', 'custom'] as const;

export const sectionSchema = z
  .strictObject({
    block: z.enum([...fixedBlocks, ...dataBlocks, ...ownBlocks]),
    /** The anchor in the page. Defaults to the block and source. */
    id: z.string().optional(),
    title: text.optional(),
    lead: text.optional(),
    source: z.string().optional(),
    /** Which field of the collection plays which part. */
    fields: z
      .strictObject({
        title: z.string().optional(),
        detail: z.string().optional(),
        date: z.string().optional(),
        value: z.string().optional(),
        group: z.string().optional(),
        link: z.string().optional(),
        image: z.string().optional(),
      })
      .optional(),
    /** The words of a `text` or `quote` block. */
    text: text.optional(),
    /** Who a quote is from. Only a real person's real words. */
    by: z.string().optional(),
    /** For `custom`: the name of a file in `instance/blocks/`, without `.astro`. */
    component: z.string().optional(),
  })
  .superRefine((section, context) => {
    const needs = (dataBlocks as readonly string[]).includes(section.block)
      ? 'source'
      : section.block === 'text' || section.block === 'quote'
        ? 'text'
        : section.block === 'custom'
          ? 'component'
          : undefined;
    if (needs && !section[needs]) context.addIssue({ code: 'custom', path: [needs], message: `a ${section.block} block needs this` });
  });

export const layoutSchema = z.strictObject({ home: z.array(sectionSchema), experience: z.array(sectionSchema) });

export type Layout = z.infer<typeof layoutSchema>;
export type LayoutSection = z.infer<typeof sectionSchema>;
export type Collection = z.infer<typeof collectionSchema>;

export function layoutProblems(value: unknown, content?: { collections?: Record<string, Collection> }): string[] {
  const result = layoutSchema.safeParse(value);
  if (!result.success) return result.error.issues.map((issue) => `${issue.path.join('.') || 'layout'}: ${issue.message}`);
  if (!content) return [];

  /* Names that point nowhere would otherwise render as a silently missing section. */
  const problems: string[] = [];
  for (const [page, sections] of Object.entries(result.data)) {
    sections.forEach((section, index) => {
      if (!section.source) return;
      const collection = content.collections?.[section.source];
      if (!collection) return problems.push(`${page}.${index}.source: there is no collection "${section.source}"`);
      const keys = collection.fields.map((field) => field.key);
      for (const [part, key] of Object.entries(section.fields ?? {})) {
        if (key && !keys.includes(key)) problems.push(`${page}.${index}.fields.${part}: "${section.source}" has no field "${key}"`);
      }
    });
  }
  return problems;
}
