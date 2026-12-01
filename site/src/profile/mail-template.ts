/**
 * The HTML skin for outbound mail, in this site's own editor dressing.
 *
 * Three constraints shape everything here, and they happen to agree:
 *
 * 1. Every style is an inline `style` attribute. Gmail strips `<head><style>`
 *    outright and Outlook's Word renderer mangles what survives, so inline is
 *    the only thing that lands everywhere. It also means the dashboard preview
 *    renders under the site's own `style-src 'self'` CSP, which would block a
 *    `<style>` block in the `srcdoc` iframe.
 * 2. Layout is tables with explicit widths. Outlook has no flexbox or grid.
 * 3. No webfonts and no images. The self-hosted faces cannot be loaded from an
 *    inbox, and every client blocks remote images until the reader opts in — an
 *    email whose branding is an image is an email that arrives blank. The mono
 *    face degrades to Courier New, which keeps the terminal proportion.
 *
 * Every message is built here rather than at the call sites so the dashboard
 * preview is the real template and not a drawing of it.
 */

/* Design tokens, resolved. Email cannot see `var(--color-…)`, so the palette
   is imported and spelled out here rather than copied. */
import { palette } from './palette';
import { defaultContent } from './data/site';

const VOID = palette.void;
const HULL = palette.hull;
const HULL_2 = palette.hull2;
const LINE = palette.line;
const LINE_BRIGHT = palette.lineBright;
const INK = palette.ink;
const INK_DIM = palette.inkDim;
const INK_FAINT = palette.inkFaint;
const AMBER = palette.amber;
const SIGNAL = palette.signal;

/* Mono for headings as well as for code: on this profile the display face IS
   the mono face, and Courier New is the one monospace every client has. */
const DISPLAY = "'Courier New', Courier, monospace";
const BODY = 'Arial, Helvetica, sans-serif';
const MONO = "'Courier New', Courier, monospace";

/** Everything interpolated below is attacker-influenced: labels, organisations
 *  and recipient addresses all arrive from a form. */
function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The accent rule under the header. A gradient is not a thing in email, so it
 *  is literal cells stepping from the accent to the signal colour. */
const RULE = Array.from({ length: 24 }, (_, i) => {
  const colour = i < 10 ? AMBER : i < 14 ? LINE_BRIGHT : SIGNAL;
  return `<td style="background:${colour};height:3px;line-height:3px;font-size:0">&nbsp;</td>`;
}).join('');

export interface Section {
  html: string;
  /** Plain-text equivalent. The two are written together so they cannot drift. */
  text: string;
}

export function paragraph(body: string): Section {
  return {
    html: `<p style="margin:0 0 16px;font-family:${BODY};font-size:15px;line-height:1.65;color:${INK_DIM}">${esc(body)}</p>`,
    text: body,
  };
}

/** The one thing the reader came for, set like a value in a terminal. */
export function readout(label: string, value: string): Section {
  return {
    html: `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 20px">
  <tr><td style="border:1px solid ${LINE_BRIGHT};background:${VOID};padding:20px 16px;text-align:center">
    <p style="margin:0 0 10px;font-family:${MONO};font-size:11px;letter-spacing:0.14em;color:${INK_FAINT}">// ${esc(label)}</p>
    <p style="margin:0;font-family:${MONO};font-size:32px;font-weight:bold;letter-spacing:0.22em;color:${AMBER};white-space:nowrap">${esc(value)}</p>
  </td></tr>
</table>`,
    text: `${label}: ${value}`,
  };
}

/** Label/value pairs, as a table of key material. */
export function specPlate(rows: [string, string][]): Section {
  const cells = rows
    .map(
      ([k, v]) => `<tr>
    <td style="border-bottom:1px solid ${LINE};padding:9px 12px;font-family:${MONO};font-size:11px;color:${INK_FAINT};white-space:nowrap;vertical-align:top">${esc(k)}</td>
    <td style="border-bottom:1px solid ${LINE};padding:9px 12px;font-family:${MONO};font-size:13px;color:${INK};vertical-align:top">${esc(v)}</td>
  </tr>`,
    )
    .join('\n');

  return {
    html: `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 20px;border:1px solid ${LINE};background:${HULL_2}">
${cells}
</table>`,
    text: rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
  };
}

/** Quieter than a paragraph — the security caveat nobody reads until it matters. */
export function note(body: string): Section {
  return {
    html: `<p style="margin:0 0 16px;padding-left:12px;border-left:2px solid ${LINE_BRIGHT};font-family:${BODY};font-size:13px;line-height:1.6;color:${INK_FAINT}">${esc(body)}</p>`,
    text: body,
  };
}

export interface Built {
  subject: string;
  text: string;
  html: string;
}

interface ShellOptions {
  subject: string;
  /** Sits above the title in mono, like a log level. */
  kicker: string;
  title: string;
  /** Inbox preview line. Hidden in the body so it is never said twice. */
  preheader: string;
  sections: Section[];
  /** Tints the kicker: accent for something to act on, green for a notice. */
  tone?: 'amber' | 'signal';
}

const SENDER_NAME = defaultContent.profile.name;
const SENDER_ROLE = String(defaultContent.profile.jobTitleForSchema);
const SENDER_HOST = 'this site';

/**
 * Wraps sections in the panel. Returns text and HTML together — `sendMail`
 * sends both, so a client that refuses HTML still gets a readable message.
 */
function shell({ subject, kicker, title, preheader, sections, tone = 'amber' }: ShellOptions): Built {
  const accent = tone === 'signal' ? SIGNAL : AMBER;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="supported-color-schemes" content="dark light">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${VOID};color:${INK}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;font-size:1px;line-height:1px">${esc(preheader)}</div>

<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:${VOID};padding:24px 12px">
<tr><td align="center">

  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="width:100%;max-width:600px;border:1px solid ${LINE};background:${HULL}">

    <tr><td style="padding:22px 28px 18px;border-bottom:1px solid ${LINE};background:${HULL_2}">
      <p style="margin:0;font-family:${DISPLAY};font-size:19px;font-weight:bold;letter-spacing:0.02em;color:${INK}">${SENDER_NAME}</p>
      <p style="margin:6px 0 0;font-family:${MONO};font-size:10px;letter-spacing:0.18em;text-transform:uppercase;color:${INK_FAINT}">${SENDER_ROLE}</p>
    </td></tr>

    <tr><td style="padding:0">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>${RULE}</tr></table>
    </td></tr>

    <tr><td style="padding:28px">
      <p style="margin:0 0 8px;font-family:${MONO};font-size:11px;letter-spacing:0.14em;color:${accent}">// ${esc(kicker)}</p>
      <h1 style="margin:0 0 20px;font-family:${DISPLAY};font-size:25px;font-weight:bold;line-height:1.15;color:${INK}">${esc(title)}</h1>
${sections.map((s) => s.html).join('\n')}
    </td></tr>

    <tr><td style="padding:16px 28px 20px;border-top:1px solid ${LINE};background:${VOID}">
      <p style="margin:0;font-family:${MONO};font-size:10px;line-height:1.7;letter-spacing:0.06em;color:${INK_FAINT}">
        Sent by the access system on ${SENDER_HOST}.<br>
        This mailbox is monitored, reply if something looks wrong.
      </p>
    </td></tr>

  </table>

</td></tr>
</table>
</body>
</html>`;

  const text = [
    `${SENDER_NAME}, ${SENDER_ROLE}`,
    '',
    title,
    '',
    sections.map((s) => s.text).join('\n\n'),
    '',
    '--',
    `Sent by the access system on ${SENDER_HOST}.`,
    'This mailbox is monitored, reply if something looks wrong.',
  ].join('\n');

  return { subject, text, html };
}

/* -------------------------------------------------------------------------- */
/* The messages                                                                */
/* -------------------------------------------------------------------------- */

export interface CodeMail {
  code: string;
  minutes: number;
}

/** Step one of an email-verified link: the one-time code. */
export function verificationEmail({ code, minutes }: CodeMail): Built {
  return shell({
    // The code repeats in the subject on purpose: it shows in the notification,
    // so a reader on a phone can type it without opening anything.
    subject: `Your access code: ${code}`,
    kicker: 'Verification required',
    title: 'Your access code',
    preheader: `${code}, expires in ${minutes} minutes.`,
    sections: [
      paragraph('Enter this code on the access page to open the detailed record.'),
      readout('One-time code', code),
      paragraph(`It expires in ${minutes} minutes and can be used once.`),
      note(
        'If you did not request this, you can ignore this message; the link cannot be opened without the code.',
      ),
    ],
  });
}

export interface OpenedMail {
  label: string;
  organisation?: string;
  scopes: string[];
  views: number;
  maxViews: number | null;
  agent: string;
  /** Present only when the link was gated on a verified address. */
  verifiedEmail?: string;
}

/** The notice to the owner when a link is redeemed. */
export function openedEmail({
  label,
  organisation,
  scopes,
  views,
  maxViews,
  agent,
  verifiedEmail,
}: OpenedMail): Built {
  const who = organisation ? `${label} (${organisation})` : label;

  return shell({
    subject: `Record opened: ${label}`,
    kicker: 'Access log',
    title: 'Your record was opened',
    preheader: `${who}, ${views}${maxViews === null ? '' : ` of ${maxViews}`} view${views === 1 ? '' : 's'} used.`,
    tone: 'signal',
    sections: [
      paragraph(
        verifiedEmail
          ? `${who} verified ${verifiedEmail} and opened your detailed record.`
          : `${who} opened your detailed record.`,
      ),
      specPlate([
        ['Link', label],
        ...(organisation ? ([['Organisation', organisation]] as [string, string][]) : []),
        ...(verifiedEmail ? ([['Verified', verifiedEmail]] as [string, string][]) : []),
        ['Scopes', scopes.join(', ') || 'none'],
        ['Views used', `${views}${maxViews === null ? '' : ` of ${maxViews}`}`],
        ['Client', agent],
      ]),
      note('Revoke it from your dashboard if this was not expected.'),
    ],
  });
}

/** UTC, spelled out. A notice about a sign-in is read in whatever timezone the
 *  reader is in, so the zone has to be on the face of it. */
function stamp(at: Date): string {
  return `${at.toISOString().slice(0, 10)} ${at.toISOString().slice(11, 16)} UTC`;
}

export interface SignInMail {
  at: Date;
  agent: string;
  country: string;
}

/**
 * The notice to the owner when the dashboard password is used successfully.
 *
 * Rate limiting is prevention and it is silent — it cannot tell you that a
 * guess eventually landed. This is the other half: the only signal that
 * somebody else is holding the password.
 */
export function signInEmail({ at, agent, country }: SignInMail): Built {
  return shell({
    subject: 'Dashboard sign-in',
    kicker: 'Security',
    title: 'Your dashboard was signed in to',
    preheader: `${stamp(at)}, ${agent}.`,
    tone: 'amber',
    sections: [
      paragraph('Somebody signed in to your dashboard with the admin password.'),
      specPlate([
        ['When', stamp(at)],
        ['Client', agent],
        ['Country', country],
      ]),
      note(
        'If this was you, nothing to do. If it was not, change ADMIN_PASSWORD_HASH and SESSION_SECRET now and redeploy: the first stops them signing in again, the second ends every open session, including theirs.',
      ),
    ],
  });
}

export interface BackupMail {
  filename: string;
  /** Uncompressed size of the attached JSON, in bytes. */
  bytes: number;
  parts: string[];
  tokens: number;
}

/**
 * The weekly snapshot. The file itself rides along as an attachment; this is
 * the covering note.
 */
export function backupEmail({ filename, bytes, parts, tokens }: BackupMail): Built {
  return shell({
    subject: `Weekly backup: ${filename}`,
    kicker: 'Backup',
    title: 'This week’s snapshot',
    preheader: `${filename}, ${Math.max(1, Math.round(bytes / 1024))} KB attached.`,
    tone: 'signal',
    sections: [
      paragraph(
        'Attached is this week’s copy of what the dashboard stores. Blog images are not in it: export those from Dashboard → Backup, which is also where you restore if the store is ever lost.',
      ),
      specPlate([
        ['File', filename],
        ['Size', `${Math.max(1, Math.round(bytes / 1024))} KB`],
        ['Sections', parts.join(', ')],
        ['Access links', String(tokens)],
      ]),
      note(
        'This file contains your full private record and the hashes of every issued link. It is as sensitive as the dashboard itself; keep it in the mailbox it was sent to and nowhere else.',
      ),
    ],
  });
}

/* -------------------------------------------------------------------------- */
/* Preview                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Exactly what the builders produce, filled with invented data. The dashboard
 * renders these, so the preview cannot drift from what is actually sent —
 * there is no second copy of the markup to keep in step.
 */
export function previews(): { id: string; label: string; description: string; mail: Built }[] {
  return [
    {
      id: 'verification',
      label: 'Verification code',
      description:
        'Sent to the recruiter when a link is issued with "verify this address". Without mail credentials this message cannot be sent, so those links are refused at the point of issue rather than failing later.',
      mail: verificationEmail({ code: '418 207', minutes: 10 }),
    },
    {
      id: 'opened',
      label: 'Record opened',
      description:
        'Sent to you the moment a link is redeemed. Fire-and-forget: a failure here never blocks a legitimate recruiter from opening the record.',
      mail: openedEmail({
        label: 'Hiring team',
        organisation: 'Example Technologies Ltd',
        scopes: ['engagements', 'documents', 'contact'],
        views: 1,
        maxViews: 3,
        agent: 'Chrome on Windows',
        verifiedEmail: 'talent@example.test',
      }),
    },
    {
      id: 'sign-in',
      label: 'Dashboard sign-in',
      description:
        'Sent to you whenever the admin password is accepted. The one thing that would tell you a guessed or leaked password had worked; worth knowing what it looks like before you ever get one unexpectedly.',
      mail: signInEmail({
        // Fixed date: a preview that changes on every render is noise in a diff.
        at: new Date('2026-03-14T08:42:00Z'),
        agent: 'Safari / iOS',
        country: 'GB',
      }),
    },
    {
      id: 'backup',
      label: 'Weekly backup',
      description:
        'Sent every Monday by a scheduled job, with the snapshot itself attached as JSON. The attachment cannot be shown here; everything else is exactly what arrives.',
      mail: backupEmail({
        filename: 'portfolio-backup-2026-03-16.json',
        bytes: 84_000,
        parts: ['private', 'content', 'tokens', 'log'],
        tokens: 4,
      }),
    },
  ];
}
