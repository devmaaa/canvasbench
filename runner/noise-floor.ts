// Arithmetic that turns measured noise into "smallest difference this machine
// can distinguish", and the rule the summary uses to compare two rows.
// METHODOLOGY.md explains the reasoning; keep the two in step.

import type { AcrossRuns } from '../harness/stats.ts';

/** MAD × 1.4826 estimates the standard deviation of normally distributed data. */
export const MAD_TO_SD = 1.4826;
/** The standard error of a median is about 1.2533 × sd / √n for normal data. */
export const MEDIAN_SE_FACTOR = 1.2533;
/** Two standard errors: roughly a 95 % two-sided interval. */
export const Z = 2;

/** Standard error of a median estimated from n runs with the given MAD. */
export function medianStandardError(mad: number, runs: number): number {
  if (runs <= 0) return Number.POSITIVE_INFINITY;
  return (MEDIAN_SE_FACTOR * MAD_TO_SD * mad) / Math.sqrt(runs);
}

/**
 * Smallest relative difference between two medians of `runs` runs each that
 * exceeds Z standard errors of their difference, when each run's spread is
 * `relativeMad` (MAD / median) of the fixed workload.
 */
export function minimumRelativeDifference(relativeMad: number, runs: number): number {
  return Z * Math.SQRT2 * medianStandardError(relativeMad, runs);
}

export interface NoiseFloor {
  /** Smallest relative difference (0.05 = 5 %) the machine can resolve with `runs` runs. */
  relative: number;
  /** Smallest absolute difference in ms: twice the effective timer resolution. */
  absoluteMs: number;
  runs: number;
}

export function noiseFloorFrom(relativeMad: number, timerResolutionMs: number, runs: number): NoiseFloor {
  return {
    relative: minimumRelativeDifference(relativeMad, runs),
    absoluteMs: 2 * timerResolutionMs,
    runs,
  };
}

export type Verdict = 'lower' | 'higher' | 'not distinguishable';

export interface Comparison {
  verdict: Verdict;
  /** candidate.median − reference.median. */
  differenceMs: number;
  /** The difference had to exceed this to count. */
  thresholdMs: number;
}

/**
 * Compares a candidate row with a reference row on one metric.
 * The difference must exceed all of:
 * - the machine floor: floor.relative × the larger median, and floor.absoluteMs;
 * - Z standard errors of the difference, estimated from both rows' own MADs.
 * Otherwise the rows are not distinguishable. A verdict says which median is
 * lower; whether lower is better depends on the metric.
 */
export function compareRows(candidate: AcrossRuns, reference: AcrossRuns, floor: NoiseFloor): Comparison {
  const differenceMs = candidate.median - reference.median;
  const machineThreshold = Math.max(floor.relative * Math.max(Math.abs(candidate.median), Math.abs(reference.median)), floor.absoluteMs);
  const rowError = Math.hypot(medianStandardError(candidate.mad, candidate.runs), medianStandardError(reference.mad, reference.runs));
  const thresholdMs = Math.max(machineThreshold, Z * rowError);
  let verdict: Verdict = 'not distinguishable';
  if (Math.abs(differenceMs) > thresholdMs) {
    verdict = differenceMs < 0 ? 'lower' : 'higher';
  }
  return { verdict, differenceMs, thresholdMs };
}

/** The part of a noise file (written by `npm run noise`) that the floor is computed from. */
export interface NoiseMeasurement {
  timer: { minStepMs: number };
  /** The larger of the cold and warm workload spreads, as MAD / median. */
  relativeMad: number;
}

export function floorFromNoiseFile(data: unknown, runs: number): NoiseFloor {
  const measurement = data as NoiseMeasurement;
  if (typeof measurement?.relativeMad !== 'number' || typeof measurement?.timer?.minStepMs !== 'number') {
    throw new Error('Noise file is missing relativeMad or timer.minStepMs');
  }
  return noiseFloorFrom(measurement.relativeMad, measurement.timer.minStepMs, runs);
}
