// Content hashes that identify what a session measured: the built files the
// browser loads, and the source files that can change a measurement.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DIST_DIR, ROOT } from '../paths.ts';

export interface TreeHash {
  /** SHA-256 over the sorted list of (path, file SHA-256). */
  hash: string;
  /** Path relative to the tree's root (forward slashes) → SHA-256 of the file. */
  files: Record<string, string>;
}

export function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function walk(directory: string, accept: (path: string) => boolean, found: string[]): void {
  for (const entry of readdirSync(directory).sort()) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) walk(path, accept, found);
    else if (accept(path)) found.push(path);
  }
}

export function hashFiles(root: string, paths: readonly string[]): TreeHash {
  const files: Record<string, string> = {};
  for (const path of [...paths].sort()) files[relative(root, path).split(sep).join('/')] = sha256(readFileSync(path));
  const listing = Object.entries(files)
    .map(([path, hash]) => `${path}\0${hash}\n`)
    .join('');
  return { hash: sha256(listing), files };
}

/**
 * Every file of the production build except build-info.json, which holds the
 * build time and sizes: two builds that serve the same bytes get the same hash.
 */
export function hashBuild(directory = DIST_DIR): TreeHash {
  if (!existsSync(directory)) throw new Error(`No production build in ${directory}. Run \`npm run build\` first.`);
  const found: string[] = [];
  walk(directory, (path) => relative(directory, path) !== 'build-info.json', found);
  return hashFiles(directory, found);
}

/** Folders whose code runs in the page or in the runner while samples are taken. */
const SOURCE_FOLDERS = ['harness', 'adapters', 'scenes', 'runner'];
/** Files at the root that pin versions or compiler settings. */
const SOURCE_ROOT_FILES = ['package.json', 'package-lock.json', 'tsconfig.json', '.node-version', '.npmrc'];

/**
 * The source files that can affect a measurement: code and data in the
 * folders above and the root files that pin versions. Tests, documentation
 * and results are left out. Summary code is included: telling it apart from
 * measuring code file by file would be a judgement that can go stale.
 */
export function hashSource(root = ROOT): TreeHash {
  const found: string[] = [];
  for (const folder of SOURCE_FOLDERS) {
    const directory = join(root, folder);
    if (existsSync(directory)) walk(directory, (path) => !path.endsWith('.test.ts') && !path.endsWith('.md'), found);
  }
  for (const file of SOURCE_ROOT_FILES) {
    if (existsSync(join(root, file))) found.push(join(root, file));
  }
  return hashFiles(root, found);
}
