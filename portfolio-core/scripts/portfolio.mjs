/**
 * The one way to read and change `instance/` from a terminal, for a person or an
 * agent. Nothing is written unless the whole file still passes its schema.
 *
 *   pnpm portfolio schema [section]        what a section may hold
 *   pnpm portfolio get [path]              print a value
 *   pnpm portfolio set <path> <value>      replace a value
 *   pnpm portfolio add <path> <value>      append to a list (a path ending in a
 *                                          position inserts there). A new job,
 *                                          project and so on may leave out text
 *                                          and lists it has nothing for
 *   pnpm portfolio remove <path>           delete a list entry or optional field
 *   pnpm portfolio check                   problems, and what is still empty
 *   pnpm portfolio init --name N --email E start a blank record of your own
 *                              [--pack P]   with a field's sections and look
 *   pnpm portfolio packs                    the field packs there are
 *   pnpm portfolio design <pack>            give the record a pack's sections and look
 *   pnpm portfolio design --file d.json     or your own: any of look, mark, colors,
 *                                          layout, collections. Entries are kept
 *   pnpm portfolio demo <pack>              preview a pack with its made-up person
 *   pnpm portfolio pull | push             copy the stored record to or from files
 *
 * A path is dotted, with list positions as numbers: `projects.0.tagline`.
 * `settings.`, `layout.` and `seed.` address settings.json, layout.json and
 * record-seed.json; anything else is content.json. A value is JSON, or plain text. Use `--file x.json`, or
 * `-` for stdin, for anything longer.
 */

import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instanceDir } from '../instance.mjs';

register('./ts-resolve.mjs', import.meta.url);

const { contentProblems, settingsProblems, layoutProblems, jsonSchema } = await import('@profile/data/schema');

const dir = instanceDir();
const file = (name) => join(dir, name);
const read = (name) => JSON.parse(readFileSync(file(name), 'utf8'));

/** Written beside and renamed over, so an interrupted run leaves the old file. */
function write(name, value) {
  writeFileSync(file(`${name}.tmp`), `${JSON.stringify(value, null, 2)}\n`);
  renameSync(file(`${name}.tmp`), file(name));
}

const DOCUMENTS = {
  content: { name: 'content.json', problems: contentProblems },
  settings: { name: 'settings.json', problems: settingsProblems },
  layout: { name: 'layout.json', problems: (value) => layoutProblems(value, read('content.json')) },
  /* Typed by the private record's own model; only its JSON shape is checked here. */
  seed: { name: 'record-seed.json', problems: () => [] },
};

class Failure extends Error {}
const fail = (message) => {
  throw new Failure(message);
};

function locate(path = '') {
  const keys = path.split('.').filter(Boolean);
  const kind = ['settings', 'layout', 'seed'].includes(keys[0]) ? keys.shift() : 'content';
  return { document: DOCUMENTS[kind], keys };
}

/** The object holding the last key of `keys`, which must all exist up to there. */
function parentOf(root, keys) {
  let node = root;
  for (const [index, key] of keys.slice(0, -1).entries()) {
    node = node?.[key];
    if (node === null || typeof node !== 'object') fail(`Nothing at "${keys.slice(0, index + 1).join('.')}".`);
  }
  return node;
}

/**
 * pnpm runs this from the site folder, so a relative path is looked for where
 * the person typed the command too.
 */
function readInput(path) {
  const from = [process.cwd(), process.env.INIT_CWD, dirname(process.cwd())].filter(Boolean);
  const found = from.map((base) => resolve(base, path)).find((candidate) => existsSync(candidate));
  if (!found) fail(`No file "${path}".`);
  try {
    return JSON.parse(readFileSync(found, 'utf8'));
  } catch (error) {
    return fail(`"${path}" is not valid JSON: ${error.message}`);
  }
}

function valueFrom(args) {
  const [raw, extra] = args;
  if (raw === '--file') return { value: readInput(extra ?? fail('--file needs a path')) };
  if (raw === undefined) fail('A value is needed: JSON, plain text, --file <path>, or - for stdin.');
  const text = raw === '-' ? readFileSync(0, 'utf8') : raw;
  try {
    return { value: JSON.parse(text), text };
  } catch {
    return { value: text };
  }
}

/** Applies `change` to a copy and writes it only if the schema still accepts it. */
function apply(document, change) {
  const before = read(document.name);
  const after = structuredClone(before);
  change(after);
  const problems = document.problems(after);
  if (problems.length) return problems;
  write(document.name, after);
  warnIfStored(document);
  return [];
}

/** A stored record wins over content.json, so an edit to the file would not show. */
function warnIfStored(document) {
  if (document !== DOCUMENTS.content) return;
  const env = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
  const database = /^(DATABASE_URI|MONGODB_URI)=["']?[^"'\r\n]/m.test(env);
  const local = existsSync('.data/store.json') && readFileSync('.data/store.json', 'utf8').includes('"content:public"');
  if (database || local) {
    console.warn('Note: a stored record exists and wins over this file. Run `pnpm portfolio push` to apply it.');
  }
}

const slugOf = (words) =>
  words
    .filter((word) => typeof word === 'string' && word)
    .join(' ')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

/**
 * A new entry with only what is known: the text and lists it left out are saved
 * empty, and its internal names are made from its title. A choice, a number or
 * a date is never filled in, because that would be inventing a fact.
 */
function completed(keys, entry) {
  const [section] = keys;
  const path = /^\d+$/.test(keys.at(-1)) ? keys.slice(0, -1) : keys;
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  let shape;
  try {
    /* A list of the record, or one inside it such as the languages spoken. */
    shape = path.slice(1).reduce((node, key) => node?.properties?.[key], jsonSchema(path[0]))?.items;
  } catch {
    return entry;
  }
  if (!shape?.properties) return entry;
  const out = { ...entry };
  const title = [out.name ?? out.title ?? out.role, out.company ?? out.issuer];
  const made = { id: slugOf(title) || `${section}-entry`, slug: slugOf([out.name]), companyShort: out.company };
  for (const key of shape.required ?? []) {
    if (key in out) continue;
    if (made[key] && shape.properties[key]) {
      out[key] = made[key];
      continue;
    }
    const field = shape.properties[key];
    const options = field.anyOf ?? [field];
    if (options.some((o) => o.type === 'array')) out[key] = [];
    else if (options.some((o) => o.type === 'string' && !o.enum && !o.pattern && !o.minLength)) out[key] = '';
  }
  return out;
}

function change(path, args, how) {
  const { document, keys } = locate(path);
  if (!keys.length) fail('Name a path to change.');
  const given = valueFrom(args);
  if (how === 'add' && document === DOCUMENTS.content) given.value = completed(keys, given.value);
  if (how === 'set' && document === DOCUMENTS.content && keys.join('.') === 'collections') {
    /* Replacing the whole set must not quietly take somebody's entries with it. */
    const lost = Object.entries(read(document.name).collections ?? {})
      .filter(([name, list]) => list.items.length && !given.value?.[name]?.items?.length)
      .map(([name]) => name);
    if (lost.length) fail(`Not saved: that would erase the entries in ${lost.join(', ')}. Use \`set collections.<name>\` for one list.`);
  }
  const attempt = (value) =>
    apply(document, (root) => {
      /* The first collection of a record that has none yet. */
      if (document === DOCUMENTS.content && keys[0] === 'collections' && keys.length > 1) root.collections ??= {};
      const parent = parentOf(root, keys);
      const key = keys.at(-1);
      if (how !== 'add') parent[key] = value;
      else if (Array.isArray(parent[key])) parent[key].push(value);
      else if (Array.isArray(parent) && /^\d+$/.test(key)) parent.splice(Number(key), 0, value);
      else fail(`"${path}" is not a list or a position in one.`);
    });

  let problems = attempt(given.value);
  /* `2024` parses as a number; a field that wants text gets the text. */
  if (problems.length && given.text !== undefined && typeof given.value !== 'object') {
    if (!attempt(given.text).length) problems = [];
  }
  if (problems.length) fail(`Not saved:\n  ${problems.join('\n  ')}`);
  console.log(`saved ${path} in ${document.name}`);
}

function remove(path) {
  const { document, keys } = locate(path);
  if (!keys.length) fail('Name a path to remove.');
  const problems = apply(document, (root) => {
    const parent = parentOf(root, keys);
    const key = keys.at(-1);
    if (!(key in parent)) fail(`Nothing at "${path}".`);
    if (Array.isArray(parent)) parent.splice(Number(key), 1);
    else delete parent[key];
  });
  if (problems.length) fail(`Not removed:\n  ${problems.join('\n  ')}`);
  console.log(`removed ${path} from ${document.name}`);
}

/* -- check ------------------------------------------------------------------ */

/** Paths holding nothing, at any depth. A zero count of years is nothing too. */
function blanks(node, at = '') {
  if (node === '' || (Array.isArray(node) && !node.length) || (at === 'profile.yearsExperience' && node === 0)) return [at];
  if (node === null || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, value]) => blanks(value, at ? `${at}.${key}` : key));
}

function check() {
  const content = read('content.json');
  const settings = read('settings.json');
  const problems = [
    ...contentProblems(content).map((line) => `content.json ${line}`),
    ...settingsProblems(settings).map((line) => `settings.json ${line}`),
  ];
  const layout = read('layout.json');
  problems.push(...layoutProblems(layout, content).map((line) => `layout.json ${line}`));
  for (const section of [...(layout.home ?? []), ...(layout.experience ?? [])]) {
    if (section.block === 'custom' && !existsSync(join(dir, 'blocks', `${section.component}.astro`))) {
      problems.push(`layout.json names blocks/${section.component}.astro, which does not exist`);
    }
  }

  const manifest = existsSync(file('showcase.json')) ? read('showcase.json') : {};
  const pictures = [
    ...(content.projects ?? []).flatMap((p) => [p.icon, ...(p.screenshots ?? []).map((s) => s.src)]),
    ...Object.values(manifest).flatMap((e) => [e.icon, ...(e.screenshots ?? []).map((s) => s.src)]),
  ];
  for (const path of new Set(pictures.filter((p) => p?.startsWith('/')))) {
    if (!existsSync(join(dir, 'public', path))) problems.push(`public${path} is referenced but missing`);
  }

  const warnings = [];
  if (settings.demo) warnings.push('this is still the demo person: run `pnpm portfolio init` to start your own');
  else if (/@example\.(com|org)$/.test(content.profile?.email ?? '')) warnings.push('profile.email is still a placeholder');

  const empty = blanks(content);

  for (const line of problems) console.log(`problem: ${line}`);
  for (const line of warnings) console.log(`warning: ${line}`);
  if (empty.length) console.log(`empty (fine to leave): ${empty.slice(0, 40).join(', ')}${empty.length > 40 ? ', …' : ''}`);
  console.log(problems.length ? `${problems.length} problem(s)` : 'ok');
  if (problems.length) process.exitCode = 1;
}

/* -- packs ------------------------------------------------------------------ */

const PACKS = fileURLToPath(new URL('../../packs', import.meta.url));

const STANDARD_LAYOUT = {
  home: ['hero', 'intro', 'stats', 'projects', 'diagram', 'skills', 'contact'].map((block) => ({ block })),
  experience: ['work', 'practices', 'education', 'references'].map((block) => ({ block })),
};

const packNames = () =>
  existsSync(PACKS) ? readdirSync(PACKS).filter((name) => existsSync(join(PACKS, name, 'pack.json'))) : [];

function packOf(name) {
  if (!packNames().includes(name)) fail(`No pack "${name}". One of: ${packNames().join(', ')}.`);
  return JSON.parse(readFileSync(join(PACKS, name, 'pack.json'), 'utf8'));
}

function packs() {
  for (const name of packNames()) {
    const pack = packOf(name);
    console.log(`${name}: ${pack.label} (look: ${pack.look})`);
    for (const question of pack.questions ?? []) console.log(`  ask: ${question}`);
  }
}

/** Shows a pack filled with its made-up person, so someone can see before choosing. */
function demo(name) {
  const settings = read('settings.json');
  if (!settings.demo) fail('instance/ holds your own record, which a preview would overwrite. Nothing changed.');
  const pack = packOf(name);
  const content = JSON.parse(readFileSync(join(PACKS, name, 'demo.json'), 'utf8'));
  const problems = [...contentProblems(content), ...layoutProblems(pack.layout, content)];
  if (problems.length) fail(`The pack's demo is broken:\n  ${problems.join('\n  ')}`);
  write('content.json', content);
  write('layout.json', pack.layout);
  /* A preview shows the shape, so the first demo's extras are left behind. */
  const { summaryVariants, mark, colors, accessLinks, ...kept } = settings;
  write('settings.json', { ...kept, look: pack.look });
  write('showcase.json', {});
  console.log(`instance/ now previews "${name}" with a made-up person. \`git checkout instance\` restores the first demo.`);
}

/* -- design ----------------------------------------------------------------- */

/* The default look keeps its colours in the stylesheet; these are its ground. */
const PAPER = { light: '#dfdedb', dark: '#1b1b19' };

function contrast(a, b) {
  const luminance = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** Text and accent colours must be readable on the page, in both themes. */
async function colourProblems(settings) {
  const { lookOf } = await import('@profile/looks.mjs');
  const look = lookOf(settings);
  const problems = [];
  for (const theme of ['light', 'dark']) {
    const own = settings.colors?.[theme] ?? {};
    const ground = own.void ?? look[theme].void ?? PAPER[theme];
    for (const [token, colour] of Object.entries(own)) {
      if (!['ink', 'inkDim', 'inkFaint', 'amber', 'amberDim'].includes(token)) continue;
      const ratio = contrast(colour, ground);
      if (ratio < 4.5) {
        problems.push(`colors.${theme}.${token} ${colour} on ${ground} is ${ratio.toFixed(1)} to 1; text needs 4.5`);
      }
    }
  }
  return problems;
}

async function design(args) {
  const [raw, extra] = args;
  if (!raw) fail('design needs a pack name or --file design.json.');
  const wanted = raw === '--file' ? readInput(extra ?? fail('--file needs a path')) : packOf(raw);
  const known = ['label', 'look', 'mark', 'colors', 'layout', 'collections', 'questions'];
  const stray = Object.keys(wanted).filter((key) => !known.includes(key));
  if (stray.length) fail(`A design has no "${stray.join('", "')}". It may have: look, mark, colors, layout, collections.`);

  const settings = read('settings.json');
  for (const key of ['look', 'mark', 'colors']) if (wanted[key] !== undefined) settings[key] = wanted[key];
  const content = read('content.json');
  for (const [name, collection] of Object.entries(wanted.collections ?? {})) {
    content.collections ??= {};
    /* A list that already has entries keeps them. */
    const kept = content.collections[name]?.items ?? [];
    content.collections[name] = { ...collection, items: kept.length ? kept : (collection.items ?? []) };
  }
  /* A design may name one page and leave the other as it is. */
  const layout = { ...read('layout.json'), ...wanted.layout };

  const problems = [
    ...contentProblems(content),
    ...settingsProblems(settings),
    ...layoutProblems(layout, content),
  ];
  if (!problems.length) problems.push(...(await colourProblems(settings)));
  if (problems.length) fail(`Nothing changed:\n  ${problems.join('\n  ')}`);

  write('content.json', content);
  write('layout.json', layout);
  write('settings.json', settings);
  warnIfStored(DOCUMENTS.content);
  console.log('design applied. Run `pnpm gen:images` and restart the dev server to see it.');
}

/* -- init ------------------------------------------------------------------- */

function flagsOf(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) fail(`Unexpected "${args[i]}".`);
    const next = args[i + 1];
    flags[args[i].slice(2)] = next === undefined || next.startsWith('--') ? true : args[++i];
  }
  return flags;
}

function init(args) {
  const flags = flagsOf(args);
  const text = (key, fallback = '') => (typeof flags[key] === 'string' ? flags[key] : fallback);
  const name = text('name') || fail('init needs --name "Your Name".');
  const email = text('email') || fail('init needs --email, the public address the site will show.');
  if (!read('settings.json').demo && !flags.force) {
    fail('instance/ already holds your own record. Nothing changed. (--force replaces it and cannot be undone.)');
  }

  const pack = typeof flags.pack === 'string' ? packOf(flags.pack) : undefined;
  const look = text('look', pack?.look ?? 'editorial');
  const [firstName, ...rest] = name.trim().split(/\s+/);
  const settings = {
    look,
    siteUrl: text('site-url'),
    locale: text('locale', 'en-GB'),
    currency: text('currency', 'GBP'),
    region: text('region'),
  };
  const content = {
    profile: {
      name,
      headline: text('headline'),
      roleTitles: [],
      summary: '',
      shortSummary: '',
      location: text('city'),
      locationRegion: [text('city'), text('country')].filter(Boolean).join(', '),
      countryCode: settings.locale.slice(3),
      email,
      linkedin: '',
      github: '',
      availability: '',
      workAuth: '',
      noticePeriod: '',
      yearsExperience: Number(text('years')) || 0,
      jobTitleForSchema: text('headline'),
      languagesSpoken: [],
    },
    employment: [],
    stackGroups: [],
    projects: [],
    systems: [],
    practices: [],
    certifications: [],
    education: [],
    achievements: [],
    testimonials: [],
    stats: [],
    ...(pack && { collections: pack.collections }),
  };
  const layout = pack?.layout ?? STANDARD_LAYOUT;
  const problems = [...contentProblems(content), ...settingsProblems(settings), ...layoutProblems(layout, content)];
  if (problems.length) fail(`Not written:\n  ${problems.join('\n  ')}`);

  /* The private seed keeps its shape; only who it is about changes. Everything
     personal stays a bracketed placeholder, to be entered in the dashboard. */
  const seed = read('record-seed.json');
  for (const key of Object.keys(seed.contact)) {
    if (typeof seed.contact[key] === 'string' && !seed.contact[key].startsWith('[')) seed.contact[key] = '';
  }
  Object.assign(seed.contact, { firstName, lastName: rest.join(' '), city: text('city'), country: text('country') });
  seed.engagements = [];
  seed.documents = [];

  write('content.json', content);
  write('layout.json', layout);
  write('settings.json', settings);
  write('record-seed.json', seed);
  write('showcase.json', {});
  write('showcase-sources.json', {});
  rmSync(file('public/projects'), { recursive: true, force: true });

  console.log(`instance/ is now ${name}'s. Run \`pnpm gen:images\` to redraw the share cards.`);
  const demoArt = existsSync(file('public')) ? readdirSync(file('public')).length : 0;
  if (!demoArt) console.warn('instance/public is empty.');
}

/* -- pull and push ---------------------------------------------------------- */

async function client() {
  const { apiClient } = await import('./lib/credentials.mjs');
  return apiClient({ exitIfDown: true });
}

async function pull() {
  const api = await client();
  const reply = await api('/api/admin/content');
  if (!reply.content) fail(reply.error ?? 'The server sent no content.');
  const problems = contentProblems(reply.content);
  if (problems.length) fail(`The stored record does not pass the schema, so nothing was written:\n  ${problems.join('\n  ')}`);
  write('content.json', reply.content);
  console.log('content.json now matches the stored record');
}

async function push() {
  const content = read('content.json');
  const problems = contentProblems(content);
  if (problems.length) fail(`Not sent:\n  ${problems.join('\n  ')}`);
  const api = await client();
  const reply = await api('/api/admin/content', { method: 'PUT', body: JSON.stringify({ content }) });
  if (!reply.saved) fail(reply.error ?? 'The server did not save it.');
  console.log('stored record now matches content.json; publish from the dashboard to rebuild the site');
}

/* -- run -------------------------------------------------------------------- */

const USAGE = 'usage: pnpm portfolio <schema|get|set|add|remove|check|init|packs|design|demo|pull|push> (see the header of portfolio.mjs)';
const [command, ...args] = process.argv.slice(2);

try {
  switch (command) {
    case 'schema': {
      /* The words people use for two of the sections. */
      const asked = (args[0] ?? '').replace(/^skills\b/, 'stackGroups').replace(/^languages\b/, 'profile.languagesSpoken');
      const [section, ...rest] = asked.split('.').filter(Boolean);
      let shape;
      try {
        shape = jsonSchema(section);
      } catch (error) {
        fail(error.message);
      }
      /* A dotted path walks into it, the way `get` and `set` address values. */
      for (const key of rest) {
        const into = shape.properties?.[key] ?? (/^\d+$/.test(key) ? shape.items : shape.items?.properties?.[key] ?? shape.additionalProperties);
        if (!into) fail(`"${args[0]}" has no part "${key}".`);
        shape = into;
      }
      console.log(JSON.stringify(shape));
      break;
    }
    case 'get': {
      const { document, keys } = locate(args[0]);
      const value = keys.reduce((node, key) => node?.[key], read(document.name));
      if (value === undefined) fail(`Nothing at "${args[0]}".`);
      console.log(JSON.stringify(value, null, 2));
      break;
    }
    case 'set':
    case 'add':
      change(args[0], args.slice(1), command);
      break;
    case 'remove':
      remove(args[0]);
      break;
    case 'check':
      check();
      break;
    case 'init':
      init(args);
      break;
    case 'packs':
      packs();
      break;
    case 'demo':
      demo(args[0]);
      break;
    case 'design':
      await design(args);
      break;
    case 'pull':
      await pull();
      break;
    case 'push':
      await push();
      break;
    default:
      console.log(USAGE);
      process.exitCode = command && command !== 'help' ? 1 : 0;
  }
} catch (error) {
  if (!(error instanceof Failure)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
