/**
 * `instance/layout.json`: which sections each page shows, in order, and whether
 * the record has anything for each one. A section with nothing is left out.
 */

import raw from '@instance/layout.json' with { type: 'json' };
import { layoutProblems, type Layout, type LayoutSection } from './schema';
import type { SiteContent } from './types';

const problems = layoutProblems(raw);
if (problems.length) throw new Error(`instance/layout.json is not valid:\n  ${problems.join('\n  ')}`);

export const layout = raw as unknown as Layout;

export function hasData(section: LayoutSection, content: SiteContent): boolean {
  switch (section.block) {
    case 'hero':
    case 'contact':
    case 'custom':
    case 'text':
    case 'quote':
      return true;
    case 'intro':
      return !!content.profile.shortSummary;
    case 'stats':
      return content.stats.length > 0;
    case 'projects':
      return content.projects.some((project) => project.status === 'live');
    case 'diagram':
      return content.systems.length > 0;
    case 'skills':
      return content.stackGroups.length > 0;
    case 'work':
      return content.employment.length > 0;
    case 'practices':
      return content.practices.length + content.profile.languagesSpoken.length > 0;
    case 'education':
      return content.education.length + content.certifications.length + content.achievements.length > 0;
    case 'references':
      return content.testimonials.length > 0;
    default:
      return (content.collections?.[section.source ?? '']?.items.length ?? 0) > 0;
  }
}

/* The anchors these sections have always had, which links point at. */
const ANCHORS: Partial<Record<LayoutSection['block'], string>> = {
  projects: 'projects',
  diagram: 'systems',
  skills: 'stack',
  contact: 'contact',
  work: 'work',
  practices: 'practice',
  education: 'certs',
  references: 'testimonials',
};

export const sectionId = (section: LayoutSection): string =>
  section.id ?? ANCHORS[section.block] ?? (section.source ? `${section.block}-${section.source}` : section.block);
