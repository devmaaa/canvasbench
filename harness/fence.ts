import type { FenceKind } from '../adapters/contract.ts';
import { IDLE_FENCES } from './constants.ts';
import { observed, type Canvas2dRecord } from './instrument.ts';

/** Resolves on the next task, without the 4 ms clamp that nested setTimeout(0) gets. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

async function waitForWebGl2(gl: WebGL2RenderingContext): Promise<void> {
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) {
    throw new Error('WebGL2 fenceSync returned null');
  }
  gl.flush();
  try {
    // WebGL does not allow a blocking wait, and the sync status may only change
    // between tasks, so poll once per task.
    for (;;) {
      const status = gl.clientWaitSync(sync, 0, 0);
      if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
        return;
      }
      if (status === gl.WAIT_FAILED) {
        throw new Error('WebGL2 clientWaitSync failed');
      }
      await nextTask();
    }
  } finally {
    gl.deleteSync(sync);
  }
}

export interface Canvas2dDescription {
  width: number;
  height: number;
  /** In the document, so its pixels can reach the screen. */
  connected: boolean;
  /** As the creating getContext call passed it; null when it passed none. */
  requestedWillReadFrequently: boolean | null;
  /** Read by the canvas2d-readback fence. */
  fenced: boolean;
}

function isReadbackTarget(record: Canvas2dRecord): boolean {
  const canvas = record.context.canvas;
  // Only canvases in the document: their pixels are what the viewer sees. An
  // off-document canvas that is drawn into a visible one (a library's buffer
  // canvas) is rasterised as part of the visible canvas's readback.
  // Canvases created with willReadFrequently: true are skipped: Chrome keeps them
  // in CPU memory, so a readback there proves nothing about GPU rasterisation.
  return canvas.isConnected && canvas.width > 0 && canvas.height > 0 && record.requestedWillReadFrequently !== true;
}

/** Every 2D context the page created, and whether the readback fence reads it. */
export function describeCanvas2d(): Canvas2dDescription[] {
  return observed.canvas2dContexts.map((record) => ({
    width: record.context.canvas.width,
    height: record.context.canvas.height,
    connected: record.context.canvas.isConnected,
    requestedWillReadFrequently: record.requestedWillReadFrequently,
    fenced: isReadbackTarget(record),
  }));
}

/**
 * Waits until all work submitted so far has finished, using the signal that
 * matches `kind`. Returns false when `kind` has no signal ('none').
 */
export async function fence(kind: FenceKind): Promise<boolean> {
  if (kind === 'canvas2d-readback') {
    // getImageData cannot return before the queued drawing of that canvas was rasterised.
    for (const record of observed.canvas2dContexts) {
      if (isReadbackTarget(record)) record.context.getImageData(0, 0, 1, 1);
    }
    return true;
  }
  if (kind === 'webgpu-submitted-work-done') {
    await Promise.all(observed.gpuDevices.map((device) => device.queue.onSubmittedWorkDone()));
    return true;
  }
  if (kind === 'webgl2-fence-sync') {
    for (const gl of observed.webglContexts) {
      if (gl instanceof WebGL2RenderingContext) {
        await waitForWebGl2(gl);
      }
    }
    return true;
  }
  return false;
}

/** Throws when the declared fence kind has nothing to fence on this page. */
export function checkFenceTargets(kind: FenceKind): void {
  if (kind === 'webgpu-submitted-work-done' && observed.gpuDevices.length === 0) {
    throw new Error('Adapter declares a WebGPU fence, but the page created no GPUDevice');
  }
  if (kind === 'webgl2-fence-sync' && !observed.webglContexts.some((gl) => gl instanceof WebGL2RenderingContext)) {
    throw new Error('Adapter declares a WebGL2 fence, but the page created no WebGL2 context');
  }
  if (kind === 'canvas2d-readback') {
    const targets = observed.canvas2dContexts.filter(isReadbackTarget);
    if (targets.length === 0) {
      throw new Error('Adapter declares a Canvas 2D readback fence, but the page has no visible 2D canvas without willReadFrequently: true');
    }
    if (targets.some((record) => record.requestedWillReadFrequently === null)) {
      // Measured in METHODOLOGY.md: Chrome moves such a canvas to CPU rasterisation after two readbacks.
      throw new Error('A visible 2D canvas was created without the willReadFrequently attribute; Chrome would move it off the GPU after two readback fences');
    }
  }
}

/**
 * The cost of the fence on its own: `IDLE_FENCES` fences in a row with nothing
 * new drawn or submitted, after one fence that drains earlier work. For the
 * readback fence this also tells a GPU-rasterised canvas (a GPU round trip,
 * about 0.3 ms) from a CPU one (a memory copy, about 0.01 ms); see METHODOLOGY.md.
 */
export async function idleFenceCost(kind: FenceKind): Promise<number[]> {
  await fence(kind);
  const durations: number[] = [];
  for (let i = 0; i < IDLE_FENCES; i++) {
    const begin = performance.now();
    if (!(await fence(kind))) return [];
    durations.push(performance.now() - begin);
  }
  return durations;
}
