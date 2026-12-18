// The session manifest: written once, when a session starts, into
// `session.json` of its result folder, and never changed afterwards. It states
// exactly which samples and pixel views the session will produce, with which
// options, from which build and source, and the noise calibration it will be
// judged with. Every sample the session writes carries the manifest's hash.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ManifestEntry } from '../../scenes/types.ts';
import type { RunOptionsRecord } from '../meta.ts';
import type { Calibration } from './calibration.ts';
import { sha256, type TreeHash } from './hash.ts';

export const SESSION_FILE = 'session.json';
/** Raise when the manifest's meaning changes; readers refuse other values. */
export const SESSION_SCHEMA = 1;
/** The stamp run.ts adds to every sample file; readers refuse other values. */
export const SAMPLE_STAMP_SCHEMA = 1;

export interface ExpectedSample {
  scene: string;
  /** Row label; the same as the variant except in A/A mode. */
  variant: string;
  run: number;
  file: string;
}

export interface ExpectedPixelView {
  scene: string;
  variant: string;
  /** Pixel-check state name ('initial', 'zoomed', then the operation states of runner/verification.ts). */
  view: string;
}

export interface SessionManifest {
  schema: number;
  id: string;
  createdAt: string;
  machine: string;
  label: string;
  options: RunOptionsRecord;
  scenes: Record<string, ManifestEntry>;
  /** The row every other row of a scene is compared with. */
  reference: string;
  /** Row label → registry variant measured under it. Labels differ from variants only in A/A mode. */
  variants: Record<string, string>;
  /** True when two labels measure the same variant (A/A control). */
  aa: boolean;
  samples: ExpectedSample[];
  pixels: ExpectedPixelView[];
  source: { commit: string | null } & TreeHash;
  build: TreeHash;
  /** Null when no usable calibration existed: the summary then makes no comparison. */
  calibration: Calibration | null;
  /** Noise files passed over, and why. */
  calibrationNotes: string[];
}

/** Added by run.ts to every sample file it writes. */
export interface SampleStamp {
  schema: number;
  session: string;
  /** SHA-256 of session.json as written. */
  manifestSha256: string;
  /** Build hash measured right before the sample. */
  build: string;
  /** Unique per sample: two files with one id are copies. */
  sample: string;
}

export function sampleFileName(scene: string, label: string, run: number): string {
  return `${scene}--${label.replace(':', '-')}--run-${run}.json`;
}

/** Samples in the order the session takes them. */
export function expectedSamples(labels: readonly string[], scenes: readonly string[], runs: number): ExpectedSample[] {
  const samples: ExpectedSample[] = [];
  for (let run = 0; run < runs; run++) {
    for (const scene of scenes) {
      for (const variant of runOrder(labels, run)) samples.push({ scene, variant, run, file: sampleFileName(scene, variant, run) });
    }
  }
  return samples;
}

/** Participants are interleaved inside each run, and the order is reversed on odd runs. */
export function runOrder<T>(labels: readonly T[], run: number): T[] {
  return run % 2 === 1 ? [...labels].reverse() : [...labels];
}

/** One record per scene, pixel-check state and row; `statesOf` names the states of a scene. */
export function expectedPixels(labels: readonly string[], scenes: readonly string[], statesOf: (scene: string) => readonly string[]): ExpectedPixelView[] {
  return scenes.flatMap((scene) => statesOf(scene).flatMap((view) => labels.map((variant) => ({ scene, variant, view }))));
}

/** Writes the manifest; refuses when the folder already has one. Returns its SHA-256. */
export function writeManifest(directory: string, manifest: SessionManifest): string {
  const text = JSON.stringify(manifest, null, 2) + '\n';
  writeFileSync(join(directory, SESSION_FILE), text, { flag: 'wx' });
  return sha256(text);
}

export interface ReadManifest {
  manifest: SessionManifest;
  sha256: string;
}

/** Null when the folder has no manifest. Throws on a manifest of another schema. */
export function readManifest(directory: string): ReadManifest | null {
  const path = join(directory, SESSION_FILE);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  const manifest = JSON.parse(text) as SessionManifest;
  if (manifest.schema !== SESSION_SCHEMA) {
    throw new Error(`${path} has session schema ${String(manifest.schema)}; this code reads schema ${SESSION_SCHEMA}`);
  }
  return { manifest, sha256: sha256(text) };
}

/** Why a session cannot be resumed with `fresh` settings; empty when it can. */
export function resumeProblems(existing: SessionManifest, fresh: Pick<SessionManifest, 'options' | 'variants' | 'scenes' | 'build'>): string[] {
  const problems: string[] = [];
  if (existing.build.hash !== fresh.build.hash) problems.push(`build differs: session ${existing.build.hash.slice(0, 12)}, now ${fresh.build.hash.slice(0, 12)}`);
  if (JSON.stringify(existing.options) !== JSON.stringify(fresh.options)) problems.push('options differ');
  if (JSON.stringify(existing.variants) !== JSON.stringify(fresh.variants)) problems.push('participants differ');
  if (JSON.stringify(existing.scenes) !== JSON.stringify(fresh.scenes)) problems.push('scene digests differ');
  return problems;
}
