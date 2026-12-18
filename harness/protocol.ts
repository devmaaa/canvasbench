// The measurement protocol, run inside the page. Per fresh browser context:
// start(), then runLoad() and runBlocks(). The runner forces a garbage
// collection and reads the JS heap between and after them (runner/sample.ts).

import type { Adapter, Backend } from '../adapters/contract.ts';
import { registry } from '../adapters/registry.ts';
import { controls } from '../adapters/controls/registry.ts';
import type { Camera, Scene } from '../scenes/types.ts';
import { callbackTime, freezeCallbacks, nextFrame, observed, resetCallbacks } from './instrument.ts';
import { checkFenceTargets, describeCanvas2d, fence, idleFenceCost } from './fence.ts';
import { median, missedFrames, percentiles } from './stats.ts';
import { BACKGROUND, VIEWPORT } from './constants.ts';
import type { BlocksResult, LoadPhaseResult, LoadResult, Operation, OperationResult, RunOptions, StartInfo, WorkSample, WorkSeries } from './results.ts';
import { measureWork, summariseWork } from './work.ts';

/** The combined and isolated camera paths complete one sine period in this time. */
const PATH_PERIOD_MS = 5000;

let adapter: Adapter | null = null;
let scene: Scene | null = null;
let refreshMs = 16.667;

export function requireStarted(): { adapter: Adapter; scene: Scene } {
  if (!adapter || !scene) {
    throw new Error('start() has not completed');
  }
  return { adapter, scene };
}

async function measureRefresh(): Promise<number> {
  const stamps: number[] = [];
  for (let i = 0; i < 15; i++) {
    stamps.push(await nextFrame());
  }
  return median(stamps.slice(1).map((stamp, i) => stamp - stamps[i]));
}

function describeWebGl(): { renderer: string; version: string }[] {
  return observed.webglContexts.map((gl) => {
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return { renderer: String(renderer), version: String(gl.getParameter(gl.VERSION)) };
  });
}

function loadedScripts(): string[] {
  return performance
    .getEntriesByType('resource')
    .map((entry) => new URL(entry.name).pathname)
    .filter((path) => path.endsWith('.js'));
}

/**
 * Fetches and parses the scene, then creates the adapter. Neither is timed:
 * module loading and renderer initialisation are outside every metric.
 */
export async function start(participant: string, backend: Backend, sceneName: string): Promise<StartInfo> {
  const response = await fetch(`/scenes/${sceneName}.json`);
  if (!response.ok) {
    throw new Error(`Scene ${sceneName}: HTTP ${response.status}`);
  }
  scene = (await response.json()) as Scene;

  const container = document.querySelector<HTMLElement>('#stage');
  if (!container) {
    throw new Error('#stage element missing');
  }
  // Controls (adapters/controls) are never participants, but `npm run controls` loads them by name.
  const entry = registry[participant] ?? controls[participant];
  if (!entry) {
    throw new Error(`Unknown participant ${participant}`);
  }
  const module = await entry.load();
  adapter = await module.create({
    backend,
    container,
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    pixelRatio: devicePixelRatio,
    background: BACKGROUND,
  });
  checkFenceTargets(adapter.fenceKind);
  refreshMs = await measureRefresh();
  await fence(adapter.fenceKind);
  resetCallbacks();

  return {
    participant,
    backend,
    fenceKind: adapter.fenceKind,
    sceneNodes: scene.nodes.length,
    refreshMs,
    devicePixelRatio,
    viewport: { width: innerWidth, height: innerHeight },
    crossOriginIsolated,
    gpuAdapters: observed.gpuAdapters,
    webglRenderers: describeWebGl(),
    scripts: loadedScripts(),
  };
}

async function measureLoad(target: Adapter, data: Scene): Promise<LoadResult> {
  await nextFrame();
  const { sample, begin } = await measureWork(() => target.load(data), target.fenceKind);
  await nextFrame();
  const presentedProxyMs = performance.now() - begin;
  const callbackMs = sample.mainThreadMs - sample.mutationMs;
  return { syncMs: sample.mutationMs, callbackMs, mainThreadMs: sample.mainThreadMs, work: sample, presentedProxyMs };
}

function cameraAt(operation: Operation, base: Camera, phase: number): Camera {
  const panned = { x: (Math.sin(phase) * 60) / base.zoom, y: (Math.cos(phase) * 40) / base.zoom };
  const zoom = base.zoom * (1.1 + 0.1 * Math.sin(phase));
  if (operation === 'panZoom') return { ...base, ...panned, zoom };
  if (operation === 'pan') return { ...base, ...panned };
  return { ...base, zoom };
}

function dragCountOf(operation: Operation): number {
  return operation === 'drag100' ? 100 : operation === 'drag1' ? 1 : 0;
}

/** Applies the operation's mutation for path phase `phase` (radians). */
function mutate(target: Adapter, data: Scene, operation: Operation, phase: number): void {
  const dragCount = dragCountOf(operation);
  if (dragCount > 0) {
    target.drag(dragCount, (Math.sin(phase) * 12) / data.camera.zoom);
  } else {
    target.setCamera(cameraAt(operation, data.camera, phase));
  }
}

/** Camera reset, selection set, two frames, fence: every block starts from the same state. */
async function freshStart(target: Adapter, data: Scene, operation: Operation): Promise<void> {
  target.setCamera(data.camera);
  target.select(dragCountOf(operation));
  await nextFrame();
  await nextFrame();
  await fence(target.fenceKind);
}

async function measureOperation(target: Adapter, data: Scene, operation: Operation, durationMs: number): Promise<OperationResult> {
  await freshStart(target, data, operation);
  const mainThread: number[] = [];
  const mutation: number[] = [];
  const callback: number[] = [];
  const interval: number[] = [];
  let previousFrame = await nextFrame();
  const origin = performance.now();
  while (performance.now() - origin < durationMs) {
    const phase = ((performance.now() - origin) / PATH_PERIOD_MS) * 2 * Math.PI;
    resetCallbacks();
    const begin = performance.now();
    mutate(target, data, operation, phase);
    const mutationMs = performance.now() - begin;
    const frame = await nextFrame();
    const callbackMs = callbackTime();
    mutation.push(mutationMs);
    callback.push(callbackMs);
    mainThread.push(mutationMs + callbackMs);
    interval.push(frame - previousFrame);
    previousFrame = frame;
  }
  // These frames are deliberately not fenced one by one (see measureWorkFrames);
  // this fence only keeps the next measurement from inheriting queued work.
  await fence(target.fenceKind);
  const elapsedMs = performance.now() - origin;
  const missed = missedFrames(interval, refreshMs);
  return {
    mainThreadMs: percentiles(mainThread),
    mutationMs: percentiles(mutation),
    callbackMs: percentiles(callback),
    intervalMs: percentiles(interval),
    frames: mainThread.length,
    missedFrames: missed,
    missedPercent: (missed / (mainThread.length + missed)) * 100,
    elapsedMs,
    raw: { mainThread, mutation, callback, interval },
    work: null,
  };
}

/**
 * Measures `count` changes one after another, never overlapping: each starts
 * after the previous fence completed. A change that ended inside a frame (the
 * callbacks case) is followed directly by the next. After a synchronous change
 * the harness waits for the next frame first, so the browser presents every
 * frame and the next change does not draw into the same unpresented canvas.
 */
async function measureChanges(target: Adapter, count: number, change: (index: number) => void): Promise<WorkSeries> {
  const samples: WorkSample[] = [];
  let insideFrame = false;
  for (let i = 0; i < count; i++) {
    if (!insideFrame) await nextFrame();
    const { sample } = await measureWork(() => change(i), target.fenceKind);
    samples.push(sample);
    insideFrame = sample.case === 'callbacks';
  }
  return summariseWork(samples);
}

/**
 * The same operation as a block of `frames` fenced frames, for work time. The
 * path phase advances by frame count, not by time, so the block visits the same
 * path positions as the unfenced run of `durationMs` however long each frame takes.
 */
async function measureWorkFrames(target: Adapter, data: Scene, operation: Operation, durationMs: number, frames: number): Promise<WorkSeries | null> {
  if (frames <= 0) return null;
  await freshStart(target, data, operation);
  return measureChanges(target, frames, (i) => mutate(target, data, operation, ((i / frames) * (durationMs / PATH_PERIOD_MS)) * 2 * Math.PI));
}

/**
 * Applies a change outside every timer and settles it the way a timed change
 * is settled (measureWork), so the next block starts from a finished frame.
 */
async function settle(target: Adapter, change: () => void): Promise<void> {
  await measureWork(change, target.fenceKind);
}

/** Puts the dragged nodes back at their scene positions, so the next block starts from the scene as loaded. */
async function restoreDrag(target: Adapter, operation: Operation): Promise<void> {
  const count = dragCountOf(operation);
  if (count > 0) await settle(target, () => target.drag(count, 0));
}

async function measureEdits(target: Adapter, data: Scene, samples: number): Promise<WorkSeries> {
  target.select(0);
  target.setCamera(data.camera);
  await nextFrame();
  await nextFrame();
  await fence(target.fenceKind);
  const firstX = data.nodes[0].x;
  // Alternate between two positions so every edit changes the scene.
  const series = await measureChanges(target, samples, (i) => target.edit(0, editX(firstX, i)));
  await settle(target, () => target.edit(0, firstX));
  return series;
}

/** The x position of edit `index`: the two positions alternate, so every edit changes the scene. */
export function editX(firstX: number, index: number): number {
  return firstX + (index % 2 ? 1 : 2);
}

let idleAfterLoad: number[] = [];

/** Load, then the idle fence cost after it. The runner reads the heap after this phase. */
export async function runLoad(): Promise<LoadPhaseResult> {
  const { adapter: target, scene: data } = requireStarted();
  const load = await measureLoad(target, data);
  await nextFrame();
  await nextFrame();
  idleAfterLoad = await idleFenceCost(target.fenceKind);
  return { load, errors: [...observed.errors] };
}

/**
 * Every motion block and the edits. Each block starts from the scene as loaded
 * and leaves it that way, so the sample ends with the initial camera and every
 * node at its scene position (METHODOLOGY.md, "The sample protocol").
 */
export async function runBlocks(options: RunOptions): Promise<BlocksResult> {
  const { adapter: target, scene: data } = requireStarted();
  const operations: BlocksResult['operations'] = {};
  for (const operation of options.operations) {
    const duration = operation.startsWith('drag') ? options.dragDurationMs : options.durationMs;
    const result = await measureOperation(target, data, operation, duration);
    await restoreDrag(target, operation);
    result.work = await measureWorkFrames(target, data, operation, duration, options.fencedFrames);
    await restoreDrag(target, operation);
    operations[operation] = result;
  }
  const edits = await measureEdits(target, data, options.editSamples);
  // From here on adapter callbacks are held back until the runner has taken the
  // end-of-sample screenshot (runner/sample.ts), so that screenshot shows the
  // frame the last restore finished with, not one the adapter drew later. The
  // idle fences that follow then also run with nothing new drawn.
  freezeCallbacks();
  await nextFrame();
  const idleAtEnd = await idleFenceCost(target.fenceKind);
  return {
    operations,
    edits,
    fence: { kind: target.fenceKind, idleMs: { afterLoad: idleAfterLoad, atEnd: idleAtEnd }, canvas2d: describeCanvas2d() },
    adapterMemory: target.memory(),
    deliberateContextLosses: observed.deliberateContextLosses,
    errors: [...observed.errors],
  };
}
