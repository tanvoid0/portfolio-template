/**
 * The testimonials screen.
 *
 * Testimonials live inside the public content document, so a save here writes
 * the whole document back with this one key replaced — the content API only
 * accepts a full replace, not a patch.
 */

import { $, api, ask, el, guardUnsaved, initShell, run, toast } from '../shell';
import { badge } from '../../ui/badge';
import { button } from '../../ui/button';
import { empty } from '../../ui/empty';

interface Testimonial {
  id: string;
  name: string;
  role: string;
  company: string;
  quote: string;
  rating: number;
  date: string;
}

let testimonials: Testimonial[] = [];
/** What the server holds, to tell an untouched list from an edited one. */
let stored = '[]';
let editingTestimonialId: string | null = null;

async function loadTestimonials(): Promise<void> {
  const payload = await api('/api/admin/content');
  testimonials = payload.content.testimonials ?? [];
  stored = JSON.stringify(testimonials);
  renderTestimonials();
}

function ratingColour(rating: number): string {
  if (rating >= 4.5) return 'var(--color-signal)';
  if (rating >= 3.5) return 'var(--color-amber)';
  return 'var(--color-caution)';
}

function renderTestimonialGauge(): void {
  const dial = $('[data-testimonial-gauge]');
  const note = $('[data-testimonial-gauge-note]');
  const avg = testimonials.length ? testimonials.reduce((sum, t) => sum + t.rating, 0) / testimonials.length : 0;

  dial.textContent = testimonials.length ? avg.toFixed(1) : '—';
  dial.style.borderColor = testimonials.length ? ratingColour(avg) : 'var(--color-line-bright)';
  dial.style.color = testimonials.length ? ratingColour(avg) : 'var(--color-ink)';
  note.textContent = testimonials.length
    ? `From ${testimonials.length} testimonial${testimonials.length === 1 ? '' : 's'}`
    : 'No testimonials yet.';

  const maxCount = Math.max(1, ...[5, 4, 3, 2, 1].map((r) => testimonials.filter((t) => t.rating === r).length));
  $('[data-testimonial-meter]').replaceChildren(
    ...[5, 4, 3, 2, 1].map((r) => {
      const count = testimonials.filter((t) => t.rating === r).length;
      return el(
        'div',
        { class: 'flex items-center gap-3' },
        el('span', { class: 'w-10 shrink-0 font-mono text-[0.62rem] uppercase tracking-[0.12em] text-ink-dim' }, `${r} ★`),
        el(
          'span',
          { class: 'h-1.5 flex-1 bg-hull-3' },
          el('span', { class: 'block h-full', style: `width:${(count / maxCount) * 100}%;background:${ratingColour(r)}` }),
        ),
        el('span', { class: 'w-6 shrink-0 text-right font-mono text-[0.68rem] text-ink-dim' }, String(count)),
      );
    }),
  );
}

function renderTestimonialList(): void {
  $('[data-testimonial-count]').textContent = `${testimonials.length} total`;
  const mount = $('[data-testimonial-list]');

  if (!testimonials.length) {
    mount.replaceChildren(el('p', { class: empty }, 'No testimonials added yet.'));
    return;
  }

  mount.replaceChildren(
    ...testimonials.map((t) =>
      el(
        'article',
        { class: 'bg-hull p-5' },
        el(
          'div',
          { class: 'flex flex-wrap items-start justify-between gap-4' },
          el(
            'div',
            { class: 'min-w-0' },
            el(
              'p',
              { class: badge(), style: `color:${ratingColour(t.rating)};border-color:${ratingColour(t.rating)}` },
              '★'.repeat(t.rating) + '☆'.repeat(5 - t.rating),
            ),
            el('p', { class: 'mt-3 text-sm italic leading-relaxed text-ink' }, `"${t.quote}"`),
            el(
              'p',
              { class: 'mt-3 placard text-[0.6rem]' },
              [t.name, [t.role, t.company].filter(Boolean).join(', ')].filter(Boolean).join(': '),
            ),
          ),
          el(
            'div',
            { class: 'flex shrink-0 gap-2' },
            el('button', { type: 'button', class: button({ size: 'sm' }), 'data-edit-testimonial': t.id }, 'Edit'),
            el(
              'button',
              { type: 'button', class: button({ variant: 'danger', size: 'sm' }), 'data-delete-testimonial': t.id },
              'Delete',
            ),
          ),
        ),
      ),
    ),
  );
}

function renderTestimonials(): void {
  renderTestimonialGauge();
  renderTestimonialList();
}

function resetTestimonialForm(): void {
  const form = $<HTMLFormElement>('[data-testimonial-form]');
  form.reset();
  form.querySelector<HTMLInputElement>('input[name="id"]')!.value = '';
  editingTestimonialId = null;
  $('[data-testimonial-form-submit]').textContent = 'Add testimonial';
  $('[data-testimonial-cancel-edit]').hidden = true;
}

async function saveTestimonials(publish: boolean): Promise<void> {
  // The API only takes the whole document, so read it now: a copy from page load
  // would undo anything saved since by another tab or the assistant.
  const { content } = await api('/api/admin/content');
  const payload = await api(`/api/admin/content${publish ? '?publish=1' : ''}`, {
    method: 'PUT',
    body: JSON.stringify({ content: { ...content, testimonials } }),
  });

  if (publish && payload.published) {
    toast('Saved. A rebuild is running, allow about a minute.');
  } else if (publish) {
    toast(`Saved, but not published: ${payload.reason ?? 'unknown reason'}`, 'error');
  } else {
    toast('Draft saved.');
  }
  await loadTestimonials();
}


export function initTestimonials(): void {
  $('[data-testimonial-form]').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const id = editingTestimonialId ?? crypto.randomUUID();
    const existing = testimonials.find((t) => t.id === editingTestimonialId);

    const record: Testimonial = {
      id,
      name: String(data.get('name') ?? '').trim(),
      role: String(data.get('role') ?? '').trim(),
      company: String(data.get('company') ?? '').trim(),
      quote: String(data.get('quote') ?? '').trim(),
      rating: Number(data.get('rating')) || 5,
      date: existing?.date ?? new Date().toISOString().slice(0, 7),
    };

    testimonials = editingTestimonialId
      ? testimonials.map((t) => (t.id === id ? record : t))
      : [...testimonials, record];

    resetTestimonialForm();
    renderTestimonials();
    toast('Applied locally, press Save draft or Save & publish to store it.');
  });

  $('[data-testimonial-cancel-edit]').addEventListener('click', () => resetTestimonialForm());

  // Delegated so cards rendered later still work.
  $('[data-testimonial-list]').addEventListener('click', async (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!target) return;

    const editId = target.dataset.editTestimonial;
    const deleteId = target.dataset.deleteTestimonial;

    if (editId) {
      const t = testimonials.find((item) => item.id === editId);
      if (!t) return;
      const form = $<HTMLFormElement>('[data-testimonial-form]');
      form.querySelector<HTMLInputElement>('input[name="id"]')!.value = t.id;
      form.querySelector<HTMLInputElement>('input[name="name"]')!.value = t.name;
      form.querySelector<HTMLInputElement>('input[name="role"]')!.value = t.role;
      form.querySelector<HTMLInputElement>('input[name="company"]')!.value = t.company;
      form.querySelector<HTMLTextAreaElement>('textarea[name="quote"]')!.value = t.quote;
      form.querySelector<HTMLSelectElement>('select[name="rating"]')!.value = String(t.rating);
      editingTestimonialId = t.id;
      $('[data-testimonial-form-submit]').textContent = 'Save changes';
      $('[data-testimonial-cancel-edit]').hidden = false;
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    if (deleteId) {
      if (!(await ask('Remove this testimonial? This only takes effect once you save.', 'Remove'))) return;
      testimonials = testimonials.filter((t) => t.id !== deleteId);
      if (editingTestimonialId === deleteId) resetTestimonialForm();
      renderTestimonials();
    }
  });

  $('[data-save-testimonials]').addEventListener('click', (event) =>
    run(event.currentTarget as HTMLButtonElement, () => saveTestimonials(false)),
  );
  $('[data-publish-testimonials]').addEventListener('click', (event) =>
    run(event.currentTarget as HTMLButtonElement, () => saveTestimonials(true)),
  );


  guardUnsaved(
    () =>
      JSON.stringify(testimonials) !== stored ||
      !!$<HTMLFormElement>('[data-testimonial-form]').querySelector('textarea')!.value.trim(),
  );
  initShell({ onReady: () => loadTestimonials().catch((e) => toast(e.message, 'error')) });
}
