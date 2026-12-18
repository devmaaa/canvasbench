import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ParticipantInfo } from '../adapters/contract.ts';
import type { ManifestEntry } from '../scenes/types.ts';
import type { BuildInfo } from './build.ts';
import type { Passport } from './passport.ts';
import { ROOT } from './paths.ts';

export interface RunOptionsRecord {
  variants: string[];
  scenes: string[];
  runs: number;
  durationMs: number;
  dragDurationMs: number;
  editSamples: number;
  operations: string[];
  fencedFrames: number;
}

export interface RunMeta {
  label: string;
  machine: string;
  startedAt: string;
  finishedAt: string | null;
  /** When an interrupted session was continued with --resume. */
  resumedAt?: string[];
  /**
   * Commit of this repository, and the hashes of the source files that can
   * affect measurement and of the built files (session.json lists every file).
   */
  source: { commit: string | null; sourceHash: string; buildHash: string };
  options: RunOptionsRecord;
  passport: Passport;
  scenes: Record<string, ManifestEntry>;
  build: BuildInfo;
  participants: Record<string, ParticipantInfo>;
  protocol: string;
}

/** The checked-out commit. Uncommitted changes show in the source hash, not here. */
export function currentCommit(): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function readParticipantInfo(name: string): ParticipantInfo {
  return JSON.parse(readFileSync(join(ROOT, 'adapters', name, 'info.json'), 'utf8')) as ParticipantInfo;
}

/** Throws when an info file's version disagrees with the installed package. */
export function checkParticipantVersion(name: string, info: ParticipantInfo): void {
  if (!info.package) return;
  const installed = JSON.parse(readFileSync(join(ROOT, 'node_modules', info.package, 'package.json'), 'utf8')) as { version: string };
  if (installed.version !== info.version) {
    throw new Error(`adapters/${name}/info.json says ${info.package} ${info.version}, but ${installed.version} is installed`);
  }
}
