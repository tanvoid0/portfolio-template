/**
 * Where the owner's data lives: `INSTANCE_DIR`, or `instance/` beside the site.
 *
 * Everything that is somebody's own (content, settings, pictures) is read from
 * here, so replacing that one folder gives a different person's site.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** @param {string} [root] the site's project directory */
export const instanceDir = (root = process.cwd()) => resolve(root, process.env.INSTANCE_DIR || '../instance');

/**
 * `instance/settings.json`, read for Node. Bundled code imports it as
 * `@instance/settings.json` instead.
 *
 * @param {string} [root]
 * @returns {{ siteUrl: string, locale: string, currency: string, region: string }}
 */
export const instanceSettings = (root) =>
  JSON.parse(readFileSync(resolve(instanceDir(root), 'settings.json'), 'utf8'));

/**
 * The canonical address: an explicit env override, then `siteUrl` in settings,
 * then the production domain Vercel injects, so canonical tags are right before
 * a custom domain is attached.
 *
 * @param {string} [root]
 * @returns {string}
 */
export const siteUrl = (root) =>
  process.env.PUBLIC_SITE_URL ||
  instanceSettings(root).siteUrl ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`) ||
  'https://example.com';
