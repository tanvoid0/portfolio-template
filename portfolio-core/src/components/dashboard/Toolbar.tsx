/**
 * The row of controls above a dashboard list: a search box that takes the
 * width left over, and the selects beside it.
 *
 * The board and the inbox draw the same row, so its fields and spacing are one
 * edit. What each control means is the screen's: this holds the markup, the
 * screen holds the state and passes in how to change it.
 */

import { input } from '@core/ui/field';

export interface ToolbarSelect {
  label: string;
  value: string;
  /** `[value, text]` pairs, in the order shown. */
  options: [string, string][];
  onChange: (value: string) => void;
}

export interface ToolbarSearch {
  label: string;
  placeholder: string;
  value: string;
  onInput: (value: string) => void;
  /** Marks the box for the `/` key (`scripts/shortcuts.ts`). One box per page. */
  shortcut?: boolean;
}

export function Toolbar({ search, selects }: { search: ToolbarSearch; selects: ToolbarSelect[] }) {
  return (
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <input
        data-shortcut-search={search.shortcut || undefined}
        type="search"
        autocomplete="off"
        class={input({ row: true, class: 'min-w-[14rem] flex-1' })}
        placeholder={search.placeholder}
        aria-label={search.label}
        value={search.value}
        onInput={(e) => search.onInput((e.currentTarget as HTMLInputElement).value)}
      />
      {selects.map((select) => (
        <select
          key={select.label}
          class={input({ row: true, class: 'w-auto' })}
          aria-label={select.label}
          value={select.value}
          onChange={(e) => select.onChange((e.currentTarget as HTMLSelectElement).value)}
        >
          {select.options.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      ))}
    </div>
  );
}
