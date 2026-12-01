/**
 * The projects list and form on the content screen.
 *
 * The JSON editor stays the one copy of the draft: this reads from it, writes
 * into it, and saves through the same call as the "Save draft" button.
 */

import { $, el, run, toast } from '../shell';
import { button } from '../../ui/button';
import { input } from '../../ui/field';
import { empty } from '../../ui/empty';
import { kebab } from '../../lib/format';
import { t } from '../../lib/i18n';
import { baseLocale } from '@profile/data/locales';
import { STATUSES, blankProject, toValues, upsertProject, type ProjectRecord } from './project-fields';

/** `undefined`: closed. `null`: a new project. A string: the slug being edited. */
let editing: string | null | undefined;
let save: () => Promise<void>;
/** The form's values as opened, so only real typing counts as unsaved. */
let opened = '';

const editor = () => $<HTMLTextAreaElement>('[data-content-editor]');
const form = () => $<HTMLFormElement>('[data-project-form]');
const control = (name: string) => form().elements.namedItem(name) as HTMLInputElement;

function draft(): any {
  try {
    return JSON.parse(editor().value);
  } catch (error) {
    throw new Error(`The JSON editor does not hold valid JSON: ${(error as Error).message}`);
  }
}

/** Puts the new array in the editor and saves; a refused save leaves the editor as it was. */
async function commit(change: (projects: ProjectRecord[]) => ProjectRecord[]): Promise<void> {
  const content = draft();
  content.projects = change(content.projects);
  const before = editor().value;
  editor().value = JSON.stringify(content, null, 2);
  try {
    await save();
  } catch (error) {
    editor().value = before;
    renderProjects();
    throw error;
  }
}

function open(project: ProjectRecord | null): void {
  editing = project ? String(project.slug) : null;
  const values = toValues(project ?? blankProject(), baseLocale);
  for (const [name, value] of Object.entries(values)) control(name).value = value;
  $('[data-project-title]').textContent = project ? `Edit ${project.name}` : 'New project';
  form().hidden = false;
  opened = snapshot();
  form().scrollIntoView({ block: 'start' });
  control('name').focus({ preventScroll: true });
}

function close(): void {
  editing = undefined;
  form().hidden = true;
  // Back to the list, not wherever the shorter page happens to land.
  $('[data-projects]').scrollIntoView({ block: 'nearest' });
}

const snapshot = () => JSON.stringify([...new FormData(form())]);
export const projectFormDirty = () => editing !== undefined && snapshot() !== opened;

function row(project: ProjectRecord): HTMLElement {
  const status = el('select', {
    class: input({ row: true, class: '!w-auto !py-1.5 !text-xs' }),
    'aria-label': `Status of ${project.name}`,
  });
  for (const value of STATUSES) status.append(el('option', { value }, value));
  status.value = project.status;
  status.addEventListener('change', () => {
    status.disabled = true;
    commit((all) => all.map((p) => (p.slug === project.slug ? { ...p, status: status.value } : p)))
      .then(() => toast(`${project.name} is now ${status.value}. Draft saved.`))
      .catch((error) => toast((error as Error).message, 'error'));
  });

  const edit = el('button', { type: 'button', class: button({ size: 'sm' }) }, 'Edit');
  edit.addEventListener('click', () => open(project));

  return el(
    'li',
    { class: 'flex flex-wrap items-center gap-3 bg-hull px-4 py-3' },
    el(
      'div',
      { class: 'min-w-0 flex-1' },
      el('p', { class: 'font-display text-base text-ink' }, String(project.name)),
      el('p', { class: 'truncate text-xs text-ink-faint' }, t<string>(project.tagline, baseLocale) ?? ''),
    ),
    status,
    edit,
  );
}

/** Redraws from the editor. Hidden for a profile whose content has no such projects. */
export function renderProjects(): void {
  let projects: unknown;
  try {
    projects = draft().projects;
  } catch {
    return; // Mid-edit JSON: keep the last good list.
  }
  const usable = Array.isArray(projects) && projects.every((p) => p && 'slug' in p && 'tagline' in p);
  $('[data-projects]').hidden = !usable;
  if (!usable) return;
  const all = projects as ProjectRecord[];
  $('[data-project-list]').replaceChildren(
    ...(all.length ? all.map(row) : [el('li', { class: empty }, 'No projects yet.')]),
  );
}

export function initProjects(saveDraft: () => Promise<void>): void {
  save = saveDraft;
  $('[data-project-new]').addEventListener('click', () => open(null));
  $('[data-project-cancel]').addEventListener('click', close);
  editor().addEventListener('change', renderProjects);

  // A new project's slug follows its name until somebody types their own.
  let slugFromName = '';
  control('name').addEventListener('input', () => {
    if (editing !== null || control('slug').value !== slugFromName) return;
    slugFromName = kebab(control('name').value);
    control('slug').value = slugFromName;
  });

  form().addEventListener('submit', (event) => {
    event.preventDefault();
    void run($<HTMLButtonElement>('[data-project-save]'), async () => {
      if (editing === undefined) return;
      const values = Object.fromEntries(new FormData(form())) as Record<string, string>;
      const target = editing;
      await commit((all) => upsertProject(all, target, values, baseLocale));
      close();
      toast('Project saved to the draft. Publish to put it on the site.');
    });
  });
}
