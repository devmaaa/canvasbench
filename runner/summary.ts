// Builds summary.json and summary.md from the raw files of one session. It
// reads only files on disk, so a summary can always be rebuilt. Only the
// samples the session manifest names are used (runner/session/check.ts), and
// participants are compared only when the session is complete and has a
// calibration of its own.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FenceKind } from '../adapters/contract.ts';
import { REFERENCE_VARIANT } from '../adapters/registry.ts';
import type { WorkCase } from '../harness/results.ts';
import { acrossRuns, type AcrossRuns } from '../harness/stats.ts';
import type { RunMeta, RunOptionsRecord } from './meta.ts';
import { metrics, PRIMARY_METRICS, type MetricDefinition } from './metrics.ts';
import { floorFromNoiseFile, metricFloor, REFRESH_TOLERANCE, type NoiseFloor } from './noise-floor.ts';
import { qualifySample, type Qualification } from './qualify.ts';
import type { SampleRecord } from './sample.ts';
import type { PixelRecord } from './screenshots.ts';
import type { Calibration } from './session/calibration.ts';
import type { SessionCheck } from './session/check.ts';
import { isResolved, pairByRun } from './statistics/paired.ts';
import { estimateShift, minimumPairs, MINIMUM_CONFIDENCE } from './statistics/signed-rank.ts';
import { renderMarkdown } from './summary-markdown.ts';

export interface RowMetric {
  /** Run index → value of the qualified sample of that run. */
  byRun: Record<string, number>;
  /** Median, MAD and range across runs; null when a percentile had too few values in some run. */
  across: AcrossRuns | null;
  /** Set when a run held fewer values than the percentile needs: the maximum is reported instead. */
  tooFewValues: { needed: number; fewest: number; maximum: AcrossRuns } | null;
}

/**
 * - resolved / not resolved: a primary metric with the same completion signal, judged by the rule;
 * - too few runs: fewer pairs than any interval of at least 95 % needs; values and estimate only;
 * - indicative: completion signals differ; estimate and interval, never resolved;
 * - interval only: not a primary metric; estimate and interval, never resolved;
 * - not comparable: a row failed, or a value is missing.
 */
export type ComparisonStatus = 'resolved' | 'not resolved' | 'too few runs' | 'indicative' | 'interval only' | 'not comparable';

export interface MetricComparison {
  status: ComparisonStatus;
  reason: string;
  primary: boolean;
  /** Runs present in both rows, ascending. */
  runs: number[];
  candidate: number | null;
  reference: number | null;
  /** Hodges–Lehmann estimate of candidate − reference. */
  estimate: number | null;
  interval: { low: number; high: number; level: number } | null;
  /** The metric's noise floor in its own unit; null for memory. */
  floor: number | null;
}

export interface RowSummary {
  scene: string;
  /** Row label: the variant, or in A/A mode the variant with +a or +b. */
  variant: string;
  fenceKind: FenceKind | 'unknown';
  expectedSamples: number;
  samples: number;
  qualifiedSamples: number;
  /** A row counts when all its expected samples are present and qualified and the pixel check passed. */
  qualified: boolean;
  failures: string[];
  /** Pixel-check fidelity notes: differences that do not fail the row. */
  notes: string[];
  workCases: Record<WorkCase, number>;
  pixels: PixelRecord[];
  maxLoadAverage: number | null;
  /** Samples that started or ended with a 1-minute load average above half the cores. */
  highLoadSamples: number;
  lowPowerSamples: number;
  /** Samples whose measured refresh interval differs from the calibration's. */
  refreshMismatchSamples: number;
  values: Record<string, RowMetric>;
  /** Against the reference row of the same scene. Empty when the summary makes no comparison. */
  comparisons: Record<string, MetricComparison>;
}

export interface Summary {
  generatedAt: string;
  directory: string;
  session: {
    id: string | null;
    complete: boolean;
    problems: string[];
    aa: boolean;
    reference: string;
    commit: string | null;
    sourceHash: string | null;
    buildHash: string | null;
  };
  calibration: {
    /** session: the one in session.json; recalculation: chosen by whoever rebuilt this summary; none. */
    origin: 'session' | 'recalculation' | 'none';
    file: string | null;
    sha256: string | null;
    floor: NoiseFloor | null;
    notes: string[];
  };
  comparisons: {
    made: boolean;
    /** Why no comparison was made. */
    reason: string | null;
    minimumPairs: number;
    /** Primary comparisons that could carry a mark, and how many do. */
    markable: number;
    marked: number;
    /** Sum of (1 − level) over the markable comparisons: the expected false marks if nothing differed, at most. */
    expectedFalseMarksAtMost: number;
    /** A/A sessions only: the same rule applied to every metric that has a floor. */
    aa: { judged: number; marked: number; expectedFalseMarksAtMost: number } | null;
  };
  options: RunOptionsRecord;
  power: { lowPowerSamples: number; samples: number };
  rows: RowSummary[];
}

export interface SummaryInput {
  directory: string;
  meta: RunMeta;
  check: SessionCheck;
  /** The calibration to judge with: the session's own, or one named for a recalculation. */
  calibration: Calibration | null;
  calibrationOrigin: Summary['calibration']['origin'];
  calibrationNotes: string[];
}

function ranOnLowPower(sample: SampleRecord): boolean {
  // Samples written before the power state was recorded per sample have no field.
  return !!sample.power && (sample.power.source === 'battery' || sample.power.lowPowerMode === true);
}

function highestLoad(sample: SampleRecord): number | null {
  const loads = [sample.loadAverage.before[0], sample.loadAverage.after[0]].filter((value) => typeof value === 'number');
  return loads.length ? Math.max(...loads) : null;
}

function countWorkCases(samples: SampleRecord[]): Record<WorkCase, number> {
  const counts: Record<WorkCase, number> = { callbacks: 0, synchronous: 0 };
  for (const sample of samples) {
    const result = sample.result!;
    const loadCase = result.load.work.case;
    if (loadCase in counts) counts[loadCase]++;
    for (const series of [result.edits, ...Object.values(result.operations).map((operation) => operation?.work)]) {
      if (!series?.cases) continue;
      counts.callbacks += series.cases.callbacks ?? 0;
      counts.synchronous += series.cases.synchronous ?? 0;
    }
  }
  return counts;
}

function rowMetric(metric: MetricDefinition, samples: SampleRecord[]): RowMetric | null {
  const byRun: Record<string, number> = {};
  const counts: number[] = [];
  const maxima: number[] = [];
  for (const sample of samples) {
    const reading = metric.read(sample.result!);
    if (!reading) continue;
    byRun[sample.run] = reading.value;
    if (reading.count !== undefined) counts.push(reading.count);
    if (reading.maximum !== undefined) maxima.push(reading.maximum);
  }
  const values = Object.values(byRun);
  if (!values.length) return null;
  const fewest = counts.length ? Math.min(...counts) : Number.POSITIVE_INFINITY;
  if (metric.minimumValues !== undefined && fewest < metric.minimumValues) {
    return { byRun, across: null, tooFewValues: { needed: metric.minimumValues, fewest, maximum: acrossRuns(maxima) } };
  }
  return { byRun, across: acrossRuns(values), tooFewValues: null };
}

function pathMs(metric: MetricDefinition, options: RunOptionsRecord): number | null {
  if (metric.path === 'camera') return options.durationMs;
  if (metric.path === 'drag') return options.dragDurationMs;
  return null;
}

function notComparable(reason: string, primary: boolean): MetricComparison {
  return { status: 'not comparable', reason, primary, runs: [], candidate: null, reference: null, estimate: null, interval: null, floor: null };
}

function compare(metric: MetricDefinition, row: RowSummary, reference: RowSummary, floor: NoiseFloor, options: RunOptionsRecord): MetricComparison {
  const primary = PRIMARY_METRICS.includes(metric.key);
  if (!row.qualified || !reference.qualified) return notComparable('a row did not qualify', primary);
  const candidateValue = row.values[metric.key];
  const referenceValue = reference.values[metric.key];
  if (!candidateValue || !referenceValue) return notComparable('a value is missing', primary);
  if (!candidateValue.across || !referenceValue.across) return notComparable('too few values in a run for this percentile', primary);
  const { runs, differences } = pairByRun(candidateValue.byRun, referenceValue.byRun);
  if (!runs.length) return notComparable('no run has both values', primary);
  const shift = estimateShift(differences);
  const medians = [candidateValue.across.median, referenceValue.across.median];
  const base = {
    primary,
    runs,
    candidate: medians[0],
    reference: medians[1],
    estimate: shift.estimate,
    interval: shift.interval,
    floor: metricFloor(metric.unit, floor, medians, pathMs(metric, options)),
  };
  if (!shift.interval) {
    return { ...base, status: 'too few runs', reason: `${runs.length} paired runs; an interval of at least ${MINIMUM_CONFIDENCE * 100} % needs ${minimumPairs()}` };
  }
  if (metric.fenceDependent && row.fenceKind !== reference.fenceKind) {
    return { ...base, status: 'indicative', reason: `completion signals differ: ${row.fenceKind} vs ${reference.fenceKind}` };
  }
  if (!primary) return { ...base, status: 'interval only', reason: 'not a primary metric' };
  const resolved = isResolved(shift, base.floor);
  return {
    ...base,
    status: resolved ? 'resolved' : 'not resolved',
    reason: resolved ? 'the interval excludes zero and the estimate exceeds the noise floor' : `not resolved at ${runs.length} runs`,
  };
}

function buildRow(scene: string, label: string, input: SummaryInput, options: RunOptionsRecord, floor: NoiseFloor | null): RowSummary {
  const { check, meta } = input;
  const group = check.samples.filter((sample) => sample.scene === scene && sample.variant === label);
  const expectedNodes = meta.scenes[scene]?.nodes ?? -1;
  const qualifications: Qualification[] = group.map((sample) => qualifySample(sample, expectedNodes));
  const qualifiedGroup = group.filter((_, index) => qualifications[index].passed);
  const rowPixels = check.pixels.filter((record) => record.scene === scene && record.variant === label);
  const failures = [...new Set(qualifications.flatMap((qualification) => qualification.failures))];
  if (group.length < options.runs) failures.push(`${group.length} of ${options.runs} samples present`);
  if (rowPixels.length === 0) failures.push('No pixel check');
  for (const record of rowPixels) failures.push(...record.qualification.failures.map((failure) => `Pixel check: ${failure}`));
  const loads = group.map(highestLoad).filter((value): value is number => value !== null);
  const cores = meta.passport.cpu.cores;
  const values: Record<string, RowMetric> = {};
  for (const metric of metrics) {
    const value = rowMetric(metric, qualifiedGroup);
    if (value) values[metric.key] = value;
  }
  return {
    scene,
    variant: label,
    fenceKind: group.find((sample) => sample.info)?.info?.fenceKind ?? 'unknown',
    expectedSamples: options.runs,
    samples: group.length,
    qualifiedSamples: qualifiedGroup.length,
    qualified:
      group.length === options.runs &&
      qualifiedGroup.length === group.length &&
      rowPixels.length > 0 &&
      rowPixels.every((record) => record.qualification.passed),
    failures,
    // Pixel records written before fidelity notes existed have none.
    notes: [...new Set(rowPixels.flatMap((record) => record.qualification.notes ?? []))],
    workCases: countWorkCases(qualifiedGroup),
    pixels: rowPixels,
    maxLoadAverage: loads.length ? Math.max(...loads) : null,
    highLoadSamples: group.filter((sample) => (highestLoad(sample) ?? 0) > cores / 2).length,
    lowPowerSamples: group.filter(ranOnLowPower).length,
    refreshMismatchSamples: floor
      ? group.filter((sample) => sample.info && Math.abs(sample.info.refreshMs - floor.refreshMs) > REFRESH_TOLERANCE * floor.refreshMs).length
      : 0,
    values,
    comparisons: {},
  };
}

export function buildSummary(input: SummaryInput): Summary {
  const { check, meta } = input;
  const manifest = check.manifest;
  const options = manifest?.options ?? meta.options;
  const labels = options.variants;
  const reference = manifest?.reference ?? REFERENCE_VARIANT;
  const floor = input.calibration ? floorFromNoiseFile(input.calibration.data) : null;
  const rows = options.scenes.flatMap((scene) => labels.map((label) => buildRow(scene, label, input, options, floor)));

  const complete = manifest !== null && check.problems.length === 0;
  let reason: string | null = null;
  if (!manifest) reason = 'the folder has no readable session manifest';
  else if (!complete) reason = 'the session is incomplete or inconsistent';
  else if (!floor) reason = 'the session has no usable noise calibration for this machine';

  let markable = 0;
  let marked = 0;
  let expectedFalseMarksAtMost = 0;
  const aa = manifest?.aa ? { judged: 0, marked: 0, expectedFalseMarksAtMost: 0 } : null;
  if (reason === null && floor) {
    for (const row of rows) {
      const referenceRow = rows.find((candidate) => candidate.scene === row.scene && candidate.variant === reference);
      if (!referenceRow || referenceRow === row) continue;
      for (const metric of metrics) {
        const comparison = compare(metric, row, referenceRow, floor, options);
        row.comparisons[metric.key] = comparison;
        const level = comparison.interval?.level;
        if (level === undefined) continue;
        if (comparison.status === 'resolved' || comparison.status === 'not resolved') {
          markable++;
          expectedFalseMarksAtMost += 1 - level;
          if (comparison.status === 'resolved') marked++;
        }
        if (aa && comparison.floor !== null && comparison.status !== 'indicative') {
          aa.judged++;
          aa.expectedFalseMarksAtMost += 1 - level;
          if (isResolved({ pairs: comparison.runs.length, estimate: comparison.estimate!, interval: comparison.interval }, comparison.floor)) aa.marked++;
        }
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    directory: input.directory,
    session: {
      id: manifest?.id ?? null,
      complete,
      problems: check.problems,
      aa: manifest?.aa ?? false,
      reference,
      commit: manifest?.source.commit ?? null,
      sourceHash: manifest?.source.hash ?? null,
      buildHash: manifest?.build.hash ?? null,
    },
    calibration: {
      origin: input.calibration ? input.calibrationOrigin : 'none',
      file: input.calibration?.file ?? null,
      sha256: input.calibration?.sha256 ?? null,
      floor,
      notes: input.calibrationNotes,
    },
    comparisons: { made: reason === null, reason, minimumPairs: minimumPairs(), markable, marked, expectedFalseMarksAtMost, aa },
    options,
    power: { lowPowerSamples: check.samples.filter(ranOnLowPower).length, samples: check.samples.length },
    rows,
  };
}

/**
 * Writes summary.json and summary.md, or, for a recalculation with another
 * calibration, `summary.<name>.json` and `.md` next to them.
 */
export function writeSummary(input: SummaryInput, name: string | null = null): { summary: Summary; markdownPath: string } {
  const summary = buildSummary(input);
  const stem = name ? `summary.${name}` : 'summary';
  writeFileSync(join(input.directory, `${stem}.json`), JSON.stringify(summary, null, 2) + '\n');
  const markdownPath = join(input.directory, `${stem}.md`);
  writeFileSync(markdownPath, renderMarkdown(summary, input.meta));
  return { summary, markdownPath };
}
