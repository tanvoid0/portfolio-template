/**
 * The dashboard shell: everything a dashboard page needs before its own screen.
 *
 * The dashboard is no longer one page: every section is a route of its own.
 * What all of them share is this — the same login, the same session and CSRF
 * token, the same toast, the same confirmation dialog, the same busy button,
 * and the same markdown rendering.
 *
 * All of it hangs off markup that `components/DashboardShell.astro` renders on
 * every page, so a new page is a template, a script and `initShell` — not a
 * second copy of the sign-in flow.
 */

import { LOCALE } from '../lib/region';
import { markPaths } from '@profile/data/logo';
import { parseMarkdown, type Block, type Inline } from '../lib/markdown';

/* -------------------------------------------------------------------------- */
/* helpers                                                                     */
/* -------------------------------------------------------------------------- */


export const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
export const $$ = <T extends HTMLElement = HTMLElement>(sel: string): T[] =>
  Array.from(document.querySelectorAll<T>(sel));

let csrf = '';

/**
 * The CSRF token for a request `api` cannot make.
 *
 * `api` reads a JSON body, and a streamed answer is not one. The two routes
 * that read the stream themselves still have to send the token, so they ask for
 * it here rather than keeping a second copy of it.
 */
export const csrfToken = (): string => csrf;

export async function api(path: string, options: RequestInit = {}): Promise<any> {
  const headers: Record<string, string> = { ...((options.headers as Record<string, string>) ?? {}) };
  if (options.method && options.method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-CSRF-Token'] = csrf;
  }

  const res = await fetch(path, { ...options, headers, cache: 'no-store' });
  const payload = await res.json().catch(() => ({ ok: false, error: `Request failed (${res.status})` }));

  if (res.status === 401) {
    showLogin();
    throw new Error('Session expired. Please sign in again.');
  }
  if (!payload.ok) throw Object.assign(new Error(payload.error ?? 'Request failed'), { status: res.status, payload });
  return payload;
}

let toastTimer: number | undefined;
export function toast(message: string, tone: 'ok' | 'error' = 'ok'): void {
  const node = $('[data-toast]');
  node.textContent = message;
  node.style.borderColor = tone === 'ok' ? 'var(--color-signal)' : 'var(--color-caution)';
  node.style.color = tone === 'ok' ? 'var(--color-signal)' : 'var(--color-caution)';
  // A failure has to interrupt; a confirmation can wait for a pause in speech.
  node.setAttribute('aria-live', tone === 'ok' ? 'polite' : 'assertive');
  node.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (node.hidden = true), tone === 'ok' ? 3800 : 6500);
}

/**
 * `window.confirm` in the dashboard's own skin. The dialog is a native
 * `<dialog>`, so focus trapping, Esc and the backdrop are the platform's job;
 * Esc and Cancel both leave `returnValue` as something other than `ok`, which
 * is what makes a dismissed dialog fail closed.
 */
export function ask(message: string, confirmLabel = 'Confirm'): Promise<boolean> {
  const dialog = $<HTMLDialogElement>('[data-confirm]');
  $('[data-confirm-message]').textContent = message;
  $('[data-confirm-ok]').textContent = confirmLabel;
  // Esc leaves `returnValue` untouched, so without this a dialog dismissed
  // after an earlier confirmation would still read as `ok`.
  dialog.returnValue = '';
  dialog.showModal();

  /* `close` is the event that should settle this, and in Claude Code's built-in
     browser it never fires: the dialog closes, `returnValue` reads `ok`, and
     the promise hangs with the button busy forever. So the two buttons settle
     it directly as well, and whichever event arrives first wins. */
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    dialog.addEventListener('close', () => settle(dialog.returnValue === 'ok'), { once: true });
    $('[data-confirm-ok]').addEventListener('click', () => settle(true), { once: true });
    $('[data-confirm-cancel]').addEventListener('click', () => settle(false), { once: true });
  });
}

export function fmt(iso: string | null, withTime = false): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const date = d.toLocaleDateString(LOCALE, { day: '2-digit', month: 'short', year: 'numeric' });
  return withTime ? `${date} ${d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })}` : date;
}

/** "3 days ago" reads faster than a date when you only want to know "recently?". */
export function ago(iso: string | null): string {
  if (!iso) return 'never';
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 0 || Number.isNaN(diff)) return fmt(iso);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 31) return `${days} day${days === 1 ? '' : 's'} ago`;
  return fmt(iso);
}

type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

/**
 * The attributes of the spinning logo mark, in one place. `setBusy` below writes
 * them as markup, and the islands' `BusyButton` spreads them onto its own
 * `<svg>`, so both worlds draw the same element.
 */
export const BUSY_SVG = {
  class: 'btn-busy animate-spin motion-reduce:animate-none',
  viewBox: '0 0 64 64',
  width: 14,
  height: 14,
  'aria-hidden': 'true',
  focusable: 'false',
} as const;

const busyMark = `<svg ${Object.entries(BUSY_SVG)
  .map(([name, value]) => `${name}="${value}"`)
  .join(' ')}>${markPaths}</svg>`;

/**
 * In-flight state for a fetch-backed button: disabled, with the logo mark
 * spinning ahead of the label. The mark is the signal — labels stay put, so
 * the button keeps its width and reads the same when the work finishes.
 */
export function setBusy(button: HTMLButtonElement, busy: boolean): void {
  button.disabled = busy;
  if (busy) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');

  button.querySelector('.btn-busy')?.remove();
  if (busy) button.insertAdjacentHTML('afterbegin', busyMark);
}

/**
 * The default shape for a mutating button: busy while the work runs — which
 * also blocks double-submits — and errors surfaced as a toast.
 */
export function run(button: HTMLButtonElement, fn: () => Promise<unknown>): Promise<void> {
  return runBusy((busy) => setBusy(button, busy), fn);
}

/**
 * `run` for any busy flag: `set(true)` while `fn` works, `set(false)` when it
 * settles, and a failure as a toast rather than an unhandled rejection. A
 * button's attribute and an island's own state are both a flag to flip, so
 * `run` and `useAction` are this with a different `set`.
 */
export async function runBusy(set: (busy: boolean) => void, fn: () => unknown): Promise<void> {
  set(true);
  try {
    await fn();
  } catch (error) {
    toast((error as Error).message, 'error');
  } finally {
    set(false);
  }
}

/* -------------------------------------------------------------------------- */
/* views                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * One of the three views, and only one. The page opens on `boot` — the session
 * is not known yet, and guessing wrong shows a sign-in form to someone who is
 * already signed in.
 */
function show(view: 'boot' | 'login' | 'app'): void {
  for (const name of ['boot', 'login', 'app'] as const) {
    $(`[data-view="${name}"]`).hidden = name !== view;
  }
}

/**
 * What the last screen in this tab settled on.
 *
 * Every navigation is a fresh page load that asks `/api/auth/session` again,
 * and until it answers the only honest view is `boot`. Showing that spinner on
 * every click is the tax the route split would otherwise charge, so the answer
 * is remembered for the tab: the next screen opens straight on the app and the
 * check corrects it if the session has since gone. Per tab rather than per
 * browser, and only ever a boolean — the session itself stays in the cookie.
 */
const SESSION_SEEN = 'dashboard-session';
const recallSession = (): boolean => {
  try {
    return sessionStorage.getItem(SESSION_SEEN) === '1';
  } catch {
    return false;
  }
};
const rememberSession = (signedIn: boolean): void => {
  try {
    if (signedIn) sessionStorage.setItem(SESSION_SEEN, '1');
    else sessionStorage.removeItem(SESSION_SEEN);
  } catch {
    /* storage refused; the boot spinner is the only cost */
  }
};

export const showLogin = (): void => {
  rememberSession(false);
  show('login');
  /* The only thing there is to do on this screen, including when a session has
     expired mid-edit and this view has just come back over the top of it. */
  document.querySelector<HTMLInputElement>('#password')?.focus();
};

export const showApp = (): void => {
  rememberSession(true);
  show('app');
  /* Both lists are in the DOM; the one behind a media query ignores this. A
     fourteen-entry list scrolls, and the section you are on is no use off the
     end of it. */
  $$('[data-view="app"] nav [aria-current="page"]').forEach((link) =>
    link.scrollIntoView({ block: 'nearest', inline: 'center' }),
  );
};

/* -------------------------------------------------------------------------- */
/* markdown                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The parsed answer, as DOM.
 *
 * Every node here is built with `createElement` and `createTextNode`. Nothing
 * is ever assigned to `innerHTML`, which is what makes rendering model output
 * safe without a sanitiser: a `<script>` in an answer — or in the job advert
 * the answer is quoting — arrives as five visible characters.
 */
function inlineNodes(nodes: Inline[]): Node[] {
  return nodes.map((node) => {
    if (node.t === 'text') return document.createTextNode(node.v);
    if (node.t === 'code') {
      return el(
        'code',
        { class: 'rounded border border-line bg-void/60 px-1 py-px font-mono text-[0.85em] text-amber' },
        node.v,
      );
    }
    if (node.t === 'strong') return el('strong', { class: 'font-600 text-ink' }, ...inlineNodes(node.v));
    if (node.t === 'em') return el('em', { class: 'italic' }, ...inlineNodes(node.v));

    // `parseInline` has already refused anything but http(s), mailto and
    // same-document hrefs, so this cannot be a `javascript:` link.
    const link = el(
      'a',
      { href: node.href, target: '_blank', rel: 'noopener noreferrer', class: 'text-signal underline underline-offset-2' },
      ...inlineNodes(node.v),
    );
    /* The words of a link are chosen by whoever wrote the text, which can be a
       model quoting a stranger's advert. So an outside address is shown too, and
       a private detail tucked into it can be seen before anybody clicks. */
    const written = link.textContent ?? '';
    if (!/^(https?:|mailto:)/i.test(node.href) || written === node.href) return link;
    return el('span', { class: '[overflow-wrap:anywhere]' }, link, ` (${node.href})`);
  });
}

function blockNode(block: Block): HTMLElement {
  if (block.t === 'hr') return el('hr', { class: 'border-line' });

  if (block.t === 'h') {
    // The panel already owns h2, so the answer's own headings start below it.
    const tag = (['h3', 'h4', 'h5', 'h6'] as const)[Math.min(block.level, 4) - 1]!;
    return el(tag, { class: 'font-display text-[0.95em] font-600 uppercase tracking-tight text-ink' }, ...inlineNodes(block.v));
  }

  if (block.t === 'pre') {
    return el(
      'pre',
      {
        class:
          'max-h-72 overflow-auto rounded border border-line bg-void/60 p-3 font-mono text-[0.72rem] leading-relaxed text-ink-dim',
      },
      el('code', {}, block.v),
    );
  }

  if (block.t === 'quote') {
    return el(
      'blockquote',
      { class: 'border-l-2 border-line-bright pl-3 whitespace-pre-wrap text-ink-dim' },
      ...inlineNodes(block.v),
    );
  }

  if (block.t === 'list') {
    const list = el(
      block.ordered ? 'ol' : 'ul',
      { class: `ml-4 space-y-1 ${block.ordered ? 'list-decimal' : 'list-disc'} marker:text-ink-faint` },
      ...block.items.map((item) => el('li', { class: 'pl-1' }, ...inlineNodes(item))),
    );
    if (block.ordered && block.start !== 1) list.setAttribute('start', String(block.start));
    return list;
  }

  if (block.t === 'table') {
    return el(
      'div',
      { class: 'overflow-x-auto' },
      el(
        'table',
        { class: 'w-full text-left' },
        el(
          'thead',
          {},
          el(
            'tr',
            { class: 'border-b border-line' },
            ...block.head.map((cell) => el('th', { class: 'placard px-2 py-1.5 text-[0.56rem]' }, ...inlineNodes(cell))),
          ),
        ),
        el(
          'tbody',
          {},
          ...block.rows.map((row) =>
            el(
              'tr',
              { class: 'border-b border-line/40' },
              ...row.map((cell) => el('td', { class: 'px-2 py-1.5 align-top' }, ...inlineNodes(cell))),
            ),
          ),
        ),
      ),
    );
  }

  // Newlines are kept: the prompt asks for short lines, and a paragraph that
  // reflows them into one block reads as a wall where the model wrote a list.
  return el('p', { class: 'whitespace-pre-wrap' }, ...inlineNodes(block.v));
}

export function renderMarkdown(markdown: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const block of parseMarkdown(markdown)) fragment.append(blockNode(block));
  return fragment;
}

/**
 * A container that renders markdown, and goes on rendering it.
 *
 * The one way a markdown string becomes DOM in this dashboard: the assistant's
 * answers, an imported advert, and whatever wants it next. `set` replaces the
 * body outright rather than patching it, so the same call serves a finished
 * answer, the twentieth chunk of one still arriving, and a textarea being typed
 * into a character at a time.
 *
 * `className` is the caller's layout, not its typography. The text sizing lives
 * here so that markdown reads the same wherever it is shown.
 */
export function markdownView(markdown = '', className = ''): { node: HTMLElement; set: (markdown: string) => void } {
  const node = el('div', { class: `space-y-2 text-sm leading-relaxed text-ink ${className}`.trim() });
  const set = (next: string): void => node.replaceChildren(renderMarkdown(next));

  set(markdown);
  return { node, set };
}

/* -------------------------------------------------------------------------- */
/* boot                                                                        */
/* -------------------------------------------------------------------------- */

export interface ShellOptions {
  /** Run once the session is known good: on a restored one, and again after a sign-in. */
  onReady?: () => void | Promise<void>;
  /** Run as the login view comes back, for whatever the page was holding in memory. */
  onSignOut?: () => void;
}

/**
 * Sign-in, sign-out, and the session behind both.
 *
 * Every dashboard page calls this and nothing else to get a session. A page
 * that is deep-linked to while signed out renders its own login form rather
 * than bouncing to `/dashboard`, so signing in leaves you where you were going.
 *
 * `onReady` is where a page loads what it shows. It runs after the session is
 * confirmed, never before, so nothing has to guard against a 401 it could have
 * waited for.
 */
/**
 * Re-runs a loader while the tab is in front.
 *
 * The dashboard never used to refresh itself, so work done anywhere else, a
 * pack run in a terminal, the scheduler assessing rows overnight, a second
 * tab, stayed invisible until somebody pressed Refresh. This is the whole of
 * the fix: a timer, gated on the tab being visible so a dashboard left open
 * in a background tab costs nothing, and a catch-up run the moment it comes
 * back. Polling rather than a stream because a Vercel function cannot hold
 * one past its timeout, and a small list every thirty seconds is invisible
 * in the bill.
 *
 * Errors are swallowed: a poll that fails is the next poll's problem, and a
 * toast every thirty seconds while the network is down is noise.
 */
export function poll(load: () => Promise<unknown>, everyMs = 30_000): () => void {
  let timer: number | undefined;
  const tick = () => {
    if (document.visibilityState !== 'visible') return;
    void load().catch(() => undefined);
  };
  const start = () => {
    stop();
    timer = window.setInterval(tick, everyMs);
  };
  const stop = () => {
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') tick();
  };
  document.addEventListener('visibilitychange', onVisible);
  start();
  return () => {
    stop();
    document.removeEventListener('visibilitychange', onVisible);
  };
}

export function initShell({ onReady, onSignOut }: ShellOptions = {}): void {
  const ready = async (): Promise<void> => {
    showApp();
    await onReady?.();
  };

  $('[data-login-form]').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const errorNode = $('[data-login-error]');
    const button = form.querySelector('button')!;

    setBusy(button, true);
    errorNode.hidden = true;

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: new FormData(form).get('password') }),
      });
      const payload = await res.json();

      if (!payload.ok) throw new Error(payload.error ?? 'Sign-in failed.');

      csrf = payload.csrf;
      form.reset();
      await ready();
    } catch (error) {
      errorNode.textContent = (error as Error).message;
      errorNode.hidden = false;
    } finally {
      setBusy(button, false);
    }
  });

  /* `$$`: the sidebar and the topbar each render one, and only one of them is
     ever on screen. Wiring the first alone left sign-out dead on a phone. */
  $$('[data-logout]').forEach((button) =>
    button.addEventListener('click', async () => {
      await fetch('/api/auth/session', { method: 'DELETE' });
      csrf = '';
      onSignOut?.();
      showLogin();
    }),
  );

  /* --- restore an existing session --- */
  if (recallSession()) showApp();

  fetch('/api/auth/session', { cache: 'no-store' })
    .then((res) => res.json())
    .then(async (payload) => {
      if (payload.ok) {
        csrf = payload.csrf;
        await ready();
      } else {
        showLogin();
      }
    })
    .catch(showLogin);
}

/** The browser's "leave site?" prompt, while `changed()` says something is not stored yet. */
export function guardUnsaved(changed: () => boolean): void {
  addEventListener('beforeunload', (event) => {
    if (changed()) event.preventDefault();
  });
}
