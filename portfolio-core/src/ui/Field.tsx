import type { ComponentChildren } from 'preact';
import { fieldClass } from './field';
import { cx } from './variants';

interface FieldProps {
  label: string;
  hint?: string;
  /** Layout for the wrapper: `mt-4`. */
  class?: string;
  children: ComponentChildren;
}

/** The island twin of `Field.astro`: a caption, the control, and an optional line of help, in one `<label>`. */
export function Field({ label, hint, class: className, children }: FieldProps) {
  return (
    <label class={cx(fieldClass.root, className)}>
      <span class={fieldClass.label}>{label}</span>
      {children}
      {hint && <span class={fieldClass.hint}>{hint}</span>}
    </label>
  );
}
