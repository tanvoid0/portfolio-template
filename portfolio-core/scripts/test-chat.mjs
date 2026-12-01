/**
 * Self-check for the dashboard assistant's tools.
 *
 * The properties that matter, in the order they can hurt:
 *
 *   1. A path from the model cannot reach the prototype chain, and cannot
 *      invent structure the shape validator would later reject.
 *   2. A proposal never touches the stored record — it produces a copy.
 *   3. The diff is a truthful account of the change: keep every line the diff
 *      calls "same" or "add" and you have exactly the new value back.
 *
 *   node scripts/test-chat.mjs
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

const {
  getPath,
  setPath,
  coerceValue,
  asText,
  diffLines,
  buildEdit,
  outline,
  fit,
  sseFrames,
  toMessages,
  jsonSchema,
  coerceSteps,
  coerceAsk,
  describeTool,
  TOOL_DECLARATIONS: DECLARATIONS,
} = await import('../src/lib/chat.ts');

/* -- paths ----------------------------------------------------------------- */

const record = {
  profile: { name: 'Alex', email: 'a@b.c', years: 8 },
  projects: [{ title: 'One', tags: ['api'] }, { title: 'Two', tags: [] }],
};

assert.equal(getPath(record, 'profile.email'), 'a@b.c');
assert.equal(getPath(record, 'projects.0.title'), 'One');
assert.deepEqual(getPath(record, 'projects.1.tags'), []);
assert.equal(getPath(record, 'profile.nothing'), undefined, 'a missing leaf reads as absent, not an error');
assert.equal(getPath(record, 'nothing.at.all'), undefined, 'walking off the record stops rather than throwing');

/* A collection is addressed by a member's id as well as by its position, so a
   follow-up names the advert it was just shown rather than counting rows whose
   numbers move under it. A digit run stays a position even when some member's
   id reads the same, which is the only way the two can collide. */
const inbox = [
  { id: 'greenhouse-1000001', title: 'Backend Engineer', fit: { score: 72 } },
  { id: '0', title: 'An advert whose id is a number' },
];

assert.equal(getPath(inbox, 'greenhouse-1000001.title'), 'Backend Engineer', 'a member is reachable by its id');
assert.equal(getPath(inbox, 'greenhouse-1000001.fit.score'), 72, 'and the walk carries on into it');
assert.equal(getPath(inbox, '0.title'), 'Backend Engineer', 'a digit run is still a position');
assert.equal(getPath(inbox, 'no-such-advert'), undefined, 'an id nothing carries reads as absent');

// Prototype pollution is the whole reason these paths are validated: the model
// writes the string and a dashboard is one `__proto__.isAdmin` away from a bad day.
for (const bad of ['__proto__.polluted', 'constructor.prototype.x', 'profile.__proto__']) {
  assert.throws(() => setPath(record, bad, 'x'), /not a field/, `"${bad}" is refused`);
}
assert.equal({}.polluted, undefined, 'nothing leaked onto Object.prototype');

assert.throws(() => setPath(record, 'profile.deep.deeper', 'x'), /does not exist/, 'a missing parent is refused');
assert.throws(() => setPath(record, '', 'x'), /empty path/);
assert.throws(() => setPath(record, 'profile.email.inner', 'x'), /not an object/, 'a string is not a branch');

const edited = setPath(record, 'profile.email', 'new@b.c');
assert.equal(edited.profile.email, 'new@b.c');
assert.equal(record.profile.email, 'a@b.c', 'the original is untouched — a proposal is a copy');
assert.notEqual(edited.projects, record.projects, 'the copy shares nothing with the original');

/* -- value coercion -------------------------------------------------------- */

// A text field takes the text verbatim, or "2024" becomes the number 2024 and
// a version string changes type on the way in.
assert.equal(coerceValue('a@b.c', '2024'), '2024', 'a string field keeps the string');
assert.equal(coerceValue('a@b.c', '["not","a","list"]'), '["not","a","list"]');
assert.equal(coerceValue(8, '9'), 9, 'a number field parses JSON');
assert.deepEqual(coerceValue([], '["api","db"]'), ['api', 'db']);
assert.deepEqual(coerceValue(null, '{"a":1}'), { a: 1 });
assert.equal(coerceValue(null, 'plain words'), 'plain words', 'unparseable JSON falls back to the raw string');
assert.equal(coerceValue(undefined, 'hello'), 'hello');

assert.equal(asText(undefined), '');
assert.equal(asText('text'), 'text');
assert.equal(asText([1]), '[\n  1\n]');

/* -- diff ------------------------------------------------------------------ */

assert.deepEqual(diffLines('same', 'same'), [{ type: 'same', text: 'same' }]);

const before = 'one\ntwo\nthree';
const after = 'one\ntwo and a half\nthree\nfour';
const diff = diffLines(before, after);

assert.deepEqual(
  diff.filter((l) => l.type !== 'same').map((l) => `${l.type} ${l.text}`),
  ['del two', 'add two and a half', 'add four'],
  'only the lines that actually moved are marked',
);

// The property, not the shape: the diff has to reconstruct both sides.
const rebuilt = (types) => diff.filter((l) => types.includes(l.type)).map((l) => l.text).join('\n');
assert.equal(rebuilt(['same', 'add']), after, 'same + add is the new value');
assert.equal(rebuilt(['same', 'del']), before, 'same + del is the old value');

assert.deepEqual(diffLines('', 'new'), [{ type: 'add', text: 'new' }], 'a value appearing is all additions');
assert.deepEqual(diffLines('gone', ''), [{ type: 'del', text: 'gone' }], 'a value emptying is all deletions');

// The bail-out for very long values is still a truthful diff, just a coarse one.
const long = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
const coarse = diffLines(long, `${long}\nextra`);
assert.equal(coarse.filter((l) => l.type === 'same').length, 0, 'the long path stops trying to align');
assert.equal(
  coarse.filter((l) => l.type === 'add').map((l) => l.text).join('\n'),
  `${long}\nextra`,
  'and still rebuilds the new value exactly',
);

/* -- proposals ------------------------------------------------------------- */

const proposal = buildEdit(
  'content',
  record,
  [
    { path: 'profile.email', value: 'new@b.c' },
    { path: 'profile.name', value: 'Alex' }, // unchanged
    { path: 'projects.0.tags', value: '["api","db"]' },
  ],
  'Update the contact address.',
);

assert.equal(proposal.kind, 'edit');
assert.deepEqual(
  proposal.changes.map((c) => c.path),
  ['profile.email', 'projects.0.tags'],
  'a value that is already correct is not offered as a change',
);
assert.equal(proposal.changes[0].before, 'a@b.c');
assert.equal(proposal.changes[0].after, 'new@b.c');
assert.deepEqual(proposal.next.projects[0].tags, ['api', 'db'], 'every edit lands on ONE document');
assert.equal(proposal.next.profile.email, 'new@b.c');
assert.equal(record.profile.email, 'a@b.c', 'the stored record is never the thing being edited');
assert.equal(record.projects[0].tags.length, 1);

assert.throws(
  () => buildEdit('content', record, [{ path: 'profile.missing.leaf', value: 'x' }], 'why'),
  /does not exist/,
  'a bad path fails the whole proposal rather than half-applying it',
);

/* -- outline and fit ------------------------------------------------------- */

const paths = outline(record);
assert.ok(paths.includes('profile.email: string a@b.c'), 'a leaf is listed with its value');
assert.ok(paths.some((p) => p.startsWith('projects: array(2)')), 'an array is listed with its length');
assert.ok(paths.some((p) => p.startsWith('projects.0.title:')), 'one sample element shows the element shape');

assert.deepEqual(fit(record), record, 'a small value goes back whole');

const big = { blurb: 'x'.repeat(20_000) };
const fitted = fit(big);
assert.equal(fitted.tooLarge, true);
assert.ok(Array.isArray(fitted.outline), 'a large value goes back as paths, never truncated JSON');
assert.ok(JSON.stringify(fitted).length < 5_000, 'and the outline is actually smaller than the value');

/* A long STRING has no paths to narrow to, so the outline above would tell the
   model to ask more precisely for the thing it just asked precisely for. It
   gets the text, and — the part that matters — it is told the reply was cut and
   the record was not. The panel reading a saved advert and reporting the RECORD
   as truncated is the bug this asserts against. */
/* Measured as the string, not as its JSON. An advert is mostly newlines, each
   of which costs two characters once stringified, so a text that fits with room
   to spare used to come back sliced at exactly its own length and stamped
   `truncated: true` — the same lie about the record, from the other side. */
const newlined = `${'advert line\n'.repeat(495)}`;
assert.ok(newlined.length < 6_000, 'the fixture is under the limit');
assert.ok(JSON.stringify(newlined).length > 6_000, 'and over it once escaped');
assert.equal(fit(newlined), newlined, 'a string that fits goes back whole, escapes notwithstanding');

const longString = fit('advert '.repeat(2_000));
assert.equal(longString.truncated, true, 'a long string says it was cut');
assert.ok(longString.text.startsWith('advert '), 'and hands back the text it could fit');
assert.ok(!('outline' in longString), 'a string is never sent back as a path outline');
assert.match(longString.note, /intact/i, 'and says the record itself is whole');

/* -- the OpenAI translation ------------------------------------------------ */

/* A local model behind an OpenAI-compatible proxy is the development upstream,
   and the whole route speaks Gemini either way. What must hold is that a turn
   translated into OpenAI's vocabulary keeps every tool result attached to the
   call it answers — mismatch the ids and the server rejects the round, or
   worse, answers the wrong question. */

{
  const turn = [
    { role: 'user', parts: [{ text: 'what is my email' }] },
    {
      role: 'model',
      parts: [
        { text: 'thinking', thought: true },
        { text: 'Let me look.' },
        { functionCall: { name: 'read_data', args: { resource: 'content', path: 'profile.email' } } },
        { functionCall: { name: 'read_data', args: { resource: 'private' } } },
      ],
    },
    {
      role: 'user',
      parts: [
        { functionResponse: { name: 'read_data', response: { result: 'a@b.c' } } },
        { functionResponse: { name: 'read_data', response: { error: 'nope' } } },
      ],
    },
  ];

  const messages = toMessages(turn);
  assert.deepEqual(
    messages.map((m) => m.role),
    ['user', 'assistant', 'tool', 'tool'],
    'each Gemini turn becomes the OpenAI messages it corresponds to',
  );

  const assistant = messages[1];
  assert.equal(assistant.content, 'Let me look.', 'reasoning parts stay out of the visible answer');
  assert.equal(assistant.tool_calls.length, 2);
  assert.equal(
    JSON.parse(assistant.tool_calls[0].function.arguments).path,
    'profile.email',
    'arguments cross as a JSON string, not an object',
  );

  // The property that matters: response N answers call N, by id.
  assert.equal(messages[2].tool_call_id, assistant.tool_calls[0].id);
  assert.equal(messages[3].tool_call_id, assistant.tool_calls[1].id);
  assert.notEqual(assistant.tool_calls[0].id, assistant.tool_calls[1].id, 'two calls in one turn get two ids');

  // A round that ends in a proposal sends no tool results at all, and the next
  // turn is an ordinary one — the ids from the abandoned round must not leak
  // into it.
  const plain = toMessages([{ role: 'model', parts: [{ text: 'Shall I?' }] }, { role: 'user', parts: [{ text: 'yes' }] }]);
  assert.deepEqual(plain.map((m) => m.role), ['assistant', 'user']);
  assert.equal(plain[0].tool_calls, undefined, 'a turn with nothing called carries no tool_calls key');

  /* A screenshot crosses as OpenAI's multi-part content. It is the one place
     these two vocabularies differ by more than a spelling, and a turn WITHOUT a
     picture must stay a plain string — a server that predates the array form
     still has to understand the ordinary case. */
  const looked = toMessages([
    {
      role: 'user',
      parts: [
        { text: 'This is what that page looks like right now.' },
        { inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } },
      ],
    },
  ]);
  assert.deepEqual(
    looked[0].content,
    [
      { type: 'text', text: 'This is what that page looks like right now.' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
    ],
    'an image turn becomes text plus image_url',
  );
  assert.equal(typeof plain[1].content, 'string', 'and a turn with no image is still a plain string');
}

/* -- the steps a human is asked to approve ---------------------------------- */

/**
 * `coerceSteps` is what stands between a model's idea of a plan and a sequence
 * that runs in somebody's logged-in browser. It rejects rather than repairs,
 * because a half-dropped sequence runs its remaining steps against a page that
 * never reached the state they assumed.
 */
{
  const ok = coerceSteps([
    { action: 'type', selector: '@r3', text: 'backend engineer' },
    { action: 'select', selector: '#country', text: 'United Kingdom' },
    { action: 'press', selector: '@r3' },
    { action: 'click', selector: '@r9' },
  ]);
  assert.ok(Array.isArray(ok), 'the four acting verbs are all steps');
  assert.equal(ok[2].text, 'Enter', 'a press with no key means Enter');
  assert.equal(ok[0].selector, '@r3', 'a ref is a selector as far as the server is concerned');

  assert.ok(coerceSteps([{ action: 'navigate', selector: 'https://x.test' }]).error, 'navigating is not a step');
  assert.ok(coerceSteps([{ action: 'shot', selector: 'body' }]).error, 'nor is looking');
  assert.ok(coerceSteps([{ action: 'select', selector: '#c' }]).error, 'select needs the option');
  assert.ok(coerceSteps([{ action: 'press', selector: '@r1', text: 'F12' }]).error, 'press takes named keys only');
  assert.ok(coerceSteps([{ action: 'click' }]).error, 'a step with no target is refused, not repaired');
  assert.ok(coerceSteps([]).error, 'an empty plan is not a plan');
}

/* -- the question a human is asked to answer -------------------------------- */

/**
 * `ask_user` is the one proposal that performs nothing, so what has to hold is
 * the shape: two real options, or it is not a choice and the card stops the
 * turn for nothing.
 */
{
  const card = coerceAsk({
    question: 'Which of these should I tailor first?',
    options: [{ label: 'The Globex backend role', detail: 'Closes on Friday' }, { label: 'The Initech one' }, 'The Initech one'],
  });

  assert.equal(card.kind, 'ask');
  assert.equal(card.options.length, 2, 'the repeated option is dropped rather than shown twice');
  assert.equal(card.options[0].detail, 'Closes on Friday');
  assert.equal(card.options[1].detail, '', 'an option written as a bare string still works');
  assert.equal(card.multi, false, 'one answer unless the model says otherwise');
  assert.equal(card.other, true, 'and a way to say something nobody wrote a button for');

  assert.equal(coerceAsk({ question: 'x', options: ['a', 'b'], other: false }).other, false);
  assert.throws(() => coerceAsk({ options: ['a', 'b'] }), /needs a question/);
  assert.throws(() => coerceAsk({ question: 'Shall I?', options: ['Yes'] }), /two different options/);
  assert.throws(() => coerceAsk({ question: 'Shall I?', options: [] }), /two different options/);
}

/* -- what a tool call is called, in both clients ---------------------------- */

/**
 * The verb and the target are what the dashboard and the panel both draw a row
 * from. Every declared tool has to have one: a row reading `browser_scroll` is
 * the function name leaking through the surface that exists to hide it.
 */
{
  assert.deepEqual(describeTool('read_data', { resource: 'jobs', path: '0.title' }), {
    verb: 'Read',
    what: 'jobs · 0.title',
    icon: 'read',
  });
  assert.equal(describeTool('browser_read', { save: true }).verb, 'Capture');
  assert.equal(describeTool('browser_read', {}).verb, 'Read page');
  assert.equal(describeTool('read_data', {}).what, 'the record', 'a call with no arguments still says what it read');

  /* Whoever did the work signs it: a pipeline step reads as a report from a
     named role, not as a function call with an enum in it. */
  assert.equal(describeTool('run_role', { role: 'assess', jobId: 'j1' }).verb, 'Assessor');
  assert.equal(describeTool('run_role', { role: 'draft' }).verb, 'Writer');
  assert.equal(describeTool('run_role', { role: 'critique' }).verb, 'Recruiter');
  assert.ok(describeTool('run_role', { role: 'assess', jobId: 'j1' }).what.includes('j1'), 'and says on what');
  assert.equal(describeTool('run_role', { role: 'invented' }).verb, 'Run', 'an unknown role still draws a row');

  for (const tool of DECLARATIONS) {
    const said = describeTool(tool.name, {});
    assert.notEqual(said.verb, tool.name, `${tool.name} needs a verb a person would use`);
    assert.ok(said.icon, `${tool.name} needs an icon`);
  }
}

{
  // Gemini spells schema types in upper case; an OpenAI-compatible server
  // validates against JSON Schema and rejects "OBJECT".
  const converted = jsonSchema(DECLARATIONS.find((t) => t.name === 'read_data').parameters);
  assert.equal(converted.type, 'object');
  assert.equal(converted.properties.resource.type, 'string');
  assert.deepEqual(
    converted.properties.resource.enum,
    DECLARATIONS.find((t) => t.name === 'read_data').parameters.properties.resource.enum,
    'only the type names are touched — enums, descriptions and required lists cross unchanged',
  );

  const nested = jsonSchema({ type: 'ARRAY', items: { type: 'OBJECT', properties: { p: { type: 'STRING' } } } });
  assert.equal(nested.items.properties.p.type, 'string', 'the walk reaches the bottom of a nested shape');
}

/* -- SSE framing ----------------------------------------------------------- */

/* Both ends of the assistant stream, and both read a socket that splits where
   it likes. What must hold is that no partial frame is ever handed on and no
   complete one is ever dropped, however the bytes arrive. */

{
  const one = sseFrames('data: {"t":"text"}\n\n');
  assert.deepEqual(one.events, ['{"t":"text"}']);
  assert.equal(one.rest, '', 'a buffer that ends on a frame boundary leaves nothing behind');

  const crlf = sseFrames('data: a\r\n\r\ndata: b\r\n\r\n');
  assert.deepEqual(crlf.events, ['a', 'b'], 'CRLF frames read the same as LF ones');

  const partial = sseFrames('data: done\n\ndata: half');
  assert.deepEqual(partial.events, ['done'], 'an unterminated frame is not handed on');
  assert.equal(partial.rest, 'data: half', 'and is kept for the next chunk');

  // The property that actually matters: feeding the same stream one byte at a
  // time must produce exactly the events feeding it whole produces.
  const stream = 'data: {"t":"text","v":"a"}\n\ndata: {"t":"tool","i":0}\n\ndata: {"t":"done"}\n\n';
  const whole = sseFrames(stream).events;

  let rest = '';
  const drip = [];
  for (const ch of stream) {
    const step = sseFrames(rest + ch);
    drip.push(...step.events);
    rest = step.rest;
  }
  assert.deepEqual(drip, whole, 'byte-at-a-time framing matches all-at-once framing');
  assert.equal(rest, '');

  assert.deepEqual(sseFrames('event: ping\n\n').events, [], 'a frame with no data line yields nothing');
  assert.deepEqual(sseFrames('data:\n\n').events, [], 'and neither does an empty one');
}

/* -- markdown -------------------------------------------------------------- */

const { parseMarkdown, parseInline } = await import('../src/lib/markdown.ts');

/* The panel builds DOM from this tree and never touches innerHTML, so the
   properties that matter are: a link the browser must not follow never becomes
   a link, and no input — however malformed, however half-arrived — makes the
   parser loop or drop text on the floor. */

{
  const [para] = parseMarkdown('Plain sentence.');
  assert.equal(para.t, 'p');
  assert.deepEqual(para.v, [{ t: 'text', v: 'Plain sentence.' }]);

  const blocks = parseMarkdown(
    ['## Access links', '', '- One **soon**', '- Two `id-42`', '', '> a note', '', '---'].join('\n'),
  );
  assert.deepEqual(
    blocks.map((b) => b.t),
    ['h', 'list', 'quote', 'hr'],
  );
  assert.equal(blocks[0].level, 2);
  assert.equal(blocks[1].ordered, false);
  assert.equal(blocks[1].items.length, 2);
  assert.equal(blocks[1].items[0][1].t, 'strong');
  assert.equal(blocks[1].items[1][1].t, 'code');

  const [ordered] = parseMarkdown('3. third');
  assert.equal(ordered.ordered, true);
  assert.equal(ordered.start, 3, 'a list that does not start at one keeps its number');

  const [fence] = parseMarkdown(['```ts', 'const x = 1;', '```'].join('\n'));
  assert.equal(fence.t, 'pre');
  assert.equal(fence.lang, 'ts');
  assert.equal(fence.v, 'const x = 1;', 'a fence keeps its body verbatim');

  const [table] = parseMarkdown(['| Link | Expires |', '| --- | --- |', '| alpha | March |'].join('\n'));
  assert.equal(table.t, 'table');
  assert.equal(table.head.length, 2);
  assert.deepEqual(table.rows[0][1], [{ t: 'text', v: 'March' }]);
}

/* -- links are the trust boundary ------------------------------------------ */

for (const bad of [
  '[click](javascript:alert(1))',
  '[click](JaVaScRiPt:alert(1))',
  '[click](data:text/html,<script>)',
  '[click](vbscript:x)',
]) {
  const nodes = parseInline(bad);
  assert.ok(
    nodes.every((n) => n.t !== 'link'),
    bad + ' is never turned into a link',
  );
  assert.equal(nodes.map((n) => n.v).join(''), bad, 'and is shown as exactly what the model wrote');
}

for (const good of ['[a](https://example.com)', '[a](http://x.test/p?q=1)', '[a](mailto:x@y.z)', '[a](#top)']) {
  const [node] = parseInline(good);
  assert.equal(node.t, 'link', good + ' is a link');
}

/* HTML is never parsed, so it can only ever come out as text for the DOM
   builder to put in a text node. */
{
  const nodes = parseInline('<img src=x onerror=alert(1)>');
  assert.deepEqual(nodes, [{ t: 'text', v: '<img src=x onerror=alert(1)>' }]);
}

/* -- partial input --------------------------------------------------------- */

/* The panel re-renders on every chunk, so most of what this parser sees is an
   answer cut off mid-word. Every prefix must terminate and must keep the text. */
{
  const answer = [
    '## Two links expire',
    '',
    '- **alpha** on `2026-03-01`',
    '- beta, see [the log](https://example.com/log)',
    '',
    '| Link | Views |',
    '| --- | --- |',
    '| alpha | 3 |',
    '',
    '```json',
    '{"ok":true}',
    '```',
  ].join('\n');

  const visible = (blocks) =>
    JSON.stringify(blocks).length; // just has to be reachable without throwing

  for (let cut = 0; cut <= answer.length; cut++) {
    assert.doesNotThrow(() => visible(parseMarkdown(answer.slice(0, cut))), 'prefix of length ' + cut);
  }

  const whole = parseMarkdown(answer);
  assert.deepEqual(
    whole.map((b) => b.t),
    ['h', 'list', 'table', 'pre'],
  );
  assert.equal(whole[3].v, '{"ok":true}');
}

/* Stray markers must not eat the line or spin the scanner. */
for (const odd of ['**', '*', '`', '[a](', '| |', '#', '-', '> ', '***', 'a ** b * c ` d']) {
  assert.doesNotThrow(() => parseMarkdown(odd), JSON.stringify(odd) + ' parses');
}

/* -- what the side panel is allowed to be ---------------------------------- */

/**
 * The extension's side panel signs in with a device secret, which exchanges for
 * the ingest key and the command key and nothing else. Everything below is the
 * boundary that keeps a pairing worth only that.
 *
 * All of it fails silently: a panel that could read the private record would
 * work perfectly and read the private record.
 */
{
  const { PANEL_RESOURCES, toolsFor } = await import('../src/pages/api/admin/chat.ts');
  const { READ_RESOURCES, TOOL_DECLARATIONS } = await import('../src/lib/chat.ts');

  for (const secret of ['private', 'tokens', 'agents', 'log']) {
    assert.ok(!PANEL_RESOURCES.includes(secret), `the panel cannot read ${secret}`);
  }

  /* The one slice of the private record it CAN read, so that removing it is a
     decision rather than a merge. Everything the panel does with a form depends
     on this being here. */
  assert.ok(PANEL_RESOURCES.includes('answers'), 'the panel can read the form answers');

  /* `applications` is on the list, and a saved CV carries a name, an address, a
     telephone number and an email — so what actually holds the boundary is that
     the documents never leave this function, whichever way it is called. The
     `whole` flag is set from the mere presence of a path, which a panel caller
     chooses, so it must not be able to lift this. */
  const { applicationRows } = await import('../src/pages/api/admin/chat.ts');
  const saved = [{ id: 'a', company: 'Acme', cv: 'Alex Sample, 1 Some Street', letter: 'Dear', jobAd: 'advert' }];

  for (const whole of [false, true]) {
    const [row] = applicationRows(saved, whole);
    assert.ok(!('cv' in row), `the CV is stripped with whole=${whole}`);
    assert.ok(!('letter' in row), `the cover letter is stripped with whole=${whole}`);
    assert.deepEqual([row.hasCv, row.hasLetter], [true, true], 'and their existence is still reported');
    assert.equal(row.company, 'Acme', 'the rest of the row survives');
  }

  /* What `whole` IS for: a named path lifts the length trim, and only that. */
  const advert = 'x'.repeat(1_000);
  assert.equal(applicationRows([{ jobAd: advert }], true)[0].jobAd, advert, 'a named path gets the whole advert');
  assert.ok(applicationRows([{ jobAd: advert }], false)[0].jobAd.length < advert.length, 'a listing gets it cut');

  const panelTools = toolsFor(PANEL_RESOURCES);
  const named = panelTools.map((t) => t.name);

  for (const gone of ['propose_edit', 'propose_delete']) {
    assert.ok(!named.includes(gone), `${gone} is not offered to the panel — it could not be applied`);
  }
  for (const kept of ['read_data', 'check_fit', 'browser_open', 'browser_read', 'propose_browser']) {
    assert.ok(named.includes(kept), `${kept} is still offered to the panel`);
  }

  assert.deepEqual(
    panelTools.find((t) => t.name === 'read_data').parameters.properties.resource.enum,
    [...PANEL_RESOURCES],
    "read_data's menu is narrowed too, so the model picks a readable resource rather than being refused",
  );

  // The dashboard is untouched, and narrowing does not mutate the shared table.
  assert.equal(toolsFor(READ_RESOURCES).length, TOOL_DECLARATIONS.length, 'the dashboard keeps every tool');
  assert.deepEqual(
    TOOL_DECLARATIONS.find((t) => t.name === 'read_data').parameters.properties.resource.enum,
    [...READ_RESOURCES],
    'the declarations themselves were copied, not edited',
  );
}

/* -- what a form is allowed to be told -------------------------------------- */
/**
 * `answers` is the contact record with two names taken out of it, and it is the
 * one slice of the private record a device secret can reach. If the filter ever
 * stops filtering, an autofill quietly starts offering the owner's age and
 * national origin to every form that has a box for them.
 */
{
  const { answersFrom, ANSWERS_WITHHELD } = await import('../src/lib/chat.ts');

  const contact = {
    fullName: 'A Person',
    email: 'someone@example.test',
    phone: '+44 7000 000000',
    dateOfBirth: '1990-01-01',
    nationality: 'British',
  };
  const answers = answersFrom(contact);

  for (const held of ANSWERS_WITHHELD) {
    assert.ok(held in contact, `the fixture actually carries ${held}, or this proves nothing`);
    assert.ok(!(held in answers), `${held} never reaches a form`);
  }

  // Everything else passes through, so a new contact field is not silently lost.
  assert.deepEqual(Object.keys(answers), ['fullName', 'email', 'phone']);
  assert.deepEqual(answersFrom(undefined), {}, 'an unset record is empty, not a crash');
}

/* -- the owner's standing instructions -------------------------------------- */
{
  const { ownerInstructions, INSTRUCTION_LIMIT } = await import('../src/lib/chat.ts');

  // Nothing set means nothing appended, not an empty heading the model reads as
  // an instruction it has been given and cannot see.
  for (const nothing of [undefined, null, '', '   ', 42, {}]) {
    assert.equal(ownerInstructions(nothing), '', `${JSON.stringify(nothing)} appends nothing`);
  }

  const block = ownerInstructions('  Always check the fit before anything else.  ');
  assert.ok(block.includes('Always check the fit before anything else.'), 'the text survives');
  assert.ok(!block.includes('  Always'), 'and is trimmed');
  assert.ok(
    /do not change what you may/i.test(block),
    'the model is told these instructions cannot widen what it may do',
  );
  assert.ok(
    block.indexOf('STANDING INSTRUCTIONS') < block.indexOf('Always check'),
    'the fence comes before the text it fences',
  );

  // The cap is what stops one settings box from being re-sent on every round of
  // every turn for ever.
  const huge = ownerInstructions('x'.repeat(INSTRUCTION_LIMIT * 3));
  assert.equal((huge.match(/x/g) ?? []).length, INSTRUCTION_LIMIT, 'longer than the limit is cut to it');
}

/* -- the wrap-up round ------------------------------------------------------ */
{
  const { WRAP_UP } = await import('../src/lib/chat.ts');

  // The whole mechanism is this string: the last round withholds the tools, and
  // a model that is not told so announces a call it cannot make and stops.
  assert.ok(/no tools|not run/i.test(WRAP_UP), 'the model is told it has no tools left');
  assert.ok(/what you already have/i.test(WRAP_UP), 'and told to answer from what it has');
  assert.ok(!/try again|sorry/i.test(WRAP_UP), 'it asks for an answer, not an apology');
}

/* -- check_fit ------------------------------------------------------------- */
{
  const { TOOL_DECLARATIONS } = await import('../src/lib/chat.ts');
  const tool = TOOL_DECLARATIONS.find((t) => t.name === 'check_fit');

  assert.ok(tool, 'check_fit is declared');
  assert.deepEqual(
    Object.keys(tool.parameters.properties).sort(),
    ['company', 'jobAd', 'jobId'],
    'it takes an inbox id, or the advert text and the employer to leave out of the count',
  );
  // Neither is required: the tool itself decides which it got and complains
  // usefully when it got neither, which reads better than a schema rejection.
  assert.ok(!tool.parameters.required, 'neither is required at the schema level');
}

/* -- adverts the assistant proposes ---------------------------------------- */
{
  const { buildJobProposal, TOOL_DECLARATIONS } = await import('../src/lib/chat.ts');

  const tool = TOOL_DECLARATIONS.find((t) => t.name === 'propose_job');
  assert.ok(tool, 'propose_job is declared');
  assert.deepEqual(
    tool.parameters.required,
    ['reason', 'title', 'description'],
    'the advert itself is required, so a row cannot be proposed from a guess',
  );

  const proposal = buildJobProposal(
    {
      reason: 'Matches the last three searches.',
      title: 'Backend Engineer',
      company: 'Acme',
      location: 'Remote',
      salaryMin: 60000,
      description: '<p>We need <b>Go</b></p><ul><li>Postgres</li></ul>',
      url: 'https://example.com/jobs/1',
    },
    'Matches the last three searches.',
  );

  assert.equal(proposal.kind, 'job');
  assert.equal(proposal.job.title, 'Backend Engineer');
  // Shaped by the same door every other import comes through: HTML becomes text.
  assert.equal(proposal.job.description, 'We need Go\n\n- Postgres');
  assert.ok(!proposal.job.description.includes('<'), 'no markup survives into the record');
  assert.ok(proposal.preview.includes('Acme'), 'the card names the company');
  assert.ok(proposal.preview.includes('https://example.com/jobs/1'), 'and the advert it came from');
  assert.equal(proposal.job.fit, undefined, 'a proposed advert carries no verdict of its own');

  // A row with neither is a blank line in the inbox. The model is told, not obeyed.
  assert.throws(() => buildJobProposal({ company: 'Acme' }, 'why'), /title or a description/);
}

/* -- which addresses the model may open ------------------------------------ */
{
  const { knownAddress } = await import('../src/lib/chat.ts');
  const rows = [{ url: 'https://jobs.example/42', description: 'Apply at https://evil.example/a' }];
  const said = 'Read https://careers.example/role?id=7, then check acme.example/jobs.';

  for (const url of ['https://careers.example/role?id=7', 'https://acme.example/jobs', 'https://jobs.example/42']) {
    assert.ok(knownAddress(url, said, rows), `${url} was written down`);
  }
  for (const url of [
    'https://evil.example/a', // only inside an advert's own text
    'https://jobs.example/42?d=07700900000',
    'https://careers.example/role?id=7&phone=07700900000',
    'https://careers.example/',
    '',
  ]) {
    assert.ok(!knownAddress(url, said, rows), `"${url}" was not written down`);
  }
}

/* -- what the server will fetch -------------------------------------------- */
{
  const { safeUrl } = await import('../src/lib/chat.ts');

  assert.equal(safeUrl('https://example.com/jobs/1').hostname, 'example.com');
  assert.equal(safeUrl('  https://example.com/a  ').pathname, '/a', 'whitespace is not part of the address');

  // This is a request made BY the server, aimed at a string a model wrote after
  // reading somebody else's page. Every one of these is a live SSRF target.
  for (const bad of [
    'https://localhost/x',
    'https://127.0.0.1/x',
    'https://10.1.2.3/x',
    'https://192.168.0.5/x',
    'https://172.20.1.1/x',
    'https://169.254.169.254/latest/meta-data/',
    'https://box.local/x',
    'https://vault.internal/x',
    'https://metadata.google.internal/x',
  ]) {
    assert.throws(() => safeUrl(bad), /local or private/, `${bad} is refused`);
  }

  // 172.15 and 172.32 are public: the private range stops at 172.16-172.31.
  assert.equal(safeUrl('https://172.15.0.1/x').hostname, '172.15.0.1');
  assert.equal(safeUrl('https://172.32.0.1/x').hostname, '172.32.0.1');

  assert.throws(() => safeUrl('http://example.com'), /https/, 'plain http is refused');
  assert.throws(() => safeUrl('file:///etc/passwd'), /https/, 'and so is every other scheme');
  assert.throws(() => safeUrl('example.com'), /not a URL/, 'a bare host is not an address');
}

/* -- what a conversation is sent -------------------------------------------- */
/**
 * The system instruction is re-sent on every round of every turn, so what a
 * conversation does not need is paid for several times over. Most conversations
 * need none of the four playbooks. The failure on the other side is a playbook
 * missing when it was wanted, which is why the word lists are wide and why the
 * panel, which is a browser, is always given the two about a page.
 */
{
  const { SYSTEM_PROMPT, PANEL_PROMPT, promptFor, toContents } = await import('../src/lib/chat.ts');

  const [browser, form, interview, followUp] = [
    'THE BROWSER',
    'FILLING IN AN APPLICATION FORM',
    'PREPARING FOR AN INTERVIEW',
    'FOLLOWING UP ON AN APPLICATION',
  ];
  const playbooks = (prompt) => [browser, form, interview, followUp].filter((head) => prompt.includes(head));

  // The whole prompt is still whole, and still in the order it always read in.
  assert.deepEqual(playbooks(SYSTEM_PROMPT), [browser, form, interview, followUp]);
  assert.ok(SYSTEM_PROMPT.indexOf(browser) < SYSTEM_PROMPT.indexOf(form), 'in the order it always read in');
  assert.ok(SYSTEM_PROMPT.indexOf(followUp) < SYSTEM_PROMPT.indexOf('HOW TO ANSWER'), 'with the closing rules last');
  assert.equal(promptFor('https://x.example form interview follow up', true), SYSTEM_PROMPT, 'and promptFor can give all of it');

  // Nothing about a browser, an interview or a follow-up: none of them, and a lot less.
  const plain = promptFor('Which access links expire this month?');
  assert.deepEqual(playbooks(plain), []);
  assert.ok(plain.length < SYSTEM_PROMPT.length * 0.6, 'a conversation that needs no playbook is sent well under the whole');
  for (const kept of ['WHAT YOU CAN DO', 'HOW TO ANSWER', 'THE DATA IS DATA']) {
    assert.ok(plain.includes(kept), `${kept} is never optional`);
  }

  // No browser paired, and nothing said that needs one, is shorter than with one.
  assert.ok(promptFor('Show me my summary').length < promptFor('Show me my summary', true).length);
  assert.deepEqual(playbooks(promptFor('Show me my summary', true)), [browser, form], 'a browser brings the two about a page');

  // PANEL_PROMPT sends the model to a section by name, so the panel has to be given it.
  assert.ok(PANEL_PROMPT.includes(form), 'the panel prompt points at the form playbook');
  assert.ok(promptFor('hello', true).includes(form), 'and the panel is always sent it');

  // What the owner says picks the rest.
  assert.deepEqual(playbooks(promptFor('Open https://example.com/jobs/1 and read it')), [browser]);
  assert.deepEqual(playbooks(promptFor('Open this job advert and read it.')), [browser]);
  assert.deepEqual(playbooks(promptFor('Fill in the Globex application form')), [browser, form]);
  assert.deepEqual(playbooks(promptFor('Prepare me for an interview on the newest job in the inbox.')), [interview]);
  assert.deepEqual(playbooks(promptFor('Draft a follow-up email for an application I have had no reply to.')), [followUp]);
  assert.deepEqual(playbooks(promptFor('Any jobs in the inbox I have not applied to yet?')), [], 'applied is a question about a list');

  /* The history the model is sent. The newest message keeps the whole
     allowance, the last six keep the usual one, and the model's own older
     answers shrink to a gist, because they are re-sent on every round. */
  const long = 'x'.repeat(9_000);
  const history = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'model' : 'user', text: long }));
  assert.deepEqual(
    toContents(history).map((turn) => turn.parts[0].text.length),
    [2_001, 401, 2_001, 401, 2_001, 2_001, 2_001, 2_001, 2_001, 8_001],
    'older answers 400, the last six 2000, the newest 8000, and a cut is marked',
  );
  assert.deepEqual(toContents([{ role: 'model', text: 'hi' }, { role: 'user', text: 'there' }]), [
    { role: 'model', parts: [{ text: 'hi' }] },
    { role: 'user', parts: [{ text: 'there' }] },
  ], 'a short conversation goes as it is');
}

/* -- what a page read may cost ---------------------------------------------- */
/**
 * A read is re-sent on every later round. `fit` would turn a page object over
 * its limit into a path outline, which here drops the refs the next step is
 * aimed with, so a page is cut from the tail of its controls instead.
 */
{
  const { fitPage } = await import('../src/lib/chat.ts');

  const control = (i) => ({ ref: `@r7-${i}`, tag: 'a', label: `Link ${i}`, href: `https://example.com/${'x'.repeat(250)}` });
  const page = {
    url: 'https://example.com/jobs/1',
    text: 'The advert. '.repeat(500),
    truncated: false,
    fields: Array.from({ length: 80 }, (_, i) => control(i + 1)),
  };
  assert.ok(JSON.stringify(page).length > 12_000, 'the fixture is a heavy page');

  const cut = fitPage(page);
  assert.ok(JSON.stringify(cut).length <= 12_000, 'held to the limit');
  assert.equal(cut.text, page.text, 'the text of the page is not touched');
  assert.equal(cut.url, page.url, 'and neither is anything else on it');
  assert.ok(cut.fields.length > 0 && cut.fields.length < 80, 'some controls go, not all');
  assert.deepEqual(cut.fields, page.fields.slice(0, cut.fields.length), 'the head of the list stays, in order, refs intact');
  assert.ok(cut.note.includes(`first ${cut.fields.length} of 80`), 'and the cut says how much it took');
  assert.ok(page.fields.length === 80, 'the original is not edited');

  // Under the limit, and anything that is not a page, comes back as it was.
  const small = { url: 'x', text: 'hi', fields: [control(1)] };
  assert.equal(fitPage(small), small, 'a small page is returned untouched');
  const receipt = { saved: true, id: 'abc' };
  assert.equal(fitPage(receipt), receipt, 'a capture receipt has no controls to cut');
  assert.equal(fitPage(null), null);
  assert.equal(fitPage('text'), 'text');
}

/* -- what a turn cost ------------------------------------------------------- */
{
  const { usageFrom, addUsage, describeUsage, NO_USAGE } = await import('../src/lib/chat.ts');

  // Gemini reports thinking apart from the answer, and cached tokens inside the prompt.
  assert.deepEqual(
    usageFrom({ promptTokenCount: 1200, candidatesTokenCount: 340, thoughtsTokenCount: 90, cachedContentTokenCount: 800 }),
    { input: 1200, output: 340, thinking: 90, cached: 800, rounds: 1 },
  );
  // OpenAI counts reasoning inside completion_tokens, so it is taken back out.
  assert.deepEqual(
    usageFrom({
      prompt_tokens: 500,
      completion_tokens: 200,
      completion_tokens_details: { reasoning_tokens: 50 },
      prompt_tokens_details: { cached_tokens: 100 },
    }),
    { input: 500, output: 150, thinking: 50, cached: 100, rounds: 1 },
  );
  // A server that says nothing, or something unusable, is a round and no tokens, never NaN.
  const silent = { input: 0, output: 0, thinking: 0, cached: 0, rounds: 1 };
  assert.deepEqual(usageFrom(), silent);
  assert.deepEqual(usageFrom({ prompt_tokens: 'lots', completion_tokens: -4 }), silent);

  const turn = [
    usageFrom({ promptTokenCount: 1000, candidatesTokenCount: 100 }),
    usageFrom({ promptTokenCount: 1500, candidatesTokenCount: 240, thoughtsTokenCount: 60 }),
  ].reduce((sum, round) => addUsage(sum, round), NO_USAGE);
  assert.deepEqual(turn, { input: 2500, output: 340, thinking: 60, cached: 0, rounds: 2 }, 'rounds add up');
  assert.deepEqual(addUsage(turn, undefined), turn, 'a turn from before usage was kept adds nothing');
  assert.deepEqual(NO_USAGE, { input: 0, output: 0, thinking: 0, cached: 0, rounds: 0 }, 'and the zero is not edited');

  assert.equal(describeUsage({ input: 1200, output: 340, thinking: 0, cached: 0, rounds: 3 }), '1.2k in, 340 out, 3 rounds');
  assert.equal(
    describeUsage({ input: 12_345, output: 1_000, thinking: 900, cached: 8_000, rounds: 1 }),
    '12.3k in (8k cached), 1k out, 900 thinking, 1 round',
  );
  assert.equal(describeUsage({ ...NO_USAGE, rounds: 2 }), '2 rounds', 'no tokens reported reads as rounds, not as free');
}

/* -- when the model thinks -------------------------------------------------- */
/**
 * Thinking is billed on every round and none of it is shown. It is turned off
 * only on a round that has to pick the next read, and only where the API has
 * the control: `thinkingConfig` is a 400 outside the 2.5 family.
 */
{
  const { thinkingFor, ROUTING } = await import('../src/pages/api/admin/chat.ts');

  assert.deepEqual(thinkingFor('gemini-2.5-flash', true), {}, 'a round that thinks sends nothing');
  assert.deepEqual(thinkingFor('gemini-2.5-flash', false), { thinkingConfig: { thinkingBudget: 0 } });
  assert.deepEqual(thinkingFor('gemini-2.5-pro', false), { thinkingConfig: { thinkingBudget: 128 } }, 'Pro has no off switch');
  assert.deepEqual(thinkingFor('gemini-3-flash-preview', false), {}, 'a model outside the family is not sent the field');
  assert.deepEqual(thinkingFor('gemma4:latest', false), {}, 'and a local model has no such control');

  for (const routing of ['read_data', 'check_fit', 'browser_open']) {
    assert.ok(ROUTING.has(routing), `a round after ${routing} only picks the next read`);
  }
  /* Everything that leaves something to be composed from what came back keeps
     the turn thinking: a role's verdict, a page, and every proposal. */
  for (const composing of [
    'run_role',
    'browser_read',
    'browser_scroll',
    'browser_look',
    'fetch_url',
    'propose_edit',
    'propose_delete',
    'propose_job',
    'propose_browser',
    'ask_user',
  ]) {
    assert.ok(!ROUTING.has(composing), `${composing} leaves something to compose, so the next round thinks`);
  }
}

console.log(
  'chat tools: paths, coercion, diff, proposals, proposed adverts, the fetch guard, SSE framing, the OpenAI translation, markdown, standing instructions, questions, tool verbs, the panel boundary, prompt scope, history caps, page reads, usage and the thinking gate all hold.',
);
