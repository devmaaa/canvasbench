// Statistics used inside a run (percentiles of per-frame samples) and across
// runs (median and median absolute deviation). Shared by the page and the runner.

export interface Percentiles {
  p50: number;
  p95: number;
  p99: number;
  min: number;
  max: number;
  count: number;
}

export interface AcrossRuns {
  median: number;
  /** Median absolute deviation from the median, unscaled. */
  mad: number;
  min: number;
  max: number;
  runs: number;
  values: number[];
}

function sorted(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/**
 * Nearest-rank percentile: the smallest sample such that at least p of all
 * samples are less than or equal to it. Always returns an observed sample.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    return Number.NaN;
  }
  const ordered = sorted(values);
  const rank = Math.ceil(p * ordered.length);
  const index = Math.min(ordered.length - 1, Math.max(0, rank - 1));
  return ordered[index];
}

export function percentiles(values: readonly number[]): Percentiles {
  if (values.length === 0) {
    return { p50: Number.NaN, p95: Number.NaN, p99: Number.NaN, min: Number.NaN, max: Number.NaN, count: 0 };
  }
  const ordered = sorted(values);
  return {
    p50: percentile(ordered, 0.5),
    p95: percentile(ordered, 0.95),
    p99: percentile(ordered, 0.99),
    min: ordered[0],
    max: ordered[ordered.length - 1],
    count: ordered.length,
  };
}

/** Median; with an even count, the mean of the two middle samples. */
export function median(values: readonly number[]): number {
  if (values.length === 0) {
    return Number.NaN;
  }
  const ordered = sorted(values);
  const middle = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 1) {
    return ordered[middle];
  }
  return (ordered[middle - 1] + ordered[middle]) / 2;
}

/** Median absolute deviation from the median. Not scaled to a standard deviation. */
export function mad(values: readonly number[]): number {
  if (values.length === 0) {
    return Number.NaN;
  }
  const center = median(values);
  return median(values.map((value) => Math.abs(value - center)));
}

export function acrossRuns(values: readonly number[]): AcrossRuns {
  return {
    median: median(values),
    mad: mad(values),
    min: values.length ? Math.min(...values) : Number.NaN,
    max: values.length ? Math.max(...values) : Number.NaN,
    runs: values.length,
    values: [...values],
  };
}

/**
 * Missed rAF intervals: an interval between successive requestAnimationFrame
 * timestamps of k refresh periods counts k - 1. This is a scheduling proxy, not
 * a count of frames that failed to reach the display (no compositor telemetry).
 */
export function missedFrames(intervals: readonly number[], refreshMs: number): number {
  let missed = 0;
  for (const interval of intervals) {
    missed += Math.max(0, Math.round(interval / refreshMs) - 1);
  }
  return missed;
}
