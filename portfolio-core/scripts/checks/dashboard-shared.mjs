/**
 * Self-check for the logic the dashboard screens share.
 *
 * The board, the document screen, the inbox and the advert page used to keep
 * their own copy of how to read the applications, put one back through the
 * send gate and delete one, and `run` and `useAction` both flipped a busy flag
 * around a toast. That lives once now, in `components/dashboard/applications.ts`
 * and `scripts/shell.ts`. The properties that matter: a 409 is put to the
 * person and only a yes sends it again with `force`, a no changes nothing, and
 * the colours and the spinner have one definition every screen reads.
 *
 * Pure logic only. The screens need a browser, so here the network is a `fetch`
 * stub and the DOM is a few objects.
 *
 *   node scripts/checks/dashboard-shared.mjs
 */

import '../use-fixture.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { register } from 'node:module';

register('../ts-resolve.mjs', import.meta.url);

/* -- the world the shell expects: a network, and just enough DOM for `toast` -- */

const calls = [];
const replies = [];
globalThis.fetch = async (path, init = {}) => {
  calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined });
  const { status, body } = replies.shift();
  return { status, json: async () => body };
};
const answer = (status, body) => replies.push({ status, body });

const toastNode = { style: {}, hidden: true, textContent: '', attrs: {}, setAttribute: (k, v) => (toastNode.attrs[k] = v) };
globalThis.document = { querySelector: (sel) => (sel === '[data-toast]' ? toastNode : null) };
globalThis.window = { clearTimeout() {}, setTimeout: () => 0 };

const { FIT_COLOUR, fetchApplications, putApplication, putThroughGate, confirmDelete } = await import(
  '../../src/components/dashboard/applications.ts'
);
const { runBusy, run, setBusy } = await import('../../src/scripts/shell.ts');
const { fit } = await import('@profile/theme');
const { markPaths } = await import('@profile/data/logo');

/** What a promise rejected with, so a test can ask whether it is the very error it expected. */
const thrown = (promise) => promise.then(() => assert.fail('expected a rejection'), (error) => error);

/* -- one set of colours, read by every screen ------------------------------- */

assert.deepEqual(FIT_COLOUR, { green: fit.good, amber: fit.warn, red: fit.bad }, 'the traffic light is the profile palette');
// The screens need a browser to import, so read them: none may declare a copy of its own.
for (const dir of ['components/dashboard', 'scripts/dashboard']) {
  const root = new URL(`../../src/${dir}/`, import.meta.url);
  for (const name of await readdir(root, { recursive: true })) {
    const file = `${dir}/${name}`;
    if (!/\.tsx?$/.test(name) || file === 'components/dashboard/applications.ts') continue;
    const source = await readFile(new URL(name, root), 'utf8');
    assert.ok(!/\b(?:const|let|var)\s+FIT_COLOUR\b/.test(source), `${file} keeps its own copy of the shared colours`);
  }
}

/* -- reading and writing the list ------------------------------------------- */

answer(200, { ok: true, applications: [{ id: 'a' }, { id: 'b' }] });
assert.deepEqual(await fetchApplications(), [{ id: 'a' }, { id: 'b' }]);
assert.deepEqual(calls.pop(), { path: '/api/admin/applications', method: 'GET', body: undefined });

answer(200, { ok: true });
assert.deepEqual(await fetchApplications(), [], 'a store that has never held one is an empty list');

answer(500, { ok: false, error: 'boom' });
await assert.rejects(fetchApplications(), { message: 'boom', status: 500 });

answer(200, { ok: true, application: { id: 'a' } });
await putApplication({ id: 'a' }, true);
assert.deepEqual(calls.pop(), {
  path: '/api/admin/applications',
  method: 'PUT',
  body: { application: { id: 'a' }, force: true },
});

/* -- the send gate: a refusal is a question, and only a yes sends it again --- */

const refusal = (reasons) => Object.assign(new Error('Not ready to send.'), { status: 409, payload: { reasons } });
const question = 'Not ready to send:\n• one\n• two\n\nMark it applied anyway?';

/** A gate run with every step it takes recorded in order. `puts` are what the writes answer, in turn. */
async function gate(puts, yes) {
  const trail = [];
  const queue = [...puts];
  const result = await putThroughGate(
    async (force) => {
      trail.push(`put:${force}`);
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    {
      refused: () => trail.push('refused'),
      forced: () => trail.push('forced'),
      confirm: async (message, label) => {
        trail.push('ask');
        assert.equal(message, question, 'every reason is named');
        assert.equal(label, 'Send anyway');
        return yes;
      },
    },
  );
  return { trail, result };
}

let outcome = await gate([{ application: 'sent' }], true);
assert.deepEqual(outcome.trail, ['put:false'], 'a write the gate lets through asks nothing');
assert.deepEqual(outcome.result, { application: 'sent' });

outcome = await gate([refusal(['one', 'two']), { application: 'forced' }], true);
assert.deepEqual(outcome.trail, ['put:false', 'refused', 'ask', 'forced', 'put:true'], 'a yes forces the second write');
assert.deepEqual(outcome.result, { application: 'forced' });

outcome = await gate([refusal(['one', 'two']), { application: 'forced' }], false);
assert.deepEqual(outcome.trail, ['put:false', 'refused', 'ask'], 'a no writes nothing more');
assert.equal(outcome.result, null, 'and says so');

const notAGate = [
  refusal(undefined),
  Object.assign(new Error('down'), { status: 500, payload: { reasons: ['one', 'two'] } }),
  new Error('offline'),
];
for (const failure of notAGate) {
  assert.equal(await thrown(gate([failure], true)), failure, `${failure.message} is thrown as it came, not put as a question`);
}

const lost = new Error('lost on the way');
assert.equal(await thrown(gate([refusal(['one', 'two']), lost], true)), lost, 'a forced write that fails is thrown, not swallowed');

// The real `api` builds the error the gate reads, so check the pair together
// rather than only an error written by hand.
calls.length = 0;
answer(409, { ok: false, error: 'Not ready to send.', reasons: ['one', 'two'] });
answer(200, { ok: true, application: { id: 'a', status: 'applied' }, forced: true });
const sent = await putThroughGate((force) => putApplication({ id: 'a' }, force), { confirm: async () => true });
assert.equal(sent.application.status, 'applied');
assert.deepEqual(
  calls.map((c) => c.body.force),
  [false, true],
  'refused first, forced second',
);

/* -- delete, after asking ---------------------------------------------------- */

calls.length = 0;
const asked = [];
const decide = (yes) => async (message, label) => (asked.push([message, label]), yes);

assert.equal(await confirmDelete('a', decide(false)), false);
assert.equal(calls.length, 0, 'a no deletes nothing');
assert.deepEqual(asked.pop(), ['Delete this application, including its CV and cover letter?', 'Delete']);

answer(200, { ok: true, deleted: true });
assert.equal(await confirmDelete('a', decide(true)), true);
assert.deepEqual(calls.pop(), { path: '/api/admin/applications', method: 'DELETE', body: { id: 'a' } });

answer(500, { ok: false, error: 'not deleted' });
await assert.rejects(confirmDelete('a', decide(true)), { message: 'not deleted' }, 'a failed delete is not reported as done');

/* -- the busy flag, for a button and for an island's state alike -------------- */

const flips = [];
const flag = (on) => flips.push(on);

await runBusy(flag, async () => 'fine');
assert.deepEqual(flips.splice(0), [true, false]);

await runBusy(flag, async () => {
  throw new Error('async failure');
});
assert.deepEqual(flips.splice(0), [true, false], 'busy clears when the work fails');
assert.equal(toastNode.textContent, 'async failure', 'and the failure is a toast');
assert.equal(toastNode.attrs['aria-live'], 'assertive');

await runBusy(flag, () => {
  throw new Error('sync failure');
});
assert.deepEqual(flips.splice(0), [true, false], 'a plain function that throws is handled the same way');
assert.equal(toastNode.textContent, 'sync failure');

const button = {
  disabled: false,
  html: '',
  attrs: {},
  setAttribute: (k, v) => (button.attrs[k] = v),
  removeAttribute: (k) => delete button.attrs[k],
  querySelector: () => null,
  insertAdjacentHTML: (_where, html) => (button.html = html),
};

// Read inside the work and asserted outside it: `run` would toast a failed
// assertion rather than let it fail the test.
let during;
await run(button, async () => {
  during = { disabled: button.disabled, busy: button.attrs['aria-busy'] };
});
assert.deepEqual(during, { disabled: true, busy: 'true' }, 'the button is disabled and marked busy while the work runs');
assert.equal(button.disabled, false);
assert.equal('aria-busy' in button.attrs, false);

setBusy(button, true);
assert.equal(
  button.html,
  `<svg class="btn-busy animate-spin motion-reduce:animate-none" viewBox="0 0 64 64" width="14" height="14" aria-hidden="true" focusable="false">${markPaths}</svg>`,
  'the spinner markup is what it was before it was shared',
);

/* -- the project form writes what was changed and nothing else -------------- */

const { toValues, upsertProject } = await import('../../src/scripts/dashboard/project-fields.ts');

const stored = {
  id: 'a', slug: 'a', name: 'A', status: 'live', tagline: { en: 'One', de: 'Eins' },
  outcome: { en: ['x'], de: ['y'] }, detail: ['p one', 'p two'], apps: [{ slug: 'app' }],
  metrics: [{ label: { en: 'Users', de: 'Nutzer' }, value: '5' }], extra: 1,
};
const form = toValues(stored, 'en');
assert.deepEqual(upsertProject([stored], 'a', form, 'en'), [stored], 'an untouched form changes nothing');

const [edited] = upsertProject([stored], 'a', { ...form, tagline: 'Two', outcome: 'x\nz', metrics: 'Users | 9', status: 'archived' }, 'en');
assert.deepEqual(edited, {
  ...stored, status: 'archived', tagline: { en: 'Two', de: 'Eins' }, outcome: { en: ['x', 'z'], de: ['y'] },
  metrics: [{ label: { en: 'Users', de: 'Nutzer' }, value: '9' }],
}, 'other languages and unknown keys survive an edit');

const added = upsertProject([stored], null, { ...toValues({}, 'en'), name: 'B', slug: 'b', status: 'live', stack: 'Rust, Go' }, 'en');
assert.equal(added.length, 2);
assert.deepEqual([added[1].id, added[1].stack, added[1].outcome, 'releasesUrl' in added[1]], ['b', ['Rust', 'Go'], [], false]);
assert.throws(() => upsertProject([stored], null, { ...form, name: 'Again' }, 'en'), /already uses the slug/);
assert.throws(() => upsertProject([stored], 'gone', form, 'en'), /no longer/);
assert.throws(() => upsertProject([stored], 'a', { ...form, metrics: 'no divider' }, 'en'), /needs a/);

console.log('dashboard-shared: all checks passed');
