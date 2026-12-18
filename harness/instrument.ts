// Installed before any adapter code is loaded. It observes, it never changes
// what an adapter draws:
// - wraps requestAnimationFrame to time every callback an adapter schedules,
//   and to tell which callbacks a measured change scheduled (see trackChange);
// - records each GPUDevice, WebGL context and 2D context created on an
//   HTMLCanvasElement, so the harness can fence them (OffscreenCanvas contexts
//   are not recorded);
// - estimates WebGPU buffer and texture bytes from creation sizes;
// - collects WebGPU validation errors and uncaught page errors.
// It deliberately does not wrap per-draw calls, so instrumentation cost does
// not grow with the number of draw calls an adapter makes.

export interface GpuAdapterInfo {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
}

export interface Canvas2dRecord {
  context: CanvasRenderingContext2D;
  /**
   * The willReadFrequently value the creating getContext call passed, or null when it passed none.
   * getContextAttributes() reports false for both false and "not passed", but Chrome treats them
   * differently: a canvas created without the attribute moves to CPU rasterisation after two readbacks.
   */
  requestedWillReadFrequently: boolean | null;
}

export const nativeRequestAnimationFrame: (callback: FrameRequestCallback) => number = window.requestAnimationFrame.bind(window);

export const observed = {
  callbackDurations: [] as number[],
  /** Start times of the tracked callbacks that ran since the last resetCallbacks(). */
  trackedCallbackStarts: [] as number[],
  /** Summed duration of those tracked callbacks. */
  trackedCallbackMs: 0,
  gpuDevices: [] as GPUDevice[],
  gpuAdapters: [] as GpuAdapterInfo[],
  webglContexts: [] as (WebGLRenderingContext | WebGL2RenderingContext)[],
  canvas2dContexts: [] as Canvas2dRecord[],
  gpuEstimatedBytes: 0,
  errors: [] as string[],
};

/** Resolves at the next animation frame with its rAF timestamp. */
export function nextFrame(): Promise<number> {
  return new Promise((resolve) => nativeRequestAnimationFrame(resolve));
}

/** Clears the per-frame callback timings. */
export function resetCallbacks(): void {
  observed.callbackDurations = [];
  observed.trackedCallbackStarts = [];
  observed.trackedCallbackMs = 0;
}

// A callback is tracked when it was scheduled while a change was being applied
// (between beginChange and endChange), or by a tracked callback. A callback that
// re-schedules itself every frame from before the change (Pixi's system ticker,
// for example) is not tracked, so it cannot make a change look unfinished.
let changeOpen = false;
let runningTracked: boolean | null = null;
const pendingTracked = new Set<number>();

/** Starts attributing newly scheduled animation-frame callbacks to the change. */
export function beginChange(): void {
  pendingTracked.clear();
  changeOpen = true;
}

export function endChange(): void {
  changeOpen = false;
}

/** Tracked callbacks scheduled and not yet run or cancelled. */
export function pendingTrackedCallbacks(): number {
  return pendingTracked.size;
}

/** Sum of adapter rAF callback time since the last reset. */
export function callbackTime(): number {
  let total = 0;
  for (const duration of observed.callbackDurations) {
    total += duration;
  }
  return total;
}

const nativeCancelAnimationFrame = window.cancelAnimationFrame.bind(window);

function installAnimationFrameTiming(): void {
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    // Inside a callback, the callback's own status decides; the change window only applies outside callbacks.
    const tracked = runningTracked ?? changeOpen;
    const id = nativeRequestAnimationFrame((timestamp) => {
      pendingTracked.delete(id);
      const outer = runningTracked;
      runningTracked = tracked;
      const start = performance.now();
      try {
        callback(timestamp);
      } finally {
        const duration = performance.now() - start;
        runningTracked = outer;
        observed.callbackDurations.push(duration);
        if (tracked) {
          observed.trackedCallbackStarts.push(start);
          observed.trackedCallbackMs += duration;
        }
      }
    });
    if (tracked) pendingTracked.add(id);
    return id;
  };
  window.cancelAnimationFrame = (id: number): void => {
    pendingTracked.delete(id);
    nativeCancelAnimationFrame(id);
  };
}

function bytesPerTexel(format: string): number {
  if (/rgba32/.test(format)) return 16;
  if (/rgba16/.test(format)) return 8;
  if (/^r8/.test(format)) return 1;
  return 4;
}

function installWebGpuObservers(): void {
  if (!('GPUAdapter' in window)) {
    return;
  }
  const requestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (this: GPUAdapter, descriptor?: GPUDeviceDescriptor) {
    const device = await requestDevice.call(this, descriptor);
    const info = this.info;
    observed.gpuAdapters.push({ vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description });
    observed.gpuDevices.push(device);
    device.addEventListener('uncapturederror', (event) => {
      observed.errors.push(`WebGPU: ${(event as GPUUncapturedErrorEvent).error.message}`);
    });
    return device;
  };

  const createBuffer = GPUDevice.prototype.createBuffer;
  GPUDevice.prototype.createBuffer = function (this: GPUDevice, descriptor: GPUBufferDescriptor) {
    const buffer = createBuffer.call(this, descriptor);
    trackDestroy(buffer, descriptor.size);
    return buffer;
  };

  const createTexture = GPUDevice.prototype.createTexture;
  GPUDevice.prototype.createTexture = function (this: GPUDevice, descriptor: GPUTextureDescriptor) {
    const texture = createTexture.call(this, descriptor);
    const size = descriptor.size as GPUExtent3DDict & number[];
    const width = size.width ?? size[0];
    const height = size.height ?? size[1] ?? 1;
    const layers = size.depthOrArrayLayers ?? size[2] ?? 1;
    const bytes = width * height * layers * (descriptor.sampleCount ?? 1) * bytesPerTexel(descriptor.format);
    trackDestroy(texture, bytes);
    return texture;
  };
}

function trackDestroy(resource: GPUBuffer | GPUTexture, bytes: number): void {
  observed.gpuEstimatedBytes += bytes;
  const destroy = resource.destroy.bind(resource);
  let destroyed = false;
  resource.destroy = () => {
    if (!destroyed) {
      destroyed = true;
      observed.gpuEstimatedBytes -= bytes;
    }
    destroy();
  };
}

function installContextObservers(): void {
  // The options are passed through untouched, so an adapter's canvas is created exactly as without the harness.
  const getContext = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, id: string, options?: unknown) => RenderingContext | null;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, id: string, options?: unknown) {
    const context = getContext.call(this, id, options);
    if (context instanceof WebGL2RenderingContext || context instanceof WebGLRenderingContext) {
      if (!observed.webglContexts.includes(context)) observed.webglContexts.push(context);
    } else if (context instanceof CanvasRenderingContext2D) {
      // Only the first call creates the context, so only its options count.
      if (!observed.canvas2dContexts.some((record) => record.context === context)) {
        const requested = (options as CanvasRenderingContext2DSettings | undefined)?.willReadFrequently;
        observed.canvas2dContexts.push({ context, requestedWillReadFrequently: requested === undefined ? null : !!requested });
      }
    }
    return context;
  } as typeof HTMLCanvasElement.prototype.getContext;
}

function installErrorObservers(): void {
  window.addEventListener('error', (event) => observed.errors.push(`Page error: ${event.message}`));
  window.addEventListener('unhandledrejection', (event) => observed.errors.push(`Unhandled rejection: ${String(event.reason)}`));
}

export interface MemoryReading {
  /** Chromium JS heap in use; precise only with --enable-precise-memory-info. */
  jsHeapBytes: number | null;
  /** WebGPU only: bytes of buffers and base-level textures created and not destroyed. Null for other backends. */
  gpuEstimatedBytes: number | null;
}

export function readMemory(): MemoryReading {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return {
    jsHeapBytes: memory ? memory.usedJSHeapSize : null,
    gpuEstimatedBytes: observed.gpuDevices.length ? observed.gpuEstimatedBytes : null,
  };
}

installAnimationFrameTiming();
installWebGpuObservers();
installContextObservers();
installErrorObservers();
