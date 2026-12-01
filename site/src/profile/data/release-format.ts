/**
 * How a release's files are ordered and named, shared by every surface that
 * lists them: the downloads slideshow's panel and the page's own search markup.
 * One copy, so the file the schema names is the file the card offers first.
 */
import type { Platform, ReleaseAsset } from '@lib/github';
import { ts } from '@lib/i18n';
import { baseLocale } from './locales';
import { ui } from './ui';

const en = (value: unknown) => ts(value as never, baseLocale);

/** Windows first because most visitors are on it; unlabelled files last. */
export const PLATFORM_ORDER: Platform[] = ['windows', 'macos', 'linux', 'android', ''];

export const PLATFORM_ICON: Record<Exclude<Platform, ''>, 'windows' | 'apple' | 'linux' | 'android'> = {
  windows: 'windows',
  macos: 'apple',
  linux: 'linux',
  android: 'android',
};

export const sortAssets = (assets: readonly ReleaseAsset[]): ReleaseAsset[] =>
  [...assets].sort(
    (a, b) =>
      PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform) ||
      a.name.localeCompare(b.name),
  );

/**
 * What the machine is called, not what the compiler calls it. A mac user knows
 * whether they have Apple Silicon; almost none of them know they have an
 * `aarch64`, and the two macOS rows are otherwise identical.
 */
export const archLabel = (asset: ReleaseAsset): string => {
  if (!asset.arch) return '';
  if (asset.platform === 'macos') {
    if (asset.arch === 'arm64') return en(ui.downloads.archLabel.appleSilicon);
    if (asset.arch === 'x86-64') return en(ui.downloads.archLabel.intel);
  }
  return en(ui.downloads.archLabel[asset.arch] ?? asset.arch);
};

/** One decimal is the useful precision for an installer: 84.2 MB, not 84.23. */
export const size = (bytes: number): string =>
  bytes >= 1_048_576
    ? `${(bytes / 1_048_576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
