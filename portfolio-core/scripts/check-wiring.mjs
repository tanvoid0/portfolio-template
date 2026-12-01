/**
 * Is every self-check @portfolio/core ships actually wired into this site?
 *
 * Core's routes ship with every site: the command queue, the extension pairing
 * and the ingest endpoint. A check that is not wired into the site's scripts
 * leaves those routes untested with nothing saying so.
 *
 * The rule: a core check with no `pnpm` entry here is a failure, unless this
 * site says in its own package.json that the check does not apply to it, and
 * why:
 *
 *   "portfolio": {
 *     "checksNotApplicable": {
 *       "test:showcase": "this profile has no instance/showcase.json"
 *     }
 *   }
 *
 * That keeps a deliberate omission visible and a forgotten one loud, which is
 * the whole difference the incident turned on.
 *
 * `scripts/checks/` is deliberately not scanned. It holds checks that read a
 * site's own profile (theme, logo), so they are wired only in the site whose
 * profile they exercise and cannot be required of the others.
 *
 * Also verifies every script here points at a file that exists, so a renamed
 * or deleted core script cannot leave a `pnpm` entry behind that fails only
 * when someone finally runs it.
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = process.cwd();
const coreScripts = dirname(fileURLToPath(import.meta.url));

const pkg = JSON.parse(readFileSync(join(site, 'package.json'), 'utf8'));
const scripts = pkg.scripts ?? {};
const exempt = pkg.portfolio?.checksNotApplicable ?? {};

const problems = [];

/* -- every core check is wired, or declared inapplicable -------------------- */

const coreChecks = readdirSync(coreScripts)
  .filter((f) => /^test-.+\.mjs$/.test(f))
  .map((f) => ({ file: f, entry: `test:${f.slice('test-'.length, -'.mjs'.length)}` }));

for (const { file, entry } of coreChecks) {
  if (scripts[entry]) continue;
  if (exempt[entry]) {
    if (typeof exempt[entry] !== 'string' || !exempt[entry].trim()) {
      problems.push(`${entry} is listed in portfolio.checksNotApplicable with no reason given`);
    }
    continue;
  }
  problems.push(
    `${entry} is missing: @portfolio/core ships scripts/${file} and nothing here runs it. ` +
      `Add it, or say why it does not apply in portfolio.checksNotApplicable.`,
  );
}

/* -- an exemption for a check that no longer exists is stale ---------------- */

for (const entry of Object.keys(exempt)) {
  if (!coreChecks.some((c) => c.entry === entry)) {
    problems.push(`${entry} is exempted but @portfolio/core ships no such check. Remove the exemption.`);
  }
}

/* -- every wired script points at something ---------------------------------*/

for (const [name, command] of Object.entries(scripts)) {
  const target = /(?:^|\s)node\s+(\S+\.mjs)/.exec(command)?.[1];
  if (!target) continue;
  if (!existsSync(resolve(site, target))) {
    problems.push(`${name} runs "${target}", which does not exist`);
  }
}

/* -- report ------------------------------------------------------------------*/

if (problems.length) {
  console.error(`wiring: ${problems.length} problem(s) in ${pkg.name}\n`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

const declared = Object.keys(exempt).length;
console.log(
  `wiring: ok — all ${coreChecks.length} core checks reachable from ${pkg.name}` +
    (declared ? ` (${declared} declared inapplicable)` : ''),
);
