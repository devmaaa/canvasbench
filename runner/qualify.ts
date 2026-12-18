// A row counts only if every sample ran without errors and the scene was drawn.
// "Drawn" is checked by the pixel comparison with the Canvas 2D reference.

import type { PixelDiff } from './pixel-diff.ts';
import type { SampleRecord } from './sample.ts';

/**
 * Proposed pixel-check thresholds, from the numbers in METHODOLOGY.md ("Pixel
 * check"): rows that draw the scene correctly stay below a block difference of
 * 4 and an ink deviation of 0.6 %; a missing stroke scored 99.7.
 */
export const PIXEL_THRESHOLD = {
  /** No 16×16 block mean may differ from the reference by more than this in any channel. */
  maxBlockDiff: 16,
  /** Ink pixels must be within this factor of the reference. */
  inkRatioMin: 0.99,
  inkRatioMax: 1.01,
};

export interface Qualification {
  passed: boolean;
  failures: string[];
}

/** Checks one timing sample. */
export function qualifySample(sample: SampleRecord, expectedNodes: number): Qualification {
  const failures: string[] = [];
  if (sample.error) failures.push(sample.error);
  failures.push(...sample.pageErrors);
  if (sample.result) {
    failures.push(...sample.result.errors);
  } else if (!sample.error) {
    failures.push('No result');
  }
  if (sample.info) {
    if (sample.info.sceneNodes !== expectedNodes) {
      failures.push(`Scene has ${sample.info.sceneNodes} nodes, expected ${expectedNodes}`);
    }
    const adapterChunks = sample.info.scripts.filter((script) => /\/adapter-[^/]+\.js$/.test(script));
    const foreign = adapterChunks.filter((script) => !script.includes(`/adapter-${sample.participant}-`));
    if (foreign.length) {
      failures.push(`Page loaded other adapters: ${foreign.join(', ')}`);
    }
    if (!sample.info.crossOriginIsolated) {
      failures.push('Page was not cross-origin isolated');
    }
  }
  return { passed: failures.length === 0, failures: [...new Set(failures)] };
}

/** Checks one pixel comparison. The reference itself passes when it drew any ink. */
export function qualifyPixels(diff: PixelDiff | null, isReference: boolean, screenshotErrors: string[]): Qualification {
  const failures = [...screenshotErrors];
  if (!diff) {
    failures.push('No pixel comparison');
    return { passed: false, failures };
  }
  if (isReference) {
    if (diff.referenceInkPixels === 0) failures.push('Reference drew nothing');
    return { passed: failures.length === 0, failures };
  }
  if (diff.maxBlockDiff > PIXEL_THRESHOLD.maxBlockDiff) {
    const share = (diff.blocksOver16 * 100).toFixed(3);
    failures.push(`a block differs by ${diff.maxBlockDiff.toFixed(1)} (limit ${PIXEL_THRESHOLD.maxBlockDiff}); ${share} % of blocks differ by more than 16`);
  }
  if (diff.inkRatio < PIXEL_THRESHOLD.inkRatioMin || diff.inkRatio > PIXEL_THRESHOLD.inkRatioMax) {
    failures.push(`Ink ratio ${diff.inkRatio.toFixed(4)} outside ${PIXEL_THRESHOLD.inkRatioMin}–${PIXEL_THRESHOLD.inkRatioMax}`);
  }
  return { passed: failures.length === 0, failures };
}
