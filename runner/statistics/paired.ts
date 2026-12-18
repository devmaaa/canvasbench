// Paired comparison of two rows on one metric. The samples of one run index
// were measured next to each other in time, so each run gives one difference
// candidate − reference. The difference is summarised by its Hodges–Lehmann
// estimate and signed-rank confidence interval (signed-rank.ts).

import { estimateShift, MINIMUM_CONFIDENCE, type ShiftEstimate } from './signed-rank.ts';

export interface PairedDifferences {
  /** Run indices present in both rows, ascending. */
  runs: number[];
  /** candidate − reference for each of those runs. */
  differences: number[];
}

/** Pairs two rows' values by run index; runs missing from either row are left out. */
export function pairByRun(candidate: Record<string, number>, reference: Record<string, number>): PairedDifferences {
  const runs = Object.keys(candidate)
    .filter((run) => run in reference)
    .map(Number)
    .sort((a, b) => a - b);
  return { runs, differences: runs.map((run) => candidate[run] - reference[run]) };
}

/**
 * A difference is resolved when its interval exists, excludes zero, and its
 * estimate is larger than the metric's floor. Without an interval (too few
 * pairs) or without a floor it is never resolved.
 */
export function isResolved(shift: ShiftEstimate, floor: number | null): boolean {
  if (!shift.interval || floor === null) return false;
  const excludesZero = shift.interval.low > 0 || shift.interval.high < 0;
  return excludesZero && Math.abs(shift.estimate) > floor;
}

/** Estimate, interval and the resolved decision for one pair of rows. */
export function comparePaired(differences: readonly number[], floor: number | null, minimum = MINIMUM_CONFIDENCE): ShiftEstimate & { resolved: boolean } {
  const shift = estimateShift(differences, minimum);
  return { ...shift, resolved: isResolved(shift, floor) };
}
