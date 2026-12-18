import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ParticipantInfo } from '../adapters/contract.ts';
import type { ManifestEntry } from '../scenes/types.ts';
import type { BuildInfo } from './build.ts';
import type { NoiseFloor } from './noise-floor.ts';
import type { Passport } from './passport.ts';
import { RESULTS_DIR, ROOT } from './paths.ts';

export interface RunOptionsRecord {
  variants: string[];
  scenes: string[];
  runs: number;
  durationMs: number;
  dragDurationMs: number;
  editSamples: number;
  operations: string[];
  completedFrames: number;
}

export interface RunMeta {
  label: string;
  machine: string;
  startedAt: string;
  finishedAt: string | null;
  /** Commit of this repository, and whether the working tree had changes. */
  source: { commit: string | null; dirty: boolean | null };
  options: RunOptionsRecord;
  passport: Passport;
  scenes: Record<string, ManifestEntry>;
  build: BuildInfo;
  participants: Record<string, ParticipantInfo>;
  protocol: string;
}

export function sourceState(): RunMeta['source'] {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return { commit, dirty: status.length > 0 };
  } catch {
    return { commit: null, dirty: null };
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

export interface NoiseFile {
  file: string;
  floor: NoiseFloor;
}

/** The most recent noise-floor file for this machine, recomputed for `runs` runs. */
export function latestNoiseFloor(machine: string, runs: number, floorFor: (data: unknown, runs: number) => NoiseFloor): NoiseFile | null {
  const directory = join(RESULTS_DIR, machine, 'noise');
  if (!existsSync(directory)) return null;
  const files = readdirSync(directory).filter((file) => file.endsWith('.json')).sort();
  const latest = files.at(-1);
  if (!latest) return null;
  const data = JSON.parse(readFileSync(join(directory, latest), 'utf8')) as unknown;
  return { file: join('results', machine, 'noise', latest), floor: floorFor(data, runs) };
}
