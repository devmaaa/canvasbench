// Shapes of what the page returns to the runner. Raw samples are always kept.

import type { Backend, FenceKind } from '../adapters/contract.ts';
import type { Percentiles } from './stats.ts';
import type { GpuAdapterInfo, MemoryReading } from './instrument.ts';
import type { Canvas2dDescription } from './fence.ts';

export type Operation = 'panZoom' | 'pan' | 'zoom' | 'drag1' | 'drag100';

export const allOperations: readonly Operation[] = ['panZoom', 'pan', 'zoom', 'drag1', 'drag100'];

/**
 * Pixel-check limit classes (runner/qualify.ts): 'initial' for states shown at
 * the scene's initial zoom, 'zoomed' for states shown magnified, such as the 4×
 * view on a fixed region (constants.ts, ZOOMED_VIEW).
 */
export type ScreenshotView = 'initial' | 'zoomed';

/**
 * The two pixel-check states of the loaded scene. Operation verification adds
 * further states after them (runner/verification.ts, verificationStates); a
 * pixel record's `view` holds the state name.
 */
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

/**
 * Which way a change was finished (harness/work.ts):
 * - callbacks: the change scheduled adapter requestAnimationFrame callbacks; the
 *   harness waited for them and fenced right after they returned, in the same frame;
 * - synchronous: the change scheduled none; the harness fenced right after it.
 */
export type WorkCase = 'callbacks' | 'synchronous';

/** One change (a load, a motion frame or an edit), measured to the end of the fence. */
export interface WorkSample {
  case: WorkCase;
  /**
   * Work time. callbacks: mutationMs plus the time from the start of the first
   * tracked callback to the end of the fence. synchronous: from the start of the
   * change to the end of the fence. Idle waiting for the frame is not included.
   * Null when the fence kind is 'none'.
   */
  workMs: number | null;
  /** The change call itself (load, setCamera, drag or edit), awaited if it is async. */
  mutationMs: number;
  /** Tracked callbacks: those the change scheduled, and those they scheduled. */
  callbacksMs: number;
  /** The fence call alone. Null when the fence kind is 'none'. */
  fenceWaitMs: number | null;
  /** mutationMs plus every adapter callback that ran before the fence, tracked or not. */
  mainThreadMs: number;
  /** From the start of the change to the end of the fence, idle frame waiting included (frame-quantised). Null for 'none'. */
  elapsedMs: number | null;
  /** Animation frames waited for tracked callbacks; 0 in the synchronous case. */
  callbackFrames: number;
}

/** Many changes of one kind. Raw per-change values are in `samples`. */
export interface WorkSeries {
  /** Null when the fence kind is 'none'. */
  workMs: Percentiles | null;
  fenceWaitMs: Percentiles | null;
  mainThreadMs: Percentiles;
  /** How many changes were finished each way. */
  cases: Record<WorkCase, number>;
  samples: WorkSample[];
}

export interface LoadResult {
  /** The load() call itself, including awaiting it if it is async. */
  syncMs: number;
  /** Adapter requestAnimationFrame callbacks that ran before the fence. */
  callbackMs: number;
  /** syncMs + callbackMs: main-thread time. */
  mainThreadMs: number;
  /** Load work time and its parts, measured like every other change (harness/work.ts). */
  work: WorkSample;
  /** From the start of load() to one animation frame after the end of the fence: the presented proxy. */
  presentedProxyMs: number;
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
  /**
   * A separate block of fenced frames, never mixed into the free-running values
   * above. Null when no fenced frames were requested.
   */
  work: WorkSeries | null;
}

/** What the completion signal costs on its own, and what it reads. */
export interface FenceReport {
  kind: FenceKind;
  /** Idle fences (nothing new drawn) right after load, and at the end of the sample. Empty for 'none'. */
  idleMs: { afterLoad: number[]; atEnd: number[] };
  /** Every 2D context the page created at the end of the sample, and which ones the readback fence read. */
  canvas2d: Canvas2dDescription[];
}

/** What runLoad() returns: the first phase of a sample. */
export interface LoadPhaseResult {
  load: LoadResult;
  errors: string[];
}

/** What runBlocks() returns: the motion blocks and the edits. */
export interface BlocksResult {
  operations: Partial<Record<Operation, OperationResult>>;
  edits: WorkSeries;
  fence: FenceReport;
  adapterMemory: Record<string, number>;
  /** WebGL contexts the page itself asked to lose (WEBGL_lose_context); not errors, see harness/instrument.ts. */
  deliberateContextLosses: number;
  errors: string[];
}

export interface SampleMemory extends MemoryReading {
  /** JS heap in use after load, read after a forced garbage collection. jsHeapBytes is the same at the end of the sample. */
  jsHeapAfterLoadBytes: number | null;
  /** Participant-specific numbers from Adapter.memory(), at the end of the sample. */
  adapter: Record<string, number>;
}

/** One sample's result, assembled by the runner from the phases (runner/sample.ts). */
export interface RunResult {
  load: LoadResult;
  operations: Partial<Record<Operation, OperationResult>>;
  /** Single committed edits, each measured as a change. */
  edits: WorkSeries;
  fence: FenceReport;
  memory: SampleMemory;
  /** WebGL contexts the page itself asked to lose (WEBGL_lose_context); not errors, see harness/instrument.ts. */
  deliberateContextLosses: number;
  /** Page errors seen by the harness, including lost GPU or canvas contexts ("Context lost: …"). */
  errors: string[];
}

export interface RunOptions {
  durationMs: number;
  dragDurationMs: number;
  editSamples: number;
  operations: Operation[];
  /** Fenced frames per motion operation, in a block of their own. 0 turns them off. */
  fencedFrames: number;
}
