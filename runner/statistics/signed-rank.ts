// The Wilcoxon signed-rank statistic for paired differences: its exact null
// distribution, the Hodges–Lehmann estimate of the shift (median of the Walsh
// averages) and the distribution-free confidence interval that goes with it.
// METHODOLOGY.md ("Statistics across runs") explains why this test fits the
// run design; keep the two in step.

/** The smallest confidence level an interval must reach to be reported. */
export const MINIMUM_CONFIDENCE = 0.95;

/**
 * counts[t] = number of subsets of {1, …, n} whose sum is t, for t = 0 … n(n+1)/2.
 * Under "no difference" every sign pattern of the n ranks is equally likely,
 * so P(W+ = t) = counts[t] / 2^n. Exact for any n; no normal approximation.
 */
export function signedRankCounts(pairs: number): number[] {
  if (!Number.isInteger(pairs) || pairs < 0) throw new Error(`Number of pairs must be a whole number, got ${pairs}`);
  const maximum = (pairs * (pairs + 1)) / 2;
  const counts = new Array<number>(maximum + 1).fill(0);
  counts[0] = 1;
  for (let rank = 1; rank <= pairs; rank++) {
    // Walk downwards so that each rank is used at most once.
    for (let total = (rank * (rank + 1)) / 2; total >= rank; total--) {
      counts[total] += counts[total - rank];
    }
  }
  return counts;
}

/** P(W+ ≤ t) under "no difference". */
export function signedRankCdf(pairs: number, t: number): number {
  if (t < 0) return 0;
  const counts = signedRankCounts(pairs);
  let below = 0;
  for (let total = 0; total <= Math.min(t, counts.length - 1); total++) below += counts[total];
  return below / 2 ** pairs;
}

export interface IntervalRank {
  /**
   * 1-based rank among the sorted Walsh averages: the interval is
   * [W(k), W(M + 1 − k)] with M = n(n+1)/2.
   */
  k: number;
  /** Exact confidence level: 1 − 2 P(W+ ≤ k − 1). */
  level: number;
}

/**
 * The interval with the smallest exact level that is still at least
 * `minimum`. Null when even the widest interval (from the smallest to the
 * largest Walsh average) stays below it: that is the case for fewer than 6 pairs
 * at 95 %.
 */
export function intervalRank(pairs: number, minimum = MINIMUM_CONFIDENCE): IntervalRank | null {
  if (pairs < 1) return null;
  const counts = signedRankCounts(pairs);
  const total = 2 ** pairs;
  let best: IntervalRank | null = null;
  let below = 0;
  // k − 1 = number of Walsh averages cut from each end.
  for (let k = 1; k <= counts.length; k++) {
    below += counts[k - 1];
    const level = 1 - (2 * below) / total;
    if (level < minimum) break;
    best = { k, level };
  }
  return best;
}

/** Every (d_i + d_j) / 2 with i ≤ j, sorted. */
export function walshAverages(differences: readonly number[]): number[] {
  const averages: number[] = [];
  for (let i = 0; i < differences.length; i++) {
    for (let j = i; j < differences.length; j++) averages.push((differences[i] + differences[j]) / 2);
  }
  return averages.sort((a, b) => a - b);
}

function middle(ordered: readonly number[]): number {
  const half = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 1 ? ordered[half] : (ordered[half - 1] + ordered[half]) / 2;
}

export interface ShiftEstimate {
  pairs: number;
  /** Hodges–Lehmann estimate: median of the Walsh averages. */
  estimate: number;
  /** Null when the number of pairs supports no interval at the minimum level. */
  interval: { low: number; high: number; level: number } | null;
}

/** Hodges–Lehmann estimate and signed-rank confidence interval of the centre of `differences`. */
export function estimateShift(differences: readonly number[], minimum = MINIMUM_CONFIDENCE): ShiftEstimate {
  if (differences.length === 0) throw new Error('No paired differences');
  const averages = walshAverages(differences);
  const rank = intervalRank(differences.length, minimum);
  return {
    pairs: differences.length,
    estimate: middle(averages),
    interval: rank ? { low: averages[rank.k - 1], high: averages[averages.length - rank.k], level: rank.level } : null,
  };
}

/** The smallest number of pairs that supports an interval at `minimum`. */
export function minimumPairs(minimum = MINIMUM_CONFIDENCE): number {
  for (let pairs = 1; pairs < 64; pairs++) if (intervalRank(pairs, minimum)) return pairs;
  throw new Error(`No interval at ${minimum} below 64 pairs`);
}
