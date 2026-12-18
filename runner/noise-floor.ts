// The machine's noise floor: the smallest difference this benchmark treats as
// practically meaningful on this machine. It is not a significance test; the
// paired confidence interval (runner/statistics/) decides whether a difference
// is resolved at all. METHODOLOGY.md ("Noise floor") explains the reasoning;
// keep the two in step.

import { missedFrames } from '../harness/stats.ts';

/** MAD × 1.4826 estimates the standard deviation of normally distributed data. */
export const MAD_TO_SD = 1.4826;
/** The floor is this many machine standard deviations of one fresh-page run. */
export const FLOOR_STANDARD_DEVIATIONS = 2;
/** A refresh interval this far from the calibration's means the frame source changed. */
export const REFRESH_TOLERANCE = 0.05;

export interface NoiseFloor {
  /** Smallest relative difference (0.05 = 5 %) between two values of a time metric. */
  relative: number;
  /** Smallest absolute difference of a time metric in ms: twice the timer step. */
  absoluteMs: number;
  /** Share of missed rAF intervals on the empty calibration page, in percent. */
  idleMissedPercent: number;
  /** Refresh interval the calibration measured, in ms. */
  refreshMs: number;
}

/** The part of a noise file (written by `npm run noise`) that the floor is computed from. */
interface NoiseMeasurement {
  timer: { minStepMs: number };
  /** The larger of the cold and warm workload spreads, as MAD / median. */
  relativeMad: number;
  animationFrames: { refreshMs: number; raw: number[] };
}

function asMeasurement(data: unknown): NoiseMeasurement {
  const measurement = data as NoiseMeasurement;
  if (typeof measurement?.relativeMad !== 'number' || typeof measurement?.timer?.minStepMs !== 'number') {
    throw new Error('Noise file is missing relativeMad or timer.minStepMs');
  }
  if (typeof measurement.animationFrames?.refreshMs !== 'number' || !Array.isArray(measurement.animationFrames.raw)) {
    throw new Error('Noise file is missing animationFrames.refreshMs or animationFrames.raw');
  }
  return measurement;
}

export function noiseFloorFrom(relativeMad: number, timerStepMs: number, idleIntervals: readonly number[], refreshMs: number): NoiseFloor {
  const missed = missedFrames(idleIntervals, refreshMs);
  return {
    relative: FLOOR_STANDARD_DEVIATIONS * MAD_TO_SD * relativeMad,
    absoluteMs: 2 * timerStepMs,
    idleMissedPercent: idleIntervals.length ? (missed / (idleIntervals.length + missed)) * 100 : 0,
    refreshMs,
  };
}

export function floorFromNoiseFile(data: unknown): NoiseFloor {
  const measurement = asMeasurement(data);
  return noiseFloorFrom(measurement.relativeMad, measurement.timer.minStepMs, measurement.animationFrames.raw, measurement.animationFrames.refreshMs);
}

/**
 * The floor of one metric, in the metric's own unit, or null when the metric
 * has none (memory).
 * - ms: the relative floor times the larger of the two medians, and at least
 *   twice the timer step;
 * - % of missed rAF intervals: the larger of the empty page's share and two
 *   intervals of the path (`pathMs` long at the calibration's refresh).
 */
export function metricFloor(unit: 'ms' | '%' | 'bytes', floor: NoiseFloor, medians: readonly number[], pathMs: number | null): number | null {
  if (unit === 'ms') return Math.max(floor.relative * Math.max(...medians.map(Math.abs)), floor.absoluteMs);
  if (unit === '%' && pathMs) return Math.max(floor.idleMissedPercent, (200 * floor.refreshMs) / pathMs);
  return null;
}

/** What a session must share with its calibration for the floor to describe it. */
export interface CalibrationContext {
  powerSource: string;
  browserVersion: string;
  refreshMs: number;
}

/** Reasons a noise file cannot calibrate a session in `context`; empty when it can. */
export function calibrationProblems(data: unknown, context: CalibrationContext): string[] {
  try {
    asMeasurement(data);
  } catch (error) {
    return [(error as Error).message];
  }
  const record = data as {
    crossOriginIsolated?: boolean;
    animationFrames: { refreshMs: number };
    passport?: { power?: { source?: string }; browser?: { version?: string } };
  };
  const problems: string[] = [];
  if (record.crossOriginIsolated !== true) problems.push('calibration page was not cross-origin isolated');
  const power = record.passport?.power?.source ?? 'unknown';
  if (power !== context.powerSource) problems.push(`calibration ran on power source ${power}, this session on ${context.powerSource}`);
  const browser = record.passport?.browser?.version ?? 'unknown';
  if (browser !== context.browserVersion) problems.push(`calibration ran on browser ${browser}, this session on ${context.browserVersion}`);
  const refresh = record.animationFrames.refreshMs;
  if (Math.abs(refresh - context.refreshMs) > REFRESH_TOLERANCE * context.refreshMs) {
    problems.push(`calibration refresh interval ${refresh.toFixed(2)} ms, this session ${context.refreshMs.toFixed(2)} ms`);
  }
  return problems;
}
