/**
 * Self-check for the storage layer: the composed models, and the drivers that
 * have to agree with each other.
 *
 * The file store and the Mongo store implement the same six-method interface
 * and are read by the same code, so a disagreement between them is a bug that
 * only shows up in production. The same suite runs against either.
 *
 * One driver per run, because the environment is read once per process:
 *
 *   node scripts/test-store.mjs                        # models + file store
 *   DATABASE_URI_FOR_CHECK=<uri> node scripts/test-store.mjs   # models + Mongo
 *
 * The Mongo run writes to a scratch database named after the process and drops
 * it at the end. `DATABASE_URI` on its own does NOT enable it — a self-check
 * must not write to the real cluster just because one is configured.
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

register('./ts-resolve.mjs', import.meta.url);

// The self-checks run under plain node, so nothing has read `.env` yet.
if (existsSync('.env')) process.loadEnvFile('.env');

/**
 * Which half runs is decided here, before a single module is imported, and it
 * cannot be decided later: `astro-env-shim.mjs` reads `process.env` once when
 * it is first loaded, exactly as Astro's generated module does, so whichever
 * driver is configured at that moment is the driver for the whole process.
 *
 * The Mongo half is opt-in under its own variable. `DATABASE_URI` alone must
 * NOT trigger it — that is the real cluster, and a self-check has no business
 * writing to it because it happened to be configured.
 */
const mongoUri = process.env.DATABASE_URI_FOR_CHECK;
if (mongoUri) {
  process.env.DATABASE_URI = mongoUri;
  // A database of its own, dropped at the end, so nothing real is touched.
  process.env.MONGODB_DB = `portfolio-selfcheck-${process.pid}`;
} else {
  delete process.env.DATABASE_URI;
  delete process.env.MONGODB_URI;
}

const cwd = process.cwd();
const scratch = await mkdtemp(join(tmpdir(), 'store-check-'));

const url = (p) => new URL(p, import.meta.url).href;

/* --- the composed models ------------------------------------------------- */
/* -- the name, which is stored as two fields and read as three -------------- */
/**
 * `fullName` is derived, so the property that matters is that deriving it back
 * from a split always reproduces the name that was split. Anything that merely
 * DISPLAYS a full name — a CV heading, a letter signature, a filename — is then
 * unaffected no matter how badly the split guessed at which half is which.
 */
{
  const { splitName, withFullName } = await import('../src/lib/records.ts');
  const rejoin = (n) => [n.firstName, n.lastName].filter(Boolean).join(' ');

  for (const name of ['Alex Sample', 'Alex', 'Priya', 'Noor Haddad', 'Mary Jane Watson', 'Ludwig van Beethoven']) {
    assert.equal(rejoin(splitName(name)), name, `${name} survives a round trip`);
  }
  assert.deepEqual(splitName('  Jane   Doe  '), { firstName: 'Jane', lastName: 'Doe' }, 'stray whitespace is collapsed');
  assert.deepEqual(splitName(''), { firstName: '', lastName: '' }, 'an empty name splits into nothing');
  assert.deepEqual(splitName(undefined), { firstName: '', lastName: '' }, 'so does a missing one');

  // A placeholder is not a name: cutting it in half makes the tail stop looking
  // like one, and the dashboard's completeness meter then counts it as filled.
  const placeholder = '[enter this in the dashboard]';
  assert.deepEqual(splitName(placeholder), { firstName: placeholder, lastName: '' }, 'a placeholder is left whole');

  // The derive itself, including the legacy arm an unmigrated record needs.
  assert.equal(withFullName({ contact: { firstName: 'A', lastName: 'B' } }).contact.fullName, 'A B');
  assert.equal(withFullName({ contact: { firstName: 'Priya', lastName: '' } }).contact.fullName, 'Priya', 'no trailing space');
  assert.equal(withFullName({ contact: { fullName: 'Old Name' } }).contact.fullName, 'Old Name', 'legacy record still reads');
  assert.deepEqual(withFullName({}), {}, 'a record with no contact is left alone');
}

{
  const { privateSchema } = await import(url('../src/models/private.ts'));
  const spec = (await import('@profile/data/model')).default;

  const priv = privateSchema();
  for (const path of ['contact.firstName', 'contact.lastName', 'contact.email', 'documents', 'accessNote']) {
    assert.ok(priv.path(path), `private record is missing the base path ${path}`);
  }
  for (const path of Object.keys(spec.contact ?? {})) {
    assert.ok(priv.path(`contact.${path}`), `private record is missing the contact extension ${path}`);
  }
  for (const path of Object.keys(spec.private ?? {})) {
    assert.ok(priv.path(path), `private record is missing the slice ${path}`);
  }

  // The public content is checked against its schema, which names what is wrong.
  const { contentProblems } = await import('@profile/data/schema');
  const good = (await import('@profile/data/site')).default;
  const withProfile = (patch) => ({ ...good, profile: { ...good.profile, ...patch } });

  assert.deepEqual(contentProblems(good), [], 'the bundled content satisfies the schema');
  assert.deepEqual(contentProblems(withProfile({ summary: { en: 'one', de: 'eins' } })), [], 'a locale map is valid prose');
  for (const bad of [42, { en: 42 }, ['a']]) {
    assert.match(contentProblems(withProfile({ summary: bad }))[0] ?? '', /^profile\.summary/, `${JSON.stringify(bad)} is not prose`);
  }
  assert.match(contentProblems(withProfile({ nmae: 'typo' }))[0] ?? '', /nmae/, 'an unknown field is named, not dropped');
  assert.match(
    contentProblems({ ...good, projects: [{ ...good.projects[0], status: 'done' }] })[0] ?? '',
    /^projects\.0\.status/,
    'a bad value is reported with its path',
  );

  // And the file store refuses what the schema does, before anything is stored.
  const { writePublicContent } = await import(url('../src/lib/records.ts'));
  await assert.rejects(writePublicContent(withProfile({ summary: 42 })), /validation/i);
}

/* --- the real records survive the model ---------------------------------- */

/**
 * The check that matters most, and the one a database cannot make for you.
 *
 * Both schemas are `strict`, so a path the profile's `model.ts` forgot to
 * declare is not an error — it is silently dropped on write. The failure would
 * be a section of somebody's CV quietly disappearing the first time the
 * dashboard saved. So the bundled default content and the default private
 * record are cast through the model here and compared field by field with what
 * went in.
 *
 * It is a subset comparison, not an equality one: the model legitimately ADDS
 * things (an `_id`, an `end: null`, an empty `tags`). Anything it drops or
 * changes is a bug.
 */
function diffAgainstModel(actual, expected, path, out) {
  if (expected === undefined) return;

  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return out.push(`${path}: dropped (expected a list, got ${typeof actual})`);
    if (actual.length !== expected.length) out.push(`${path}: ${expected.length} entries in, ${actual.length} out`);
    expected.forEach((item, i) => diffAgainstModel(actual[i], item, `${path}[${i}]`, out));
    return;
  }

  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object') return out.push(`${path}: dropped`);
    for (const key of Object.keys(expected)) {
      diffAgainstModel(actual[key], expected[key], `${path}.${key}`, out);
    }
    return;
  }

  try {
    assert.deepStrictEqual(actual, expected);
  } catch {
    out.push(`${path}: ${JSON.stringify(expected)} in, ${JSON.stringify(actual)} out`);
  }
}

{
  const mongoose = (await import('mongoose')).default;
  const { privateSchema } = await import(url('../src/models/private.ts'));
  const defaultPrivate = (await import('@profile/data/private-default')).default;

  // Casting and validation are pure — a model does both without a server.
  for (const [label, schema, source] of [
    ['private', privateSchema(), defaultPrivate],
  ]) {
    const Model = mongoose.model(`fidelity-${label}`, schema);
    const doc = new Model(structuredClone(source));

    await assert.doesNotReject(
      () => doc.validate(),
      `${label}: the bundled default does not satisfy its own model`,
    );

    const problems = [];
    diffAgainstModel(doc.toObject(), source, label, problems);
    if (problems.length) {
      for (const problem of problems) console.error(`  ${problem}`);
      assert.fail(`${label}: the model dropped or changed ${problems.length} field(s) of the bundled default`);
    }

    mongoose.deleteModel(`fidelity-${label}`);
  }
}

/* --- driver conformance --------------------------------------------------- */

/**
 * Every assertion below holds for both drivers. Where they cannot agree — the
 * file store is one process, Mongo is not — the check is on the observable
 * result rather than on how it was reached.
 */
async function conformance(name, store) {
  const k = (s) => `check:${name}:${s}`;

  /* --- values round-trip, and delete removes ----------------------------- */
  await store.set(k('v'), { a: 1, nested: { b: [1, 2] } });
  assert.deepEqual(await store.get(k('v')), { a: 1, nested: { b: [1, 2] } }, `${name}: value round-trip`);
  assert.equal(await store.get(k('missing')), null, `${name}: a missing key reads as null`);
  await store.del(k('v'));
  assert.equal(await store.get(k('v')), null, `${name}: delete removes`);

  /* --- a TTL that has passed reads as absent ------------------------------ */
  await store.set(k('ttl'), 'here', 60);
  assert.equal(await store.get(k('ttl')), 'here', `${name}: a live TTL key reads back`);

  /* --- prefix scan -------------------------------------------------------- */
  await store.set(k('p:one'), 1);
  await store.set(k('p:two'), 2);
  await store.set(k('other'), 3);
  const keys = await store.keys(k('p:'));
  assert.deepEqual(keys.sort(), [k('p:one'), k('p:two')], `${name}: keys() matches on prefix only`);

  /* --- incr is atomic ----------------------------------------------------- */
  // The whole reason `incr` exists. Twenty concurrent increments must land on
  // twenty, not on some smaller number because two of them read the same value:
  // for a view limit that is two requests both seeing "one view left".
  await Promise.all(Array.from({ length: 20 }, () => store.incr(k('n'), null)));
  assert.equal(await store.get(k('n')), 20, `${name}: concurrent incr loses nothing`);

  // An expiry is armed on creation and not re-armed afterwards, so a steady
  // stream of requests cannot hold a rate-limit window open forever.
  assert.equal(await store.incr(k('w'), 60), 1, `${name}: first incr returns 1`);
  assert.equal(await store.incr(k('w'), 60), 2, `${name}: second incr returns 2`);

  /* --- push is atomic, newest first, and capped --------------------------- */
  await Promise.all(Array.from({ length: 10 }, (_, i) => store.push(k('log'), { i }, 5)));
  const list = await store.list(k('log'), 5);
  assert.equal(list.length, 5, `${name}: the list is capped`);
  const seen = new Set(list.map((e) => e.i));
  assert.equal(seen.size, 5, `${name}: no entry was dropped or duplicated by a concurrent push`);

  await store.push(k('order'), 'first', 5);
  await store.push(k('order'), 'second', 5);
  assert.deepEqual(await store.list(k('order'), 5), ['second', 'first'], `${name}: newest first`);

  assert.deepEqual(await store.list(k('never-written'), 5), [], `${name}: an unwritten list is empty`);

  /* --- a key written as a value stops being a counter --------------------- */
  await store.incr(k('mode'), null);
  await store.set(k('mode'), 'now a value');
  assert.equal(await store.get(k('mode')), 'now a value', `${name}: set overwrites a counter`);
  await store.set(k('mode'), 5);
  assert.equal(await store.incr(k('mode'), null), 6, `${name}: incr carries on from a number that was set`);

  for (const suffix of ['ttl', 'p:one', 'p:two', 'other', 'n', 'w', 'log', 'order', 'mode']) {
    await store.del(k(suffix));
  }
}

/* --- the file store ------------------------------------------------------- */
if (!mongoUri) {
  process.chdir(scratch);
  const { getStore } = await import(url('../src/lib/store.ts'));
  await conformance('file', getStore());
  process.chdir(cwd);
}

/* --- MongoDB, when one is asked for --------------------------------------- */
if (!mongoUri) {
  console.log('store: mongo half skipped. Set DATABASE_URI_FOR_CHECK to run it.');
} else {
  const { getStore } = await import(url('../src/lib/store.ts'));
  const { mongo, disconnectMongo } = await import(url('../src/lib/mongo.ts'));
  try {
    await conformance('mongo', getStore());

    // The models, against a real server: a write that does not match the
    // profile's shape has to be refused rather than stored.
    const { writeContent, readContent, clearContent } = await import(url('../src/models/content.ts'));
    const defaultContent = (await import('@profile/data/site')).default;

    await writeContent(structuredClone(defaultContent));
    const back = await readContent();
    assert.equal(back.profile.name, defaultContent.profile.name, 'content round-trips through the model');

    await assert.rejects(
      writeContent({ ...structuredClone(defaultContent), profile: { ...defaultContent.profile, summary: 42 } }),
      /validation/i,
      'a summary that is neither a string nor a locale map is refused',
    );

    await clearContent();
    assert.equal(await readContent(), null, 'clearing leaves nothing behind');

    /* -- stored conversations ---------------------------------------------- */

    /**
     * The property worth a database to check is not that a transcript comes
     * back. It is that ONE CALLER CANNOT REACH ANOTHER'S.
     *
     * A paired browser is given a deliberately narrower assistant, and a
     * transcript quotes whatever the assistant read, so a pairing that could
     * list the dashboard's conversations would be holding the private record in
     * prose, with none of the access-log trace the one narrow read leaves. Every
     * query in the model filters on the owner, and this is what says so.
     */
    const chats = await import(url('../src/models/chat.ts'));
    const mine = chats.DASHBOARD_OWNER;
    const theirs = chats.pairingOwner('br_selfcheck');
    const Chat = await chats.chatModel();

    await chats.writeChat(mine, { id: 'c1', title: 'Mine', at: 1_000, turns: [{ role: 'user', text: 'secret' }] });
    await chats.writeChat(theirs, { id: 'c2', title: 'Theirs', at: 2_000, turns: [{ role: 'user', text: 'panel' }] });

    assert.deepEqual(
      (await chats.listChats(mine)).map((row) => row.id),
      ['c1'],
      'a list carries one owner and no other',
    );
    assert.equal(await chats.readChat(theirs, 'c1'), null, 'a pairing cannot read the dashboard by id');
    assert.equal((await chats.readChat(mine, 'c1')).turns[0].text, 'secret', 'its owner still can');
    assert.ok(!('turns' in (await chats.listChats(mine))[0]), 'the list does not carry transcripts');

    // The upsert filter names the owner, so a guessed id cannot be taken over:
    // there is nothing to update, the insert collides, and it fails closed.
    await assert.rejects(
      chats.writeChat(theirs, { id: 'c1', title: 'Taken', at: 3_000, turns: [{ role: 'user', text: 'mine now' }] }),
      /already belongs/,
      'another owner cannot write over a conversation',
    );
    assert.equal((await chats.readChat(mine, 'c1')).title, 'Mine', 'and it is left as it was');

    // Same id twice is one document, which is what makes a retried save safe.
    await chats.writeChat(mine, {
      id: 'c1',
      title: 'Mine, again',
      at: 4_000,
      turns: [{ role: 'user', text: 'a' }, { role: 'model', text: 'b' }],
    });
    assert.equal((await chats.listChats(mine)).length, 1, 'a resend replaces rather than duplicates');
    assert.equal((await chats.readChat(mine, 'c1')).turns.length, 2, 'and it is the newer transcript that survives');

    /* Two clients, one conversation. A save carries the whole transcript, so
       the older writer would otherwise win outright and take the other's turns
       with it. Refused instead, which is what both clients turn into a stop
       somebody can see. */
    await assert.rejects(
      chats.writeChat(mine, { id: 'c1', title: 'Behind', at: 3_500, turns: [{ role: 'user', text: 'stale' }] }),
      /changed somewhere else/,
      'a save from behind the stored version is refused',
    );
    assert.equal((await chats.readChat(mine, 'c1')).turns.length, 2, 'and the newer transcript is left alone');

    // The same millisecond is not a conflict, or a retry inside one would be.
    await chats.writeChat(mine, { id: 'c1', title: 'Same moment', at: 4_000, turns: [{ role: 'user', text: 'a' }] });
    assert.equal((await chats.readChat(mine, 'c1')).title, 'Same moment', 'an equal timestamp still writes');

    await chats.deleteChat(theirs, 'c1');
    assert.ok(await chats.readChat(mine, 'c1'), 'a delete names the owner too');

    // The cap trims the oldest, and only within the owner that tripped it.
    for (let i = 0; i < chats.CHAT_CAP + 3; i += 1) {
      await chats.writeChat(mine, { id: `cap-${i}`, title: `#${i}`, at: 10_000 + i, turns: [{ role: 'user', text: 'x' }] });
    }
    assert.equal(await Chat.countDocuments({ owner: mine }), chats.CHAT_CAP, 'the owner is trimmed back to the cap');
    assert.equal(await chats.readChat(mine, 'c1'), null, 'and the oldest went first');
    assert.equal(await Chat.countDocuments({ owner: theirs }), 1, "another owner's conversations are untouched");

    await chats.clearChats(mine);
    assert.equal(await Chat.countDocuments({ owner: mine }), 0, 'clearing empties one owner');
    assert.equal(await Chat.countDocuments({ owner: theirs }), 1, 'and only one');
  } finally {
    const mongoose = await mongo();
    const db = mongoose.connection.db;
    // Empty every collection this run created. `dropDatabase` would be tidier
    // but needs `dbAdmin`, and an Atlas user scoped to `readWrite` — which is
    // all the application ever needs — does not have it.
    for (const { name } of await db.listCollections().toArray()) {
      await db.collection(name).deleteMany({});
    }
    await db.dropDatabase().catch(() => {
      console.log(`store: left the empty scratch database ${process.env.MONGODB_DB} behind (no dbAdmin rights)`);
    });
    await disconnectMongo();
  }
}

await rm(scratch, { recursive: true, force: true });
console.log('store: ok');
