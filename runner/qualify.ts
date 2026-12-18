// A row counts only if every sample ran without errors and the scene was drawn.
// "Drawn" is checked by the pixel comparison with the Canvas 2D reference.

import type { ScreenshotView } from '../harness/results.ts';
import { median } from '../harness/stats.ts';
import type { PixelDiff } from './pixel-diff.ts';
import type { SampleRecord } from './sample.ts';

/**
 * The canvas2d-readback fence is only meaningful while the canvas is
 * rasterised on the GPU. An idle 1×1 readback (nothing new drawn) is a round
 * trip to Chrome's GPU process on that path and a plain memory copy on a CPU
 * canvas. The limit sits between the two; METHODOLOGY.md ("Is the canvas still
 * on the GPU?") gives the measurements it comes from.
 */
export const READBACK_GPU_PATH_MIN_IDLE_MS = 0.05;

/** Failures when a readback-fenced sample has no evidence that its canvases stayed GPU-rasterised. */
export function checkReadbackPath(sample: SampleRecord): string[] {
  const fence = sample.result?.fence;
  if (!fence || fence.kind !== 'canvas2d-readback') return [];
  const failures: string[] = [];
  if (!fence.canvas2d.some((canvas) => canvas.fenced)) failures.push('Readback fence read no canvas');
  for (const [moment, idle] of [['after load', fence.idleMs.afterLoad], ['at the end', fence.idleMs.atEnd]] as const) {
    if (idle.length === 0) {
      failures.push(`No idle readback measured ${moment}`);
      continue;
    }
    const value = median(idle);
    if (value < READBACK_GPU_PATH_MIN_IDLE_MS) {
      failures.push(
        `Canvas left the GPU raster path ${moment}: idle readback median ${value.toFixed(3)} ms, GPU path needs at least ${READBACK_GPU_PATH_MIN_IDLE_MS} ms`,
      );
    }
  }
  return failures;
}

/**
 * Proposed pixel-check thresholds, from the numbers in METHODOLOGY.md ("Pixel
 * check"): rows that draw the scene correctly stay below a block difference of
 * 4 and an ink deviation of 0.6 %; a missing stroke scored 99.7.
 */
export interface PixelThreshold {
  /** No 16×16 block mean may differ from the reference by more than this in any channel. */
  maxBlockDiff: number;
  /** Ink pixels must be within this factor of the reference. */
  inkRatioMin: number;
  inkRatioMax: number;
}

export const PIXEL_THRESHOLD: PixelThreshold = { maxBlockDiff: 16, inkRatioMin: 0.99, inkRatioMax: 1.01 };

/** Per view. The zoomed view uses the same limits; METHODOLOGY.md gives the numbers measured for it. */
export const PIXEL_THRESHOLDS: Record<ScreenshotView, PixelThreshold> = { initial: PIXEL_THRESHOLD, zoomed: PIXEL_THRESHOLD };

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
  failures.push(...checkReadbackPath(sample));
  return { passed: failures.length === 0, failures: [...new Set(failures)] };
}

/** Checks one pixel comparison. The reference itself passes when it drew any ink. */
export function qualifyPixels(diff: PixelDiff | null, isReference: boolean, screenshotErrors: string[], view: ScreenshotView = 'initial'): Qualification {
  const threshold = PIXEL_THRESHOLDS[view];
  const failures = [...screenshotErrors];
  if (!diff) {
    failures.push('No pixel comparison');
    return { passed: false, failures };
  }
  if (isReference) {
    if (diff.referenceInkPixels === 0) failures.push('Reference drew nothing');
    return { passed: failures.length === 0, failures };
  }
  if (diff.maxBlockDiff > threshold.maxBlockDiff) {
    const share = (diff.blocksOver16 * 100).toFixed(3);
    failures.push(`${view} view: a block differs by ${diff.maxBlockDiff.toFixed(1)} (limit ${threshold.maxBlockDiff}); ${share} % of blocks differ by more than 16`);
  }
  if (diff.inkRatio < threshold.inkRatioMin || diff.inkRatio > threshold.inkRatioMax) {
    failures.push(`${view} view: ink ratio ${diff.inkRatio.toFixed(4)} outside ${threshold.inkRatioMin}–${threshold.inkRatioMax}`);
  }
  return { passed: failures.length === 0, failures };
}
