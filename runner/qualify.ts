// A row counts only if every sample ran without errors and the scene was drawn.
// "Drawn" is checked by the pixel comparison with the Canvas 2D reference.

import { ZOOMED_VIEW } from '../harness/constants.ts';
import type { ScreenshotView } from '../harness/results.ts';
import { median } from '../harness/stats.ts';
import type { MotionCheck, SameCheck } from './motion-check.ts';
import { MAX_NODE_MISMATCH, MAX_OUTSIDE_CHANGED_PIXELS, PIXEL_DIFF } from './motion-check.ts';
import type { PixelDiff } from './pixel-diff.ts';
import type { SampleRecord } from './sample.ts';
import type { VerifiedOperation } from './verification.ts';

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
 * Pixel-check limits, from the numbers in METHODOLOGY.md ("Pixel check").
 * A block difference above `missingObjectBlockDiff` fails the row: one missing
 * object moves a block at least that much. A block difference above
 * `maxBlockDiff` but not above `missingObjectBlockDiff` is a fidelity note: the
 * row still qualifies, and the note is shown next to it. Where both limits are
 * equal, the view has a single limit.
 */
export interface PixelThreshold {
  /** No 16×16 block mean may differ from the reference by more than this in any channel without a note. */
  maxBlockDiff: number;
  /** Above this a block difference fails the row. */
  missingObjectBlockDiff: number;
  /** Ink pixels must be within this factor of the reference. */
  inkRatioMin: number;
  inkRatioMax: number;
}

export const PIXEL_THRESHOLD: PixelThreshold = { maxBlockDiff: 16, missingObjectBlockDiff: 16, inkRatioMin: 0.99, inkRatioMax: 1.01 };

/**
 * The zoomed view: the smallest block change one missing object produced there
 * was 31.1 (a thin stroke-only path on `paths`), the largest difference of a row
 * that draws every object 19.1 (Pixi on `paths`); see runner/probes/missing-object.ts.
 */
export const ZOOMED_MISSING_OBJECT_BLOCK_DIFF = 24;

export const PIXEL_THRESHOLDS: Record<ScreenshotView, PixelThreshold> = {
  initial: PIXEL_THRESHOLD,
  zoomed: { ...PIXEL_THRESHOLD, missingObjectBlockDiff: ZOOMED_MISSING_OBJECT_BLOCK_DIFF },
};

const VIEW_NAMES: Record<ScreenshotView, string> = { initial: 'initial view', zoomed: `zoomed view (${ZOOMED_VIEW.zoomFactor}×)` };

export interface Qualification {
  passed: boolean;
  failures: string[];
  /** Fidelity notes: differences that do not fail the row, with their numbers. */
  notes: string[];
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
  failures.push(...checkEndState(sample));
  return { passed: failures.length === 0, failures: [...new Set(failures)], notes: [] };
}

/**
 * The timed page itself: its screenshot at the end of the sample must show the
 * scene as loaded, as the reference draws it (runner/sample.ts, endState).
 * Samples recorded before this check existed have no endState and are not judged by it.
 */
export function checkEndState(sample: SampleRecord): string[] {
  const end = sample.endState;
  if (!end || sample.error) return [];
  const failures = end.errors.map((error) => `End of sample: ${error}`);
  if (!end.diff) {
    failures.push('End of sample: no screenshot comparison');
    return failures;
  }
  failures.push(...qualifyPixels(end.diff, false, [], 'initial', 'End of sample, initial view').failures);
  return failures;
}

/** Checks one pixel comparison. The reference itself passes when it drew any ink. */
export function qualifyPixels(diff: PixelDiff | null, isReference: boolean, screenshotErrors: string[], view: ScreenshotView = 'initial', label = VIEW_NAMES[view]): Qualification {
  const threshold = PIXEL_THRESHOLDS[view];
  const failures = [...screenshotErrors];
  const notes: string[] = [];
  if (!diff) {
    failures.push(`${label}: no pixel comparison`);
    return { passed: false, failures, notes };
  }
  if (isReference) {
    if (diff.referenceInkPixels === 0) failures.push(`${label}: reference drew nothing`);
    return { passed: failures.length === 0, failures, notes };
  }
  const largest = diff.maxBlockDiff.toFixed(1);
  if (diff.maxBlockDiff > threshold.missingObjectBlockDiff) {
    const share = (diff.blocksOver16 * 100).toFixed(3);
    failures.push(`${label}: a block differs by ${largest} (limit ${threshold.missingObjectBlockDiff}); ${share} % of blocks differ by more than 16`);
  } else if (diff.maxBlockDiff > threshold.maxBlockDiff) {
    notes.push(`${label}: largest block difference ${largest}, above ${threshold.maxBlockDiff}, within the missing-object limit ${threshold.missingObjectBlockDiff}`);
  }
  if (diff.inkRatio < threshold.inkRatioMin || diff.inkRatio > threshold.inkRatioMax) {
    failures.push(`${label}: ink ratio ${diff.inkRatio.toFixed(4)} outside ${threshold.inkRatioMin}–${threshold.inkRatioMax}`);
  }
  return { passed: failures.length === 0, failures, notes };
}

/**
 * Of the nodes an operation moved, at least this share must be checkable by
 * the motion check (enough informative pixels that no other node can touch);
 * otherwise the state cannot be verified and fails. Correct rows check 55 %
 * (`paths`, where large paths cover many others) to 100 % of the moved nodes.
 */
export const MIN_CHECKED_SHARE = 0.25;

export interface StateCheck {
  state: string;
  operation: VerifiedOperation;
  limits: ScreenshotView;
  diff: PixelDiff | null;
  motion: MotionCheck | null;
  same: SameCheck | null;
  sameAs: string | null;
  isReference: boolean;
  errors: string[];
}

/** Checks one verified state: the comparison with the reference, the motion check and the return check. Every reason names the state. */
export function qualifyState(check: StateCheck): Qualification {
  const label = check.limits === 'zoomed' && check.state !== 'zoomed' ? `${check.state} (magnified view)` : check.state === 'initial' || check.state === 'zoomed' ? VIEW_NAMES[check.limits] : check.state;
  const result = qualifyPixels(check.diff, check.isReference, check.errors.map((error) => `${check.state}: ${error}`), check.limits, label);
  const failures = [...result.failures];
  const motion = check.motion;
  if (motion) {
    if (motion.failedNodes.length) {
      const worst = (motion.worstNodeMismatch * 100).toFixed(0);
      failures.push(
        `${check.state}: ${motion.failedNodes.length} of ${motion.movedNodes} moved nodes are not drawn where the operation puts them ` +
          `(first: node ${motion.failedNodes[0]}; worst node ${worst} % of its checked pixels wrong, limit ${MAX_NODE_MISMATCH * 100} %)`,
      );
    }
    const needed = Math.max(1, Math.ceil(motion.movedNodes * MIN_CHECKED_SHARE));
    if (motion.checkedNodes < needed) {
      failures.push(`${check.state}: only ${motion.checkedNodes} of ${motion.movedNodes} moved nodes could be checked (need ${needed})`);
    }
    if (motion.outsideChangedPixels > MAX_OUTSIDE_CHANGED_PIXELS) {
      failures.push(`${check.state}: ${motion.outsideChangedPixels} pixels changed by more than ${PIXEL_DIFF} away from the moved nodes (largest difference ${motion.outsideMaxDiff})`);
    }
  }
  if (check.same && check.same.changedPixels > MAX_OUTSIDE_CHANGED_PIXELS) {
    failures.push(`${check.state}: ${check.same.changedPixels} pixels differ from ${check.sameAs} by more than ${PIXEL_DIFF} (largest ${check.same.maxDiff}); the return did not restore it`);
  }
  return { passed: failures.length === 0, failures, notes: result.notes };
}
