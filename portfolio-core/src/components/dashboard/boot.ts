/**
 * How a dashboard screen starts.
 *
 * Every screen waits for a session, loads what it shows and reports a failed
 * load as a toast, and some then keep it fresh while the tab is in front. The
 * Preact ones also have to be mounted. All of it used to be copied into each
 * screen, so it is here once.
 */

import { render, h, type ComponentType } from 'preact';
import { initShell, poll, toast } from '@core/scripts/shell';

/**
 * Runs `load` once the session is confirmed good, and again after a sign-in.
 *
 * `poll` is what to re-run while the tab is in front: usually `load` itself, or
 * a version of it that skips a tick. A sign-in replaces the timer rather than
 * stacking a second one. Returns what stops it, for an island's cleanup.
 */
export function boot(load: () => Promise<unknown>, options: { poll?: () => Promise<unknown> } = {}): () => void {
  let stop = (): void => {};

  initShell({
    onReady: async () => {
      stop();
      if (options.poll) stop = poll(options.poll);
      try {
        await load();
      } catch (error) {
        toast((error as Error).message, 'error');
      }
    },
  });

  return () => stop();
}

/**
 * Mounts a Preact island into the root the template rendered.
 *
 * Plain `preact.render` rather than an Astro `client:*` directive, because the
 * directive injects an inline hydration script and the dashboard's CSP is
 * `script-src 'self'` with nothing inline. This module is bundled and served
 * like every other dashboard script, so it needs no exception. `props` reads
 * what the island needs off the root, where the route put it.
 */
export function mountIsland(
  Component: ComponentType<any>,
  selector: string,
  props?: (root: HTMLElement) => object,
): void {
  const root = document.querySelector<HTMLElement>(selector);
  if (root) render(h(Component, props?.(root) ?? {}), root);
}
