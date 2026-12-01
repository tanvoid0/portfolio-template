/**
 * The small UI pieces every panel on the document screen shares: a button that
 * shows the logo mark spinning while its work runs, and the hook that drives
 * one. The vanilla screen did this with `setBusy`/`run` against a real button
 * element; a component is the island's version of the same thing.
 */

import { useState } from 'preact/hooks';
import type { ComponentChildren, JSX } from 'preact';
import { markPaths } from '@profile/data/logo';
import { BUSY_SVG, runBusy } from '@core/scripts/shell';

type ButtonProps = JSX.IntrinsicElements['button'];

/** Runs an async action with a local busy flag, surfacing any error as a toast. `run` in the shell, with state for the flag. */
export function useAction(): readonly [boolean, (fn: () => Promise<unknown> | unknown) => Promise<void>] {
  const [busy, setBusy] = useState(false);
  return [busy, (fn) => runBusy(setBusy, fn)];
}

interface BusyButtonProps extends ButtonProps {
  busy?: boolean;
  children?: ComponentChildren;
}

/** A button whose label stays put while the mark spins ahead of it, so the width never jumps. */
export function BusyButton({ busy = false, children, class: className, ...rest }: BusyButtonProps) {
  return (
    <button type="button" class={className} disabled={busy} aria-busy={busy ? 'true' : undefined} {...rest}>
      {busy && <svg {...BUSY_SVG} dangerouslySetInnerHTML={{ __html: markPaths }} />}
      {children}
    </button>
  );
}
