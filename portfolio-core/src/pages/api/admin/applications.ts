import type { APIRoute } from 'astro';
import { fail, ok, json, readJsonBody, sameOriginOk } from '../../../lib/http';
import { requireAdmin } from '../../../lib/auth';
import { getStore, KEYS } from '../../../lib/store';
import { applicationRow, readApplications } from '../../../lib/records';
import { transitionDates, type Application } from '../../../lib/documents';
import { sendGate } from '../../../lib/critique';
import { notifyHook } from '../../../lib/hooks';
import { seniorityCap } from '../../../lib/jobs';
import { getSiteContent } from '../../../lib/content';

export const prerender = false;

/**
 * Saved job applications. One record holds the job advert plus the CV and the
 * cover letter written for it, so re-applying or tweaking a document later does
 * not mean starting again.
 *
 * The whole list lives under one key. That is fine at this scale — a person
 * applies to tens of jobs, not thousands — and it keeps the backup story simple.
 */

const MAX_APPLICATIONS = 200;

/**
 * `GET` lists them whole, `?view=rows` lists them without their `cv`, `letter`
 * and `jobAd`, and `?id=` reads one whole.
 */
export const GET: APIRoute = async ({ request, url }) => {
  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  /* A fit carried onto a draft before the cap existed still reads green. @see `seniorityCap`. */
  const [list, content] = await Promise.all([readApplications(), getSiteContent()]);
  const capped = (a: Application) => (a.fit ? { ...a, fit: seniorityCap(a.fit, a.role, content) } : a);

  const id = url.searchParams.get('id');
  if (id) {
    const found = list.find((a) => a.id === id);
    return found ? ok({ application: capped(found) }) : fail(404, 'No application with that id.');
  }

  const applications = list.map(capped);
  const rows = url.searchParams.get('view') === 'rows';
  return json({ ok: true, applications: rows ? applications.map(applicationRow) : applications });
};

/**
 * Upsert by id. The client owns the id so a save is idempotent on retry.
 *
 * One transition is gated: a row may not become `applied` while either
 * document carries a blocking finding or has not been read back since it
 * changed (`sendGate`). The refusal is a 409 carrying the reasons, so the
 * screen and `apply:status` can print them rather than a bare error. `force`
 * in the body, from a password session only, records the override in the
 * reply and lets it through: the finding can be wrong, and a person who has
 * read it is allowed to say so. An agent token cannot, because an agent that
 * can waive the gate has no gate.
 *
 * The ingest route's own `draft` to `applied` move is not gated. That one
 * reports a submission a job board already saw, and a record that refuses to
 * say what happened is worse than one that says it late.
 */
export const PUT: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ application?: Application; force?: boolean }>(request, 1024 * 1024);
  const incoming = body?.application;

  if (!incoming || typeof incoming !== 'object' || typeof incoming.id !== 'string' || !incoming.id) {
    return fail(400, 'An application object with an id is required.');
  }

  const list = await readApplications();
  const index = list.findIndex((a) => a.id === incoming.id);
  const previous = index >= 0 ? list[index] : undefined;
  const now = new Date().toISOString();

  let forced = false;
  if ((incoming.status ?? 'draft') === 'applied' && (previous?.status ?? 'draft') !== 'applied') {
    const gate = sendGate(incoming);
    if (!gate.ok) {
      if (!(body?.force === true && guard.kind === 'password')) {
        return fail(409, 'Not ready to send.', { reasons: gate.reasons });
      }
      forced = true;
    }
  }

  const record: Application = {
    ...incoming,
    ...transitionDates(previous, incoming),
    company: String(incoming.company ?? ''),
    role: String(incoming.role ?? ''),
    reference: String(incoming.reference ?? ''),
    jobAd: String(incoming.jobAd ?? ''),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };

  if (index >= 0) list[index] = record;
  else list.unshift(record);

  if (list.length > MAX_APPLICATIONS) list.length = MAX_APPLICATIONS;

  await getStore().set(KEYS.applications, list);
  if ((record.status ?? 'draft') !== (previous?.status ?? 'draft')) {
    notifyHook('application.status', { id: record.id, from: previous?.status ?? 'draft', to: record.status ?? 'draft' });
  }
  return ok({ application: record, forced });
};

export const DELETE: APIRoute = async ({ request }) => {
  if (!sameOriginOk(request)) return fail(403, 'Cross-origin request rejected.');

  const guard = await requireAdmin(request);
  if ('error' in guard) return guard.error;

  const body = await readJsonBody<{ id?: string }>(request);
  if (!body?.id) return fail(400, 'An id is required.');

  const list = await readApplications();
  await getStore().set(
    KEYS.applications,
    list.filter((a) => a.id !== body.id),
  );
  return ok({ deleted: true });
};
