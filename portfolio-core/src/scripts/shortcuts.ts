/**
 * Keyboard shortcuts for the dashboard.
 *
 * One function, wired once from `DashboardShell`, so every screen has the same
 * keys. `tinykeys` is 400 bytes and earns its place by being a correct
 * implementation of the awkward parts: the `g j` sequence, modifier
 * normalisation, and not firing while the caret is in a field.
 *
 * The navigation and help keys act here. The two contextual keys, `a` to assess
 * the focused inbox row and `s` to save the document on screen, are dispatched
 * as events instead, so the island that owns the action listens for it and this
 * module stays the single place every key is declared. A screen with no island
 * listening simply ignores them.
 */

import { tinykeys } from 'tinykeys';

/** True while the caret is in something editable, where a bare letter is text, not a command. */
function typing(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(input|textarea|select)$/i.test(target.tagName);
}

export function initShortcuts(): void {
  const help = document.querySelector<HTMLDialogElement>('[data-shortcuts-help]');

  tinykeys(window, {
    'g j': (event) => {
      if (typing(event)) return;
      location.href = '/dashboard/jobs';
    },
    'g a': (event) => {
      if (typing(event)) return;
      location.href = '/dashboard/applications';
    },
    // The focused search box, wherever a screen marks one. The inbox is the one
    // that does; elsewhere there is nothing to focus and the key does nothing.
    '/': (event) => {
      if (typing(event)) return;
      const search = document.querySelector<HTMLInputElement>('[data-shortcut-search]');
      if (search) {
        event.preventDefault();
        search.focus();
        search.select();
      }
    },
    '?': (event) => {
      if (typing(event) || !help) return;
      event.preventDefault();
      if (help.open) help.close();
      else help.showModal();
    },
    // Assess the focused inbox row. Only the inbox listens.
    a: (event) => {
      if (typing(event)) return;
      window.dispatchEvent(new CustomEvent('shortcut:assess'));
    },
    // Save the document on screen. Only the document screen listens.
    s: (event) => {
      if (typing(event)) return;
      window.dispatchEvent(new CustomEvent('shortcut:save'));
    },
  });
}
