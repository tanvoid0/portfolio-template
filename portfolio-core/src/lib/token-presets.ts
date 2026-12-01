/**
 * Starting points for an agent token: the scopes a known job needs, chosen from
 * one list instead of ticked from memory.
 *
 * A plain table with nothing to run, so the dashboard script, the page template,
 * a test and `pnpm agent-token` all read the same one: the script's default
 * scopes are `copy-edit` and `job-hunt` together, read from here rather than
 * listed again. It imports a type and nothing else, which keeps it safe to bundle
 * for the browser, where `agent-tokens.ts` (the store, the hashing) has no
 * business going, and safe for that script to load without them.
 *
 * The scope ids are typed against the vocabulary in `agent-tokens.ts`, and
 * `scripts/test-agents.mjs` pins the rest: each n8n role holds exactly what its
 * workflow requests under the route table, and `NEEDS_PRIVATE_READ` is true of
 * that table.
 *
 * The n8n sets are what each workflow in `docs/n8n` asks for. Every one opens by
 * calling `/api/admin/overview`, which wants `content:read` as well as
 * `private:read`, so the roles that make that call hold both.
 */

import type { AgentScopeGrant } from './agent-tokens';

export interface TokenPreset {
  id: string;
  label: string;
  scopes: readonly AgentScopeGrant[];
  /** One or two sentences on why these scopes, shown under the picker. */
  note: string;
}

export const TOKEN_PRESETS: readonly TokenPreset[] = [
  {
    id: 'copy-edit',
    label: 'Copy editing',
    scopes: ['content:read', 'content:write'],
    note: 'Reads the record and saves drafts. Cannot publish and cannot read the private record. pnpm agent-token asks for this and Job hunt together unless told otherwise.',
  },
  {
    id: 'job-hunt',
    label: 'Job hunt (all roles)',
    scopes: ['jobs', 'documents', 'private:read', 'content:read'],
    note: 'The whole pipeline in one token: import and assess adverts, write and critique documents, track applications. Reads the private record.',
  },
  {
    id: 'n8n-sourcer',
    label: 'n8n Sourcer',
    scopes: ['jobs'],
    note: 'Imports the watched boards into the inbox. It never reads the private record, so it cannot assess fit.',
  },
  {
    id: 'n8n-assessor',
    label: 'n8n Assessor',
    scopes: ['jobs', 'private:read', 'content:read'],
    note: 'Reads the inbox and assesses fit, which sends the private record to the model. content:read is for the overview check every workflow opens with.',
  },
  {
    id: 'n8n-writer',
    label: 'n8n Writer',
    scopes: ['documents', 'private:read', 'jobs', 'content:read'],
    note: 'Writes the CV and letter and saves them as drafts. A document carries contact details, so it needs private:read. content:read is for the overview check.',
  },
  {
    id: 'n8n-recruiter',
    label: 'n8n Recruiter',
    scopes: ['documents', 'private:read', 'jobs'],
    note: 'Reads a draft back and critiques it against the record. Critique also files its verdict on the application, which is why it needs jobs.',
  },
  {
    id: 'n8n-registrar',
    label: 'n8n Registrar',
    scopes: ['jobs', 'private:read', 'content:read'],
    note: 'The weekly sweep: follow-up dates, interviews due, and re-assessing parked adverts. content:read is for the overview check.',
  },
];

/**
 * Scopes whose routes read the private record, so they do little without
 * `private:read` beside them: `documents` (generate, translate and critique all
 * disclose it) and `jobs` (the fit assessment and apply). The dashboard ticks
 * `private:read` when one of these is ticked by hand. A preset is not adjusted,
 * because it says exactly what it means: the Sourcer holds `jobs` alone on
 * purpose.
 */
export const NEEDS_PRIVATE_READ: readonly string[] = ['documents', 'jobs'];

export interface SecretSnippet {
  id: string;
  label: string;
  text: string;
}

/**
 * The ways a fresh secret gets handed to something, built from the secret and
 * the origin alone, the same shape of function as `pairingString`. Only the hash
 * is stored, so the browser makes these from the one reveal and nothing else
 * could.
 *
 * ponytail: the curl line always calls the content route, so a token without
 * `content:read` gets a 403 from it. That still proves the token authenticates.
 * Pick the route from the scopes if it ever confuses anyone.
 */
export function secretSnippets(origin: string, secret: string): SecretSnippet[] {
  const base = origin.replace(/\/+$/, '');
  return [
    { id: 'env', label: 'Env line', text: `PORTFOLIO_TOKEN=${secret}` },
    { id: 'export', label: 'Shell export', text: `export PORTFOLIO_TOKEN='${secret}'` },
    {
      id: 'curl',
      label: 'curl header',
      text: `curl -s ${base}/api/admin/content -H "Authorization: Bearer ${secret}"`,
    },
    { id: 'n8n', label: 'n8n header value', text: `Bearer ${secret}` },
  ];
}
