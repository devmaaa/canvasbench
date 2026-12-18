// The measurement protocol, run inside the page. One call to start() and one
// to run() per fresh browser context.

import type { Adapter, Backend } from '../adapters/contract.ts';
import { registry } from '../adapters/registry.ts';
import type { Camera, Scene } from '../scenes/types.ts';
import { callbackTime, nextFrame, observed, readMemory, resetCallbacks } from './instrument.ts';
import { checkFenceTargets, describeCanvas2d, fence, idleFenceCost } from './fence.ts';
import { median, missedFrames, percentiles } from './stats.ts';
import { BACKGROUND, VIEWPORT, ZOOMED_VIEW } from './constants.ts';
import type { LoadResult, Operation, OperationResult, RunOptions, RunResult, ScreenshotView, StartInfo, WorkSample, WorkSeries } from './results.ts';
import { measureWork, summariseWork } from './work.ts';

/** The combined and isolated camera paths complete one sine period in this time. */
const PATH_PERIOD_MS = 5000;

let adapter: Adapter | null = null;
let scene: Scene | null = null;
let refreshMs = 16.667;

function requireStarted(): { adapter: Adapter; scene: Scene } {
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
  const module = await registry[participant].load();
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

async function measureEdits(target: Adapter, data: Scene, samples: number): Promise<WorkSeries> {
  target.select(0);
  target.setCamera(data.camera);
  await nextFrame();
  await nextFrame();
  await fence(target.fenceKind);
  const firstX = data.nodes[0].x;
  // Alternate between two positions so every edit changes the scene.
  return measureChanges(target, samples, (i) => target.edit(0, firstX + (i % 2 ? 1 : 2)));
}

export async function run(options: RunOptions): Promise<RunResult> {
  const { adapter: target, scene: data } = requireStarted();
  const load = await measureLoad(target, data);
  await nextFrame();
  await nextFrame();
  const idleAfterLoad = await idleFenceCost(target.fenceKind);

  const operations: RunResult['operations'] = {};
  for (const operation of options.operations) {
    const duration = operation.startsWith('drag') ? options.dragDurationMs : options.durationMs;
    const result = await measureOperation(target, data, operation, duration);
    result.work = await measureWorkFrames(target, data, operation, duration, options.fencedFrames);
    operations[operation] = result;
  }
  const edits = await measureEdits(target, data, options.editSamples);
  await nextFrame();
  const idleAtEnd = await idleFenceCost(target.fenceKind);
  return {
    load,
    operations,
    edits,
    fence: { kind: target.fenceKind, idleMs: { afterLoad: idleAfterLoad, atEnd: idleAtEnd }, canvas2d: describeCanvas2d() },
    memory: { ...readMemory(), adapter: target.memory() },
    errors: [...observed.errors],
  };
}

function viewCamera(view: ScreenshotView, initial: Camera): Camera {
  if (view === 'initial') return initial;
  const zoom = initial.zoom * ZOOMED_VIEW.zoomFactor;
  return { x: ZOOMED_VIEW.centerX - VIEWPORT.width / 2 / zoom, y: ZOOMED_VIEW.centerY - VIEWPORT.height / 2 / zoom, zoom };
}

/** Loads the scene, shows it through the camera of `view` and waits until it is drawn, for the pixel check. */
export async function prepareScreenshot(view: ScreenshotView): Promise<{ errors: string[] }> {
  const { adapter: target, scene: data } = requireStarted();
  await target.load(data);
  target.setCamera(viewCamera(view, data.camera));
  for (let i = 0; i < 10; i++) {
    await nextFrame();
  }
  await fence(target.fenceKind);
  await nextFrame();
  return { errors: [...observed.errors] };
}
