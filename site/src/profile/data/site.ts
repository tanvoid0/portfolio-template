/**
 * PUBLIC content: `instance/content.json`, checked against the schema.
 *
 * It is the seed written into the database on first run, the fallback when the
 * store is empty or unreachable, and the copy to restore from. Everything in it
 * is rendered into static HTML. Nothing private belongs in it.
 */

import raw from '@instance/content.json' with { type: 'json' };
import { contentProblems } from './schema';
import type { SiteContent } from './types';

const problems = contentProblems(raw);
if (problems.length) throw new Error(`instance/content.json is not valid:\n  ${problems.join('\n  ')}`);

export const defaultContent = raw as unknown as SiteContent;

export default defaultContent;
