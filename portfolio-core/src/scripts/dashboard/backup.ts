/**
 * The backup screen: export the record, and put one back.
 *
 * A restore is checked before it is applied — the file is posted with `dryRun`
 * so what it would overwrite is on screen before anything is written. Nothing
 * is reloaded afterwards: every other screen is its own page now and fetches
 * on its own next visit.
 */

import { $, $$, api, ask, el, fmt, initShell, showLogin, toast, run } from '../shell';

/** Parsed contents of the chosen file, held between "Check file" and "Restore". */
let pendingBackup: unknown = null;

function selectedParts(): string[] {
  return $$<HTMLInputElement>('[data-backup-parts] input[name="parts"]:checked').map((input) => input.value);
}

function setPreview(lines: string[]): void {
  const node = $('[data-backup-preview]');
  node.textContent = lines.join('\n');
  node.hidden = lines.length === 0;
}

function armRestore(ready: boolean): void {
  $<HTMLButtonElement>('[data-restore-backup]').disabled = !ready;
}

async function downloadBackup(): Promise<void> {
  const parts = selectedParts();
  if (parts.length === 0) {
    toast('Select at least one section to include.', 'error');
    return;
  }

  const res = await fetch(`/api/admin/backup?parts=${parts.join(',')}`, { cache: 'no-store' });
  if (res.status === 401) {
    showLogin();
    throw new Error('Session expired. Please sign in again.');
  }
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    throw new Error(payload.error ?? `Download failed (${res.status})`);
  }

  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'portfolio-backup.json';
  const url = URL.createObjectURL(await res.blob());
  const link = el('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);

  toast('Backup downloaded. It holds your record in clear text, store it privately.');
}

/** Posts the file with `dryRun` first, so the user sees the effect before it happens. */
async function sendBackup(dryRun: boolean): Promise<any> {
  const mode = $<HTMLSelectElement>('[data-backup-mode]').value;
  return api(`/api/admin/backup?mode=${mode}${dryRun ? '&dryRun=1' : ''}`, {
    method: 'POST',
    body: JSON.stringify(pendingBackup),
  });
}

function describeRestore(payload: any): string[] {
  const lines = [
    `Format   ${payload.format} v${payload.version}`,
    `Exported ${fmt(payload.exportedAt, true)}`,
    `Sections ${payload.parts.join(', ')}`,
    '',
  ];

  const report = payload.report ?? {};
  if (report.private) lines.push('Private record  → overwritten');
  if (report.content === 'restored') lines.push('Public content  → overwritten');
  if (report.content === 'cleared') lines.push('Public content  → reverted to the built-in version');
  if (report.tokens) {
    lines.push(`Access links    → ${report.tokens.written} written, ${report.tokens.removed} removed`);
  }
  if (report.log) lines.push(`Access log      → ${report.log.entries} entries replaced`);
  if (report.media) lines.push(`Blog images     → ${report.media.entries} restored`);
  if (report.posts) {
    const { written, skipped } = report.posts;
    lines.push(`Blog posts      → ${written} written`);
    if (skipped.length) lines.push(`Skipped, address taken: ${skipped.join(', ')}`);
  }

  if (payload.notes?.length) lines.push('', ...payload.notes.map((note: string) => `Note: ${note}`));
  return lines;
}

async function checkBackup(): Promise<void> {
  const file = $<HTMLInputElement>('[data-backup-file]').files?.[0];
  if (!file) throw new Error('Choose a backup file first.');

  try {
    pendingBackup = JSON.parse(await file.text());
  } catch (error) {
    pendingBackup = null;
    throw new Error(`That file is not valid JSON: ${(error as Error).message}`);
  }

  const payload = await sendBackup(true);
  setPreview(describeRestore(payload));
  armRestore(true);
  toast('File checked. Nothing has been written yet.');
}

async function applyBackup(): Promise<void> {
  if (!pendingBackup) throw new Error('Check a file first.');
  if (!(await ask('Restore this backup? The sections listed in the preview will be overwritten.', 'Restore'))) return;

  const payload = await sendBackup(false);
  setPreview([...describeRestore(payload), '', 'Restored.']);
  armRestore(false);
  pendingBackup = null;
  $<HTMLInputElement>('[data-backup-file]').value = '';


  toast('Backup restored.');
}


export function initBackup(): void {
  $('[data-download-backup]').addEventListener('click', () => downloadBackup().catch((e) => toast(e.message, 'error')));
  $('[data-check-backup]').addEventListener('click', (event) =>
    run(event.currentTarget as HTMLButtonElement, checkBackup),
  );
  $('[data-restore-backup]').addEventListener('click', async (event) => {
    await run(event.currentTarget as HTMLButtonElement, applyBackup);
    // run() re-enables on the way out; re-assert the arming gate, which a
    // successful restore has just closed.
    armRestore(Boolean(pendingBackup));
  });

  // Choosing a different file invalidates the checked one.
  $('[data-backup-file]').addEventListener('change', () => {
    pendingBackup = null;
    armRestore(false);
    setPreview([]);
  });

  initShell();
}
