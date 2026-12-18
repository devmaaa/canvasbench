// Shapes of what the page returns to the runner. Raw samples are always kept.

import type { Backend, FenceKind } from '../adapters/contract.ts';
import type { Percentiles } from './stats.ts';
import type { GpuAdapterInfo, MemoryReading } from './instrument.ts';
import type { Canvas2dDescription } from './fence.ts';

export type Operation = 'panZoom' | 'pan' | 'zoom' | 'drag1' | 'drag100';

export const allOperations: readonly Operation[] = ['panZoom', 'pan', 'zoom', 'drag1', 'drag100'];

/** Pixel-check views: the initial camera, and 4× zoom on a fixed region (constants.ts, ZOOMED_VIEW). */
export type ScreenshotView = 'initial' | 'zoomed';

export const screenshotViews: readonly ScreenshotView[] = ['initial', 'zoomed'];

export interface StartInfo {
  participant: string;
  backend: Backend;
  fenceKind: FenceKind;
  sceneNodes: number;
  /** Median rAF interval over 15 frames before load, in ms. */
  refreshMs: number;
  devicePixelRatio: number;
  viewport: { width: number; height: number };
  crossOriginIsolated: boolean;
  gpuAdapters: GpuAdapterInfo[];
  webglRenderers: { renderer: string; version: string }[];
  /** URLs of the JavaScript files this page loaded, to prove only one library was loaded. */
  scripts: string[];
}

export interface LoadResult {
  /** The load() call itself, including awaiting it if it is async. */
  syncMs: number;
  /** Adapter requestAnimationFrame callbacks until the first frame. */
  callbackMs: number;
  /** syncMs + callbackMs: main-thread time. */
  mainThreadMs: number;
  /** Load complete: from the start of load() to the end of the fence after the first frame. Null when the fence kind is 'none'. */
  completeMs: number | null;
  /** One more animation frame after that: the presented proxy. */
  presentedProxyMs: number;
}

/**
 * A separate block of fenced frames. Each frame: start timer, mutation, wait
 * for the adapter's frame, fence, stop timer. Never mixed into the unfenced statistics.
 */
export interface CompletedFrames {
  /** Per frame: from the mutation to the end of the fence. */
  completedMs: Percentiles;
  /** Per frame: the fence alone. */
  fenceMs: Percentiles;
  /** Per frame: mutation plus adapter rAF callbacks, inside the fenced block. */
  mainThreadMs: Percentiles;
  /**
   * Per frame: end of the fence minus the rAF timestamp of the adapter's frame.
   * completedMs includes the wait from the mutation to that frame, which makes it
   * frame-quantised when the work fits in one frame; this value is not. The rAF
   * timestamp is the frame's start time, which can precede the mutation when the
   * main thread is late, so on overloaded frames this can exceed completedMs.
   * Kept in the sample files only; not in the summary.
   */
  afterFrameStartMs: Percentiles;
  frames: number;
  raw: { completed: number[]; fence: number[]; mainThread: number[]; afterFrameStart: number[] };
}

export interface OperationResult {
  /** Per frame: synchronous mutation plus adapter rAF callbacks. */
  mainThreadMs: Percentiles;
  mutationMs: Percentiles;
  callbackMs: Percentiles;
  /** Differences between successive rAF timestamps. */
  intervalMs: Percentiles;
  frames: number;
  missedFrames: number;
  missedPercent: number;
  elapsedMs: number;
  raw: { mainThread: number[]; mutation: number[]; callback: number[]; interval: number[] };
  /** Null when the fence kind is 'none' or no fenced frames were requested. */
  completed: CompletedFrames | null;
}

export interface EditResult {
  mainThreadMs: Percentiles;
  /** From the edit call to the end of the fence after the next frame. Null when the fence kind is 'none'. */
  completedMs: Percentiles | null;
  /**
   * One frame after that. Frame-quantised (about two frame intervals for every
   * participant), so it is kept here but not shown in the summary.
   */
  presentedProxyMs: Percentiles;
  raw: { mainThread: number[]; completed: number[]; presentedProxy: number[] };
}

/** What the completion signal costs on its own, and what it reads. */
export interface FenceReport {
  kind: FenceKind;
  /** Idle fences (nothing new drawn) right after load, and at the end of the sample. Empty for 'none'. */
  idleMs: { afterLoad: number[]; atEnd: number[] };
  /** Every 2D context the page created at the end of the sample, and which ones the readback fence read. */
  canvas2d: Canvas2dDescription[];
}

export interface RunResult {
  load: LoadResult;
  operations: Partial<Record<Operation, OperationResult>>;
  edits: EditResult;
  fence: FenceReport;
  memory: MemoryReading & { adapter: Record<string, number> };
  errors: string[];
}

export interface RunOptions {
  durationMs: number;
  dragDurationMs: number;
  editSamples: number;
  operations: Operation[];
  /** Fenced frames per motion operation, in a block of their own. 0 turns them off. */
  completedFrames: number;
}
