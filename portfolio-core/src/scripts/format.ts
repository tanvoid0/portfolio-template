/**
 * A "tidy this box" button, for any box on any dashboard page.
 *
 * The screens that hold a wall of pasted text are not one screen — an imported
 * advert, the advert pasted into the CV panel, whatever the next page keeps —
 * and the wiring is the same every time: send what is in the box, put back what
 * comes home, offer to undo it. That wiring is here so that adding the button
 * to a new page is one call and a line of markup.
 *
 * `mode` follows whatever renders the field. Markdown where the result is
 * rendered as markdown; `plain` where it is printed to a reader as it stands,
 * which is what the public pages do with a summary. Guessing wrong is not
 * dangerous, only ugly: `POST /api/admin/format` refuses any answer whose words
 * differ from what was sent, and in `plain` mode refuses anything but moved
 * whitespace.
 *
 * Nothing here saves. The box is changed; saving is still whatever the page's
 * own Save button does.
 */

import { api, run, toast } from './shell';

export interface TidyOptions {
  /** The box being laid out. Its current value is what is sent, edits and all. */
  field: HTMLTextAreaElement | HTMLInputElement;
  button: HTMLButtonElement;
  /** Revealed after a tidy, hidden again once it is undone. */
  revert?: HTMLButtonElement | null;
  /** What the text is: "job advert", "profile summary". Steers layout, never wording. */
  what?: string;
  /** How the result will be rendered. Defaults to markdown. */
  mode?: 'markdown' | 'plain';
  /** Called whenever the box changes here, for a preview beside it. */
  onChange?: (text: string) => void;
}

export function wireTidy({ field, button, revert, what = 'text', mode = 'markdown', onChange }: TidyOptions): void {
  const set = (text: string): void => {
    field.value = text;
    onChange?.(text);
  };

  button.addEventListener('click', (event) => {
    void run(event.currentTarget as HTMLButtonElement, async () => {
      const before = field.value;
      if (!before.trim()) return;

      const payload = await api('/api/admin/format', {
        method: 'POST',
        body: JSON.stringify({ text: before, mode, what }),
      });

      set(payload.text as string);

      /* The undo is for a layout you simply prefer the old version of. It is
         not the safety net — the route refusing a rewrite is the safety net,
         and it never gets this far. */
      if (revert) {
        revert.hidden = false;
        revert.onclick = () => {
          set(before);
          revert.hidden = true;
        };
      }
      toast(`Laid out again in the same words. Save to keep it.`);
    });
  });
}
