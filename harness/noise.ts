// Page-side measurements for `npm run noise`. They use no adapter.

import { nextFrame } from './instrument.ts';

/**
 * The smallest non-zero step performance.now() takes in this page. Chrome
 * coarsens the clock (and adds jitter) unless the page is cross-origin isolated.
 */
export function timerResolution(samples = 200_000): { minStepMs: number; medianStepMs: number; steps: number } {
  const steps: number[] = [];
  let previous = performance.now();
  for (let i = 0; i < samples && steps.length < 2000; i++) {
    const now = performance.now();
    if (now !== previous) {
      steps.push(now - previous);
      previous = now;
    }
  }
  steps.sort((a, b) => a - b);
  return { minStepMs: steps[0] ?? Number.NaN, medianStepMs: steps[Math.floor(steps.length / 2)] ?? Number.NaN, steps: steps.length };
}

/** rAF timestamp differences on a page that draws nothing. */
export async function animationFrameIntervals(frames = 300): Promise<number[]> {
  const intervals: number[] = [];
  let previous = await nextFrame();
  for (let i = 0; i < frames; i++) {
    const now = await nextFrame();
    intervals.push(now - previous);
    previous = now;
  }
  return intervals;
}

/**
 * A fixed, deterministic CPU task: fill an array from a xorshift stream, sort
 * it and sum it. The checksum is returned so the work cannot be optimised away.
 */
export function workload(): { ms: number; checksum: number } {
  const begin = performance.now();
  const values = new Float64Array(400_000);
  let state = 0x9e3779b9;
  for (let i = 0; i < values.length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    values[i] = (state >>> 0) / 4294967296;
  }
  values.sort();
  let checksum = 0;
  for (let i = 0; i < values.length; i += 97) {
    checksum += values[i];
  }
  return { ms: performance.now() - begin, checksum };
}

/** The first (cold) workload on a fresh page, then repeated warm ones. */
export function workloadSeries(repeats = 7): { coldMs: number; warmMs: number[]; checksum: number } {
  const cold = workload();
  const warmMs: number[] = [];
  for (let i = 0; i < repeats; i++) {
    warmMs.push(workload().ms);
  }
  return { coldMs: cold.ms, warmMs, checksum: cold.checksum };
}
