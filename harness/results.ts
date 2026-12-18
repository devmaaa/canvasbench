// Shapes of what the page returns to the runner. Raw samples are always kept.

import type { Backend, FenceKind } from '../adapters/contract.ts';
import type { Percentiles } from './stats.ts';
import type { GpuAdapterInfo, MemoryReading } from './instrument.ts';

export type Operation = 'panZoom' | 'pan' | 'zoom' | 'drag1' | 'drag100';

export const allOperations: readonly Operation[] = ['panZoom', 'pan', 'zoom', 'drag1', 'drag100'];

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
  /** syncMs + callbackMs. */
  cpuMs: number;
  /** From the start of load() to the fence after the first frame. Null when the fence kind is 'none'. */
  gpuCompleteMs: number | null;
  /** One more animation frame after that: the presented proxy. */
  presentedProxyMs: number;
}

export interface OperationResult {
  /** Per frame: synchronous mutation plus adapter rAF callbacks. */
  cpuMs: Percentiles;
  mutationMs: Percentiles;
  callbackMs: Percentiles;
  /** Differences between successive rAF timestamps. */
  intervalMs: Percentiles;
  frames: number;
  missedFrames: number;
  missedPercent: number;
  elapsedMs: number;
  raw: { cpu: number[]; mutation: number[]; callback: number[]; interval: number[] };
}

export interface EditResult {
  cpuMs: Percentiles;
  /** From the edit call to one frame after the fence (or after the first frame when there is no fence). */
  presentedProxyMs: Percentiles;
  raw: { cpu: number[]; presentedProxy: number[] };
}

export interface RunResult {
  load: LoadResult;
  operations: Partial<Record<Operation, OperationResult>>;
  edits: EditResult;
  memory: MemoryReading & { adapter: Record<string, number> };
  errors: string[];
}

export interface RunOptions {
  durationMs: number;
  dragDurationMs: number;
  editSamples: number;
  operations: Operation[];
}
