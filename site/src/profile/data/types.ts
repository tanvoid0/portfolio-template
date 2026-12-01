/**
 * The content types, derived from `schema.ts`, which is where the fields and
 * their meaning are declared.
 *
 * PUBLIC content (these types) is baked into the static HTML at build time.
 * PRIVATE content is typed in `private-default.ts` and only ever served through
 * an authenticated or token-scoped API route.
 */

import type { z } from 'astro/zod';
import type * as schema from './schema';

export type Profile = z.infer<typeof schema.profileSchema>;
export type Employment = z.infer<typeof schema.employmentSchema>;
export type StackGroup = z.infer<typeof schema.stackGroupSchema>;
export type Project = z.infer<typeof schema.projectSchema>;
export type SystemCase = z.infer<typeof schema.systemSchema>;
export type Practice = z.infer<typeof schema.practiceSchema>;
export type Certification = z.infer<typeof schema.certificationSchema>;
export type Education = z.infer<typeof schema.educationSchema>;
export type Achievement = z.infer<typeof schema.achievementSchema>;
export type Testimonial = z.infer<typeof schema.testimonialSchema>;
export type SiteContent = z.infer<typeof schema.siteContentSchema>;
