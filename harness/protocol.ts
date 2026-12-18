// The measurement protocol, run inside the page. One call to start() and one
// to run() per fresh browser context.

import type { Adapter, Backend } from '../adapters/contract.ts';
import { registry } from '../adapters/registry.ts';
import type { Camera, Scene } from '../scenes/types.ts';
import { callbackTime, nextFrame, observed, readMemory, resetCallbacks } from './instrument.ts';
import { checkFenceTargets, fence } from './fence.ts';
import { median, missedFrames, percentiles } from './stats.ts';
import { BACKGROUND, VIEWPORT } from './constants.ts';
import type { EditResult, LoadResult, Operation, OperationResult, RunOptions, RunResult, StartInfo } from './results.ts';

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
  resetCallbacks();
  const begin = performance.now();
  await target.load(data);
  const syncMs = performance.now() - begin;
  await nextFrame();
  const callbackMs = callbackTime();
  const fenced = await fence(target.fenceKind);
  const gpuCompleteMs = fenced ? performance.now() - begin : null;
  await nextFrame();
  const presentedProxyMs = performance.now() - begin;
  return { syncMs, callbackMs, cpuMs: syncMs + callbackMs, gpuCompleteMs, presentedProxyMs };
}

function cameraAt(operation: Operation, base: Camera, phase: number): Camera {
  const panned = { x: (Math.sin(phase) * 60) / base.zoom, y: (Math.cos(phase) * 40) / base.zoom };
  const zoom = base.zoom * (1.1 + 0.1 * Math.sin(phase));
  if (operation === 'panZoom') return { ...base, ...panned, zoom };
  if (operation === 'pan') return { ...base, ...panned };
  return { ...base, zoom };
}

async function measureOperation(target: Adapter, data: Scene, operation: Operation, durationMs: number): Promise<OperationResult> {
  const dragCount = operation === 'drag100' ? 100 : operation === 'drag1' ? 1 : 0;
  target.setCamera(data.camera);
  target.select(dragCount);
  await nextFrame();
  await nextFrame();
  await fence(target.fenceKind);

  const cpu: number[] = [];
  const mutation: number[] = [];
  const callback: number[] = [];
  const interval: number[] = [];
  let previousFrame = await nextFrame();
  const origin = performance.now();
  while (performance.now() - origin < durationMs) {
    const phase = ((performance.now() - origin) / PATH_PERIOD_MS) * 2 * Math.PI;
    resetCallbacks();
    const begin = performance.now();
    if (dragCount > 0) {
      target.drag(dragCount, (Math.sin(phase) * 12) / data.camera.zoom);
    } else {
      target.setCamera(cameraAt(operation, data.camera, phase));
    }
    const mutationMs = performance.now() - begin;
    const frame = await nextFrame();
    const callbackMs = callbackTime();
    mutation.push(mutationMs);
    callback.push(callbackMs);
    cpu.push(mutationMs + callbackMs);
    interval.push(frame - previousFrame);
    previousFrame = frame;
  }
  // Motion frames are deliberately not fenced one by one; this fence only keeps
  // the next measurement from inheriting queued GPU work.
  await fence(target.fenceKind);
  const elapsedMs = performance.now() - origin;
  const missed = missedFrames(interval, refreshMs);
  return {
    cpuMs: percentiles(cpu),
    mutationMs: percentiles(mutation),
    callbackMs: percentiles(callback),
    intervalMs: percentiles(interval),
    frames: cpu.length,
    missedFrames: missed,
    missedPercent: (missed / (cpu.length + missed)) * 100,
    elapsedMs,
    raw: { cpu, mutation, callback, interval },
  };
}

async function measureEdits(target: Adapter, data: Scene, samples: number): Promise<EditResult> {
  target.select(0);
  target.setCamera(data.camera);
  await nextFrame();
  await nextFrame();
  await fence(target.fenceKind);
  const cpu: number[] = [];
  const presentedProxy: number[] = [];
  const firstX = data.nodes[0].x;
  for (let i = 0; i < samples; i++) {
    await nextFrame();
    resetCallbacks();
    const begin = performance.now();
    // Alternate between two positions so every edit changes the scene.
    target.edit(0, firstX + (i % 2 ? 1 : 2));
    const mutationMs = performance.now() - begin;
    await nextFrame();
    await fence(target.fenceKind);
    await nextFrame();
    presentedProxy.push(performance.now() - begin);
    cpu.push(mutationMs + callbackTime());
  }
  return { cpuMs: percentiles(cpu), presentedProxyMs: percentiles(presentedProxy), raw: { cpu, presentedProxy } };
}

export async function run(options: RunOptions): Promise<RunResult> {
  const { adapter: target, scene: data } = requireStarted();
  const load = await measureLoad(target, data);
  await nextFrame();
  await nextFrame();
  await fence(target.fenceKind);

  const operations: RunResult['operations'] = {};
  for (const operation of options.operations) {
    const duration = operation.startsWith('drag') ? options.dragDurationMs : options.durationMs;
    operations[operation] = await measureOperation(target, data, operation, duration);
  }
  const edits = await measureEdits(target, data, options.editSamples);
  return {
    load,
    operations,
    edits,
    memory: { ...readMemory(), adapter: target.memory() },
    errors: [...observed.errors],
  };
}

/** Loads the scene, shows it at its initial camera and waits until it is drawn, for the pixel check. */
export async function prepareScreenshot(): Promise<{ errors: string[] }> {
  const { adapter: target, scene: data } = requireStarted();
  await target.load(data);
  target.setCamera(data.camera);
  for (let i = 0; i < 10; i++) {
    await nextFrame();
  }
  await fence(target.fenceKind);
  await nextFrame();
  return { errors: [...observed.errors] };
}
