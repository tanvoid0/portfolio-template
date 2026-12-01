/**
 * Which device a screenshot is drawn in.
 *
 * Nothing is authored for this. The record already says where a project runs,
 * in three places that were written for other reasons: the release's asset
 * platforms (an `.apk` is Android), the repository's `platforms` lines
 * ("Windows 10 and 11") and the stack (Flutter, Kotlin). Read together they
 * answer phone, desktop or both. Only "both" and "nobody said" need a second
 * opinion, and the picture has one: a phone capture is tall and narrow, a
 * window is not, and the file's own shape is a fact rather than a label
 * somebody has to keep in step with it.

 */
import { shotRatio } from '@lib/shot-size';
import { productFor } from './showcase';
import type { Project } from './types';

export type Device = 'phone' | 'window';

const PHONE = /\b(android|ios|iphone|ipad|mobile|flutter|kotlin|jetpack|apk)\b/i;
const DESKTOP = /\b(windows|macos|mac|linux|desktop|tauri|electron|web|browser|docker|server|astro|next\.?js|react|svelte)\b/i;

/** Wider than this is never a phone, whatever the platform says. */
const PORTRAIT = 0.75;

type Facts = Pick<Project, 'slug' | 'stack'> & { assetPrefix?: string };

/**
 * `assetPlatforms` are the release's asset platforms when the caller has them
 * (`android`, `windows`...). The prefix on a grouped app's files is read
 * as a hint, not a rule.
 */
export function platformsOf(project: Facts, assetPlatforms: readonly string[] = []): 'phone' | 'desktop' | 'both' | '' {
  const text = [...assetPlatforms, ...productFor(project).platforms, ...project.stack];
  const phone = assetPlatforms.includes('android') || text.some((t) => PHONE.test(t));
  const desktop = assetPlatforms.some((p) => p && p !== 'android') || text.some((t) => DESKTOP.test(t) && !PHONE.test(t));
  return phone && desktop ? 'both' : phone ? 'phone' : desktop ? 'desktop' : '';
}

/** One device per shot, in order. A shot that already names one keeps it. */
export async function devicesFor<S extends { src: string; device?: Device }>(
  project: Facts,
  shots: readonly S[],
  assetPlatforms: readonly string[] = [],
): Promise<(S & { device: Device })[]> {
  const where = platformsOf(project, assetPlatforms);
  return Promise.all(
    shots.map(async (shot) => {
      if (shot.device) return shot as S & { device: Device };
      const ratio = await shotRatio(shot.src);
      const tall = ratio !== null && ratio < PORTRAIT;
      const wide = ratio !== null && ratio >= PORTRAIT;
      const device: Device =
        where === 'phone' ? (wide && ratio > 1.1 ? 'window' : 'phone') : where === 'desktop' ? 'window' : tall ? 'phone' : 'window';
      return { ...shot, device };
    }),
  );
}
