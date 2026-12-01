/* -------------------------------------------------------------------------- */
/* model                                                                       */
/* -------------------------------------------------------------------------- */

export interface CvHeader {
  name: string;
  title: string;
  location: string;
  phone: string;
  email: string;
  linkedin: string;
}

export interface CvExperience {
  role: string;
  company: string;
  location: string;
  /** Already formatted for display, e.g. "Mar 2026". */
  start: string;
  end: string;
  bullets: string[];
}

/**
 * One project on a CV. Deliberately not `CvExperience` with the dates renamed:
 * a project has no employer and no continuous period, and an ATS that finds
 * "Company" empty on an experience entry scores it worse than it scores a
 * project entry that never claimed one.
 */
export interface CvProject {
  name: string;
  /** "Author", "Maintainer", "Lead developer". */
  role: string;
  /** Already formatted for display, e.g. "2024 – present". */
  period: string;
  /** Technology names, printed as one line. */
  stack: string[];
  /** Repository or live URL. One link; a CV is not a link farm. */
  url: string;
  bullets: string[];
}

export interface CvDocument {
  kind: 'cv';
  /** Used for the print filename and the browser tab. */
  filename: string;
  header: CvHeader;
  summary: string;
  skills: { label: string; items: string[] }[];
  experience: CvExperience[];
  /**
   * Optional, because most trades do not have one. Where the work itself is
   * the evidence — software, design, research tooling — a CV without a
   * projects section is missing the half a reviewer actually reads, and
   * folding projects into `additional` loses the bullets.
   *
   * A profile that never sets it renders exactly as before: every consumer
   * below treats an absent array as an empty section and skips the heading.
   */
  projects?: CvProject[];
  education: { qualification: string; institution: string; location: string; period: string; note: string }[];
  certifications: { title: string; issuer: string; date: string }[];
  languages: string[];
  additional: { label: string; value: string }[];
}

export interface LetterDocument {
  kind: 'letter';
  filename: string;
  sender: { name: string; addressLines: string[]; phone: string; email: string; linkedin: string };
  recipient: { name: string; company: string; addressLines: string[] };
  date: string;
  subject: string;
  greeting: string;
  paragraphs: string[];
  closing: string;
  signature: string;
}

export type ApplicationDocument = CvDocument | LetterDocument;

/**
 * Which parts of the record go on this particular CV.
 *
 * Indexes into the baseline document's own arrays, not ids: the baseline is
 * rebuilt from the record every time, in the record's order, so index 2 is the
 * same role on Tuesday as it was on Monday. Ids would mean inventing them in
 * every profile's `cv.ts` for a feature that only ever compares one document
 * with the one it was just built from.
 *
 * An absent or empty array means "everything" — the common case, and the one
 * that must not need a decision.
 */
export interface CvSelection {
  experience?: number[];
  projects?: number[];
}
