import { VERCEL_DEPLOY_HOOK_URL } from 'astro:env/server';
import defaultContent from '@profile/data/site';
import type { SiteContent } from '@profile/data/types';
import { readPublicContent } from './records';
import { getStore, KEYS } from './store';

/**
 * Resolves the public content used to render the static pages.
 *
 * Read at BUILD time. Dashboard edits are stored in the database and become visible once
 * a rebuild runs (the dashboard's "Publish" button triggers one), which keeps
 * every public page a plain static document — the best case for SEO.
 */
export async function getSiteContent(): Promise<SiteContent> {
  try {
    const override = await readPublicContent<Partial<SiteContent>>();
    if (override && override.profile) {
      return {
        ...defaultContent,
        ...override,
        profile: { ...defaultContent.profile, ...override.profile },
      } as SiteContent;
    }
  } catch {
    // Fall through to the bundled content — a build must never fail because
    // the database is unreachable.
  }
  return defaultContent;
}

/* Set by `config.mjs` for a build of a site with a blog; absent under plain node. */
declare const __BUILT_PROFILE__: SiteContent['profile'] | undefined;

/**
 * The profile the static pages were built with, for the pages rendered on
 * demand. Reading the record there would publish an edit that was only saved.
 * Under `astro dev` it is the live one, as everywhere else.
 */
export async function publishedProfile(): Promise<SiteContent['profile']> {
  return typeof __BUILT_PROFILE__ === 'undefined' ? (await getSiteContent()).profile : __BUILT_PROFILE__;
}

/**
 * The Vercel deploy hook that rebuilds the static pages. Shared by the content
 * route and the overview's "publish now" fix so both agree on what "configured"
 * means.
 */
export function deployHook(): string | undefined {
  return VERCEL_DEPLOY_HOOK_URL || undefined;
}

/** Pings the hook. Returns why it did not run rather than throwing. */
export async function triggerRebuild(): Promise<{ published: boolean; reason?: string }> {
  const hook = deployHook();
  if (!hook) return { published: false, reason: 'No deploy hook configured.' };
  try {
    const res = await fetch(hook, { method: 'POST' });
    return res.ok ? { published: true } : { published: false, reason: `Deploy hook returned ${res.status}.` };
  } catch {
    return { published: false, reason: 'Deploy hook request failed.' };
  }
}

export { defaultContent };


/* -------------------------------------------------------------------------- */
/* saved, and whether it has shipped                                           */
/* -------------------------------------------------------------------------- */

/**
 * Two timestamps, and the gap between them is the whole point.
 *
 * The public pages are static, so an edit is live only once a build has run.
 * That is a correct design and a confusing one: the dashboard shows the saved
 * record, the site shows the last built one, and nothing on screen said which
 * of those the visitor is getting. "Did that go out?" was answerable only by
 * opening the site in another tab and looking.
 *
 * `savedAt > publishedAt` means there is work in the record that nobody outside
 * has seen yet. That is the only question this answers, and it is deliberately
 * a timestamp comparison rather than a diff: a content hash would be a truer
 * answer, but it would also claim "nothing to publish" after an edit that was
 * saved and reverted, and a publish button that refuses to run is worse than
 * one that occasionally runs unnecessarily.
 */
export interface ContentState {
  savedAt: string | null;
  publishedAt: string | null;
}

export async function readContentState(): Promise<ContentState> {
  try {
    const state = await getStore().get<ContentState>(KEYS.contentState);
    return { savedAt: state?.savedAt ?? null, publishedAt: state?.publishedAt ?? null };
  } catch {
    // A dashboard that cannot read this should still render. Unknown, not wrong.
    return { savedAt: null, publishedAt: null };
  }
}

async function stamp(field: keyof ContentState): Promise<void> {
  try {
    const state = await readContentState();
    await getStore().set(KEYS.contentState, { ...state, [field]: new Date().toISOString() });
  } catch {
    /* Never fail a save because the bookkeeping beside it failed. The record is
       what matters; the worst case here is a dashboard that says "unknown". */
  }
}

/** Called after the record is written. */
export const markSaved = () => stamp('savedAt');

/** Called only when a rebuild was actually triggered, never when one was merely asked for. */
export const markPublished = () => stamp('publishedAt');

/** True when the record holds something no build has shipped. */
export function hasUnpublishedChanges(state: ContentState): boolean {
  if (!state.savedAt) return false;
  if (!state.publishedAt) return true;
  return new Date(state.savedAt).getTime() > new Date(state.publishedAt).getTime();
}
