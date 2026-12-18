import type { FenceKind } from '../adapters/contract.ts';
import { observed } from './instrument.ts';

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

/**
 * Waits until the GPU has finished all work submitted so far, using the signal
 * that matches `kind`. Returns false when `kind` has no signal ('none').
 */
export async function fence(kind: FenceKind): Promise<boolean> {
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
}
