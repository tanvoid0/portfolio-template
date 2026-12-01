/**
 * Renders the token-scoped private record.
 *
 * Built entirely with DOM APIs and `textContent` — never `innerHTML` — so no
 * value from the store can ever be interpreted as markup.
 *
 * The record is read by recruiters, so it carries the same languages as the
 * public pages: every localised value is emitted once per locale inside a
 * `[data-l]` span, and the page's existing CSS decides which is displayed. A
 * value that was never translated is a plain string and appears once, with no
 * marker, exactly as `@core/components/T.astro` does it server-side.
 */

import { variants, ts, type L10n } from '@lib/i18n';
import { locales } from './data/locales';
import { fill, ui } from './data/ui';

interface Contact {
  fullName: string;
  phone: string;
  email: string;
  addressLine: string;
  postalCode: string;
  city: string;
  country: L10n;
  dateOfBirth: string;
  nationality: L10n;
  workAuthorisation: L10n;
  permitDetail: L10n;
  noticePeriod: L10n;
  salaryExpectation: L10n;
  remotePreference: L10n;
  commutableTo: L10n;
  linkedin: string;
  github: string;
}

interface EngagementEntry {
  id: string;
  period: string;
  employer: string;
  client: string;
  system: L10n;
  stack: string[];
  category: string;
  task: L10n;
  detail: L10n;
  outcome: L10n;
  ownership: string;
}

interface DocumentRecord {
  id: string;
  title: L10n;
  issuer: L10n;
  issued: string;
  expires: string | null;
  reference: L10n;
  url: string;
  note: L10n;
}

interface RecordData {
  contact?: Contact;
  engagements?: EngagementEntry[];
  documents?: DocumentRecord[];
}

/* -------------------------------------------------------------------------- */
/* tiny DOM builder                                                            */
/* -------------------------------------------------------------------------- */

type Child = Node | string | null | undefined | false;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, value);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

/** The `arrow` icon from `components/Icon.astro`, built without `innerHTML`. */
function arrowIcon(size = 14): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const attrs: Record<string, string> = {
    width: String(size),
    height: String(size),
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.4',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  };
  for (const [key, value] of Object.entries(attrs)) svg.setAttribute(key, value);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M4 12h15M13 6l6 6-6 6');
  svg.append(path);
  return svg;
}

/** The DOM equivalent of `<T>`: one node per language, marked for the CSS. */
function tx(value: L10n | undefined): Node {
  const parts = variants(value, locales);
  const fragment = document.createDocumentFragment();

  if (parts.length === 1 && parts[0]!.locale === null) {
    fragment.append(document.createTextNode(parts[0]!.value));
    return fragment;
  }

  for (const { locale, value: text } of parts) {
    const span = document.createElement('span');
    if (locale) {
      span.dataset.l = locale.code;
      span.lang = locale.html;
    }
    span.textContent = text;
    fragment.append(span);
  }
  return fragment;
}

/** A value computed per language — a formatted date, a count. */
function txEach(build: (locale: string, tag: string) => string): Node {
  const fragment = document.createDocumentFragment();
  for (const locale of locales) {
    const span = document.createElement('span');
    if (locales.length > 1) {
      span.dataset.l = locale.code;
      span.lang = locale.html;
    }
    span.textContent = build(locale.code, locale.html);
    fragment.append(span);
  }
  return fragment;
}

function panel(title: L10n, subtitle: L10n, ...body: Child[]): HTMLElement {
  return el(
    'section',
    { class: 'panel rivets p-6 pl-10 sm:p-8 sm:pl-12' },
    el(
      'header',
      { class: 'border-b border-line pb-5' },
      el('span', { class: 'placard text-amber' }, tx(subtitle)),
      el('h2', { class: 'font-display mt-2 text-2xl tracking-tight text-ink' }, tx(title)),
    ),
    ...body,
  );
}

/** Only ever emit hrefs a browser will treat as navigation — no `javascript:`. */
function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url, location.href);
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function dataRow(label: L10n, value: L10n | Node, href?: string): HTMLElement {
  const content = value instanceof Node ? value : tx(value);
  const valueNode = href
    ? el('a', { href, class: 'text-amber underline underline-offset-4 hover:text-ink' }, content)
    : el('span', { class: 'text-ink' }, content);

  return el(
    'div',
    { class: 'flex flex-col gap-1 border-b border-line py-3 sm:flex-row sm:items-baseline sm:gap-6' },
    el('dt', { class: 'placard shrink-0 text-[0.58rem] sm:w-56' }, tx(label)),
    el('dd', { class: 'readout min-w-0 break-words text-sm' }, valueNode),
  );
}

/** A technology name. Never translated, always the same chip. */
function chip(name: string): HTMLElement {
  return el(
    'span',
    { class: 'border border-line bg-hull-2 px-2 py-0.5 font-mono text-[0.65rem] text-ink-dim' },
    name,
  );
}

/* -------------------------------------------------------------------------- */
/* sections                                                                    */
/* -------------------------------------------------------------------------- */

function contactSection(c: Contact): HTMLElement {
  const t = ui.privateRecord;

  // The address is one line built from several fields, only one of which can
  // differ by language, so it is assembled per locale rather than per field.
  const address = txEach((code) =>
    [c.addressLine, `${c.postalCode} ${c.city}`.trim(), ts(c.country, code)].filter(Boolean).join(', '),
  );

  const dob = c.dateOfBirth
    ? txEach((_code, tag) =>
        new Date(c.dateOfBirth).toLocaleDateString(tag, { day: '2-digit', month: 'long', year: 'numeric' }),
      )
    : document.createTextNode('—');

  return panel(
    t.contactTitle,
    t.contactScope,
    el(
      'dl',
      { class: 'mt-6' },
      dataRow(t.fullName, c.fullName),
      dataRow(t.phone, c.phone, c.phone ? `tel:${c.phone.replace(/\s+/g, '')}` : undefined),
      dataRow(t.email, c.email, c.email ? `mailto:${c.email}` : undefined),
      dataRow(t.address, address),
      dataRow(t.dateOfBirth, dob),
      dataRow(t.nationality, c.nationality),
      dataRow(t.workAuthorisation, c.workAuthorisation),
      dataRow(t.permit, c.permitDetail),
      dataRow(t.noticePeriod, c.noticePeriod),
      dataRow(t.salaryExpectation, c.salaryExpectation),
      dataRow(t.remotePreference, c.remotePreference),
      dataRow(t.commutableTo, c.commutableTo),
      dataRow(t.linkedin, c.linkedin.replace(/^https?:\/\//, ''), safeHref(c.linkedin) ?? undefined),
      dataRow(t.github, c.github.replace(/^https?:\/\//, ''), safeHref(c.github) ?? undefined),
    ),
  );
}

function engagementsSection(entries: EngagementEntry[]): HTMLElement {
  const t = ui.privateRecord;

  // Grouped by employer, so the record reads the way the work happened.
  const groups = new Map<string, EngagementEntry[]>();
  for (const entry of entries) {
    const list = groups.get(entry.employer) ?? [];
    list.push(entry);
    groups.set(entry.employer, list);
  }

  const blocks: HTMLElement[] = [];

  for (const [employer, list] of groups) {
    blocks.push(
      el(
        'div',
        { class: 'mt-8 first:mt-6' },
        el(
          'div',
          { class: 'flex flex-wrap items-baseline justify-between gap-3 border-b border-line-bright pb-2' },
          el('h3', { class: 'font-display text-lg tracking-tight text-ink' }, employer),
          el(
            'span',
            { class: 'placard text-[0.58rem]' },
            txEach((code) => fill(ts(list.length === 1 ? t.oneEntry : t.entries, code), { n: list.length })),
          ),
        ),
        el(
          'ol',
          { class: 'mt-4 space-y-px bg-line' },
          ...list.map((entry) =>
            el(
              'li',
              { class: 'bg-hull p-4 transition-colors hover:bg-hull-2' },
              el(
                'div',
                { class: 'flex flex-wrap items-baseline gap-x-4 gap-y-1' },
                entry.category ? el('span', { class: 'readout text-[0.68rem] text-amber' }, entry.category) : null,
                el('h4', { class: 'font-display text-base leading-tight text-ink' }, tx(entry.task)),
              ),
              el('p', { class: 'mt-2 text-sm leading-relaxed text-ink-dim' }, tx(entry.detail)),
              entry.outcome
                ? el(
                    'p',
                    { class: 'mt-2 border-l-2 border-signal-dim pl-3 text-sm leading-relaxed text-ink' },
                    el('span', { class: 'placard mr-2' }, tx(t.outcome)),
                    tx(entry.outcome),
                  )
                : null,
              entry.stack?.length
                ? el('div', { class: 'mt-3 flex flex-wrap gap-1.5' }, ...entry.stack.map(chip))
                : null,
              el(
                'div',
                { class: 'mt-3 flex flex-wrap gap-x-5 gap-y-1.5' },
                ...(
                  [
                    [t.period, entry.period],
                    [t.system, entry.system],
                    [t.client, entry.client],
                    [t.basis, t.ownershipLabel[entry.ownership] ?? entry.ownership],
                  ] as [L10n, L10n][]
                ).map(([label, value]) =>
                  el(
                    'span',
                    { class: 'font-mono text-[0.65rem] text-ink-faint' },
                    tx(label),
                    ': ',
                    el('span', { class: 'text-ink-dim' }, tx(value)),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  return panel(t.engagementsTitle, t.engagementsScope, ...blocks);
}

function documentsSection(docs: DocumentRecord[]): HTMLElement {
  const t = ui.privateRecord;

  return panel(
    t.documentsTitle,
    t.documentsScope,
    el(
      'div',
      { class: 'mt-6 grid gap-px border border-line bg-line sm:grid-cols-2' },
      ...docs.map((doc) => {
        const href = doc.url ? safeHref(doc.url) : null;
        return el(
          'article',
          { class: 'bg-hull p-5' },
          el('h3', { class: 'font-display text-base leading-tight text-ink' }, tx(doc.title)),
          el('p', { class: 'mt-1.5 text-sm text-ink-dim' }, tx(doc.issuer)),
          el(
            'dl',
            { class: 'mt-4 space-y-1.5' },
            ...(
              [
                [t.issued, doc.issued || '—'],
                [t.expires, doc.expires || t.noExpiry],
                [t.reference, doc.reference || '—'],
              ] as [L10n, L10n][]
            ).map(([label, value]) =>
              el(
                'div',
                { class: 'flex gap-3 font-mono text-[0.68rem]' },
                el('dt', { class: 'w-20 shrink-0 text-ink-faint' }, tx(label)),
                el('dd', { class: 'text-ink-dim' }, tx(value)),
              ),
            ),
          ),
          doc.note ? el('p', { class: 'mt-3 text-xs leading-relaxed text-ink-faint' }, tx(doc.note)) : null,
          href
            ? el(
                'a',
                {
                  href,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  class: 'mt-4 inline-flex items-center gap-2 font-mono text-[0.68rem] text-amber hover:underline',
                },
                tx(t.viewCopy),
                arrowIcon(),
              )
            : el('p', { class: 'mt-4 font-mono text-[0.65rem] text-ink-faint' }, tx(t.onRequest)),
        );
      }),
    ),
  );
}

/* -------------------------------------------------------------------------- */

export function renderRecord(mount: HTMLElement, data: RecordData, scopes: string[]): void {
  mount.replaceChildren();

  if (scopes.includes('contact') && data.contact) mount.append(contactSection(data.contact));
  if (scopes.includes('engagements') && data.engagements?.length) {
    mount.append(engagementsSection(data.engagements));
  }
  if (scopes.includes('documents') && data.documents?.length) mount.append(documentsSection(data.documents));

  if (!mount.children.length) {
    mount.append(el('p', { class: 'panel p-8 text-center text-ink-dim' }, tx(ui.privateRecord.noScopes)));
  }
}
