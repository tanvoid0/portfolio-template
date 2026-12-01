#!/usr/bin/env node
/**
 * Moves this profile's `.vercel/output` up to the workspace root.
 *
 * Runs as `postbuild`. The Vercel projects deploy with the repository root as
 * their root directory — the dependency on @portfolio/core lives outside any
 * one package — so Vercel reads the Build Output API directory from the root
 * while the adapter writes it inside the package. A `mv` in the build command
 * did this before, which only worked in a POSIX shell; node works anywhere.
 *
 * Two guards, both needed:
 *  - VERCEL, so a local build leaves its output where it was written.
 *  - a workspace file one level up, so a standalone checkout of this package
 *    (its own repository, its own Vercel project, root directory = the package)
 *    never writes outside itself.
 */
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const pkg = process.cwd();
const root = resolve(pkg, '..');

if (!process.env.VERCEL || !existsSync(resolve(root, 'pnpm-workspace.yaml'))) {
  process.exit(0);
}

const from = resolve(pkg, '.vercel/output');
const to = resolve(root, '.vercel/output');

if (!existsSync(from)) {
  console.error(`no build output at ${from}`);
  process.exit(1);
}

rmSync(to, { recursive: true, force: true });
mkdirSync(dirname(to), { recursive: true });
renameSync(from, to);
console.log(`moved .vercel/output to ${to}`);
