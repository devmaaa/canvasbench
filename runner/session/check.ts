// Checks that a result folder holds exactly the session its manifest describes:
// every expected sample and pixel view once, nothing else, all from this
// session and this build, all in a format this code understands. Problems are
// reported by file name. Only accepted samples reach the summary.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SampleRecord } from '../sample.ts';
import type { PixelRecord } from '../screenshots.ts';
import { readManifest, SAMPLE_STAMP_SCHEMA, sampleFileName, type SampleStamp, type SessionManifest } from './manifest.ts';

export type StampedSample = SampleRecord & { session?: SampleStamp };

export interface SessionCheck {
  /** Null for a folder without a manifest, or with one this code cannot read. */
  manifest: SessionManifest | null;
  manifestSha256: string | null;
  /** Everything that keeps the folder from being the complete session, by name. Empty when complete. */
  problems: string[];
  /** Samples that belong to the session and can be read. */
  samples: StampedSample[];
  /** Pixel records of expected views, once each. */
  pixels: PixelRecord[];
}

/** What the folder should hold when it has no readable manifest (from meta.json). */
export interface LegacyExpectation {
  variants: readonly string[];
  scenes: readonly string[];
  runs: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The first field the summary reads that is missing or of the wrong type; null when the shape is known. */
export function sampleSchemaProblem(sample: unknown): string | null {
  if (!isObject(sample)) return 'not a JSON object';
  for (const field of ['variant', 'participant', 'scene'] as const) if (typeof sample[field] !== 'string') return `missing ${field}`;
  if (typeof sample.run !== 'number') return 'missing run';
  if (!Array.isArray(sample.pageErrors)) return 'missing pageErrors';
  const loadAverage = sample.loadAverage;
  if (!isObject(loadAverage) || !Array.isArray(loadAverage.before) || !Array.isArray(loadAverage.after)) return 'missing loadAverage.before/after';
  if (sample.result === null) return null;
  const result = sample.result;
  if (!isObject(result)) return 'missing result';
  if (!isObject(result.load) || !isObject(result.load.work)) return 'missing result.load.work';
  if (!isObject(result.operations)) return 'missing result.operations';
  if (!isObject(result.edits)) return 'missing result.edits';
  if (!isObject(result.fence) || !isObject(result.fence.idleMs)) return 'missing result.fence.idleMs';
  if (!Array.isArray(result.errors)) return 'missing result.errors';
  return null;
}

function stampProblem(stamp: SampleStamp | undefined, manifest: SessionManifest, manifestSha256: string): string | null {
  if (!stamp) return 'not stamped by a session (written before sessions existed, or by hand)';
  if (stamp.schema !== SAMPLE_STAMP_SCHEMA) return `unknown stamp schema ${String(stamp.schema)}`;
  if (stamp.session !== manifest.id) return `from another session (${stamp.session})`;
  if (stamp.manifestSha256 !== manifestSha256) return 'session.json changed after this sample was written';
  if (stamp.build !== manifest.build.hash) return `from another build (${stamp.build.slice(0, 12)}, session ${manifest.build.hash.slice(0, 12)})`;
  return null;
}

function readPixelRecords(directory: string): PixelRecord[] | null {
  const file = join(directory, 'pixels', 'pixels.json');
  if (!existsSync(file)) return null;
  const data = JSON.parse(readFileSync(file, 'utf8')) as PixelRecord[] | { records: PixelRecord[] };
  return Array.isArray(data) ? data : data.records;
}

export function checkSession(directory: string, legacy: LegacyExpectation): SessionCheck {
  const problems: string[] = [];
  let manifest: SessionManifest | null = null;
  let manifestSha256: string | null = null;
  try {
    const read = readManifest(directory);
    if (read) ({ manifest, sha256: manifestSha256 } = read);
    else problems.push('No session manifest (session.json): the folder was written before sessions existed, or the manifest was removed. Completeness cannot be checked.');
  } catch (error) {
    problems.push(`Session manifest unreadable: ${(error as Error).message}`);
  }

  const expected = manifest
    ? manifest.samples.map((sample) => sample.file)
    : legacy.scenes.flatMap((scene) => legacy.variants.flatMap((variant) => Array.from({ length: legacy.runs }, (_, run) => sampleFileName(scene, variant, run))));
  const expectedSet = new Set(expected);
  const samplesDirectory = join(directory, 'samples');
  const present = existsSync(samplesDirectory) ? readdirSync(samplesDirectory).filter((file) => file.endsWith('.json')).sort() : [];
  const presentSet = new Set(present);

  for (const file of expected) if (!presentSet.has(file)) problems.push(`Missing sample ${file}`);
  const samples: StampedSample[] = [];
  const byId = new Map<string, string>();
  for (const file of present) {
    if (!expectedSet.has(file)) {
      problems.push(`Extra sample ${file}: not in the session's set`);
      continue;
    }
    let sample: StampedSample;
    try {
      sample = JSON.parse(readFileSync(join(samplesDirectory, file), 'utf8')) as StampedSample;
    } catch (error) {
      problems.push(`Sample ${file} unreadable: ${(error as Error).message}`);
      continue;
    }
    const schema = sampleSchemaProblem(sample);
    if (schema) {
      problems.push(`Sample ${file}: unknown sample schema (${schema})`);
      continue;
    }
    const named = sampleFileName(sample.scene, sample.variant, sample.run);
    if (named !== file) {
      problems.push(`Sample ${file}: its content is ${sample.scene} ${sample.variant} run ${sample.run} (${named})`);
      continue;
    }
    if (manifest) {
      const stamp = stampProblem(sample.session, manifest, manifestSha256!);
      if (stamp) {
        problems.push(`Sample ${file}: ${stamp}`);
        continue;
      }
      const earlier = byId.get(sample.session!.sample);
      if (earlier) {
        problems.push(`Sample ${file}: duplicate of ${earlier}`);
        continue;
      }
      byId.set(sample.session!.sample, file);
    }
    samples.push(sample);
  }

  const pixels: PixelRecord[] = [];
  const records = readPixelRecords(directory);
  if (!records) {
    problems.push('Missing pixels/pixels.json');
  } else if (manifest) {
    const seen = new Set<string>();
    for (const record of records) {
      const key = `${record.scene} ${record.view} ${record.variant}`;
      if (!manifest.pixels.some((view) => view.scene === record.scene && view.view === record.view && view.variant === record.variant)) {
        problems.push(`Extra pixel record ${key}: not in the session's set`);
      } else if (seen.has(key)) {
        problems.push(`Duplicate pixel record ${key}`);
      } else {
        seen.add(key);
        pixels.push(record);
      }
    }
    for (const view of manifest.pixels) {
      if (!seen.has(`${view.scene} ${view.view} ${view.variant}`)) problems.push(`Missing pixel record ${view.scene} ${view.view} ${view.variant}`);
    }
  } else {
    pixels.push(...records);
  }
  return { manifest, manifestSha256, problems, samples, pixels };
}
