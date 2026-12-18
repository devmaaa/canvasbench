// The contract every participant implements. One folder per participant under
// adapters/, holding adapter.ts (a module that exports `create`) and info.json.
// Register the folder in adapters/registry.ts.

import type { Camera, Scene } from '../scenes/types.ts';

/** How the participant draws. One participant may support several backends. */
export type Backend = 'canvas2d' | 'webgpu' | 'webgl';

/**
 * The "GPU work is complete" signal the harness uses for this adapter.
 * - webgpu-submitted-work-done: GPUQueue.onSubmittedWorkDone() on every device the page created.
 * - webgl2-fence-sync: a WebGL2 fenceSync on every WebGL2 context the page created, polled until signalled.
 * - none: no sound completion signal exists; GPU-complete times are reported as unavailable.
 * The harness, not the adapter, performs the fence, so every adapter of one kind is fenced identically.
 */
export type FenceKind = 'webgpu-submitted-work-done' | 'webgl2-fence-sync' | 'none';

export interface AdapterOptions {
  backend: Backend;
  /** Empty element the adapter appends its canvas to. */
  container: HTMLElement;
  /** Viewport size in CSS pixels. */
  width: number;
  height: number;
  /** Device pixels per CSS pixel; the canvas backing store must use it. */
  pixelRatio: number;
  /** Page background as #rrggbb. Every adapter clears to it. */
  background: string;
}

export interface Adapter {
  readonly fenceKind: FenceKind;

  /**
   * Builds the whole scene and requests the first frame. Everything until the
   * first frame is drawn counts as load: this call, plus any requestAnimationFrame
   * callback it schedules. The scene JSON is already parsed before the call.
   */
  load(scene: Scene): void | Promise<void>;

  /**
   * Shows the scene through `camera`: world point (camera.x, camera.y) at the
   * top-left of the viewport, camera.zoom CSS pixels per world pixel. The adapter
   * may draw synchronously or in a requestAnimationFrame callback; both count as
   * frame CPU time.
   */
  setCamera(camera: Camera): void;

  /** Marks nodes 0..count-1 as selected. No participant draws selection UI in this slice. */
  select(count: number): void;

  /** Moves nodes 0..count-1 to their scene x plus `dx`, for a preview frame. */
  drag(count: number, dx: number): void;

  /** Sets node `index` to world x `x`, as a committed edit. */
  edit(index: number, x: number): void;

  /** Participant-specific memory numbers in bytes, or an empty object. */
  memory(): Record<string, number>;

  /** Releases the canvas and every GPU resource. */
  dispose(): void;
}

export interface AdapterModule {
  create(options: AdapterOptions): Promise<Adapter>;
}

/** Contents of adapters/<name>/info.json. */
export interface ParticipantInfo {
  name: string;
  /** npm package that is measured, or null for the raw-API baseline. */
  package: string | null;
  version: string | null;
  homepage: string;
  licence: string;
  backends: Backend[];
  /** Every setting or usage that differs from the library defaults, with the reason and a documentation link. */
  deviations: { what: string; why: string; source: string | null }[];
  /** Usages whose idiomatic status the author was unsure of. */
  uncertain: string[];
}
