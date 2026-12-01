import type { ComponentChildren } from 'preact';
import { badge } from './badge';

interface BadgeProps {
  tone?: 'neutral' | 'ok' | 'active' | 'idle' | 'danger';
  class?: string;
  children: ComponentChildren;
}

/** The island twin of `Badge.astro`. */
export function Badge({ tone, class: className, children }: BadgeProps) {
  return <span class={badge({ tone, class: className })}>{children}</span>;
}
