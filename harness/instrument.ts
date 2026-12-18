// Installed before any adapter code is loaded. It observes, it never changes
// what an adapter draws:
// - wraps requestAnimationFrame to time every callback an adapter schedules,
//   and to tell which callbacks a measured change scheduled (see trackChange);
// - records each GPUDevice, WebGL context and 2D context created on an
//   HTMLCanvasElement, so the harness can fence them (OffscreenCanvas contexts
//   are not recorded);
// - estimates WebGPU buffer and texture bytes from creation sizes;
// - collects WebGPU validation errors, lost GPU and canvas contexts, and
//   uncaught page errors;
// - can hold back adapter animation-frame callbacks while the runner takes a
//   screenshot (freezeCallbacks), so the screenshot shows what was drawn when
//   the harness considered a change finished, not a later frame.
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
  /** WebGL contexts lost because the page asked for it (WEBGL_lose_context); not errors. */
  deliberateContextLosses: 0,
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

// While frozen, adapter callbacks that come due are held back instead of run.
// Taking a screenshot makes the browser produce frames; without this, a
// callback the adapter scheduled could draw into the screenshot after the
// harness had already fenced the change.
let frozen = false;
const heldBack = new Map<number, (timestamp: number) => void>();
// Released callbacks run under a new native id, so cancelling them by their
// original id has to be remembered here.
const released = new Set<number>();
const cancelledAfterRelease = new Set<number>();

/** Holds back every adapter animation-frame callback until releaseCallbacks(). */
export function freezeCallbacks(): void {
  frozen = true;
}

/** Schedules the held-back callbacks for the next frame, in their original order. */
export function releaseCallbacks(): void {
  frozen = false;
  const callbacks = [...heldBack.entries()];
  heldBack.clear();
  for (const [id, callback] of callbacks) {
    released.add(id);
    nativeRequestAnimationFrame(callback);
  }
}

function installAnimationFrameTiming(): void {
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    // Inside a callback, the callback's own status decides; the change window only applies outside callbacks.
    const tracked = runningTracked ?? changeOpen;
    const id = nativeRequestAnimationFrame(function invoke(timestamp) {
      released.delete(id);
      if (cancelledAfterRelease.delete(id)) return;
      if (frozen) {
        heldBack.set(id, invoke);
        return;
      }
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
    heldBack.delete(id);
    if (released.has(id)) cancelledAfterRelease.add(id);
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
    // A lost device draws nothing and its fence resolves at once: fast empty frames.
    void device.lost.then((info) => {
      observed.errors.push(`Context lost: GPUDevice (${info.reason}: ${info.message})`);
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

// WebGL contexts the page itself asked to lose through WEBGL_lose_context.
// PixiJS does this with the probe context of its WebGL support check; such a
// loss is the page's own choice, not a GPU failure.
const deliberatelyLost = new WeakSet<WebGLRenderingContext | WebGL2RenderingContext>();

function installLoseContextObserver(prototype: WebGLRenderingContext | WebGL2RenderingContext): void {
  const getExtension = prototype.getExtension as (this: WebGLRenderingContext, name: string) => unknown;
  prototype.getExtension = function (this: WebGLRenderingContext, name: string) {
    const extension = getExtension.call(this, name) as WEBGL_lose_context | null;
    if (extension && name.toLowerCase() === 'webgl_lose_context' && !wrappedLoseContext.has(extension)) {
      wrappedLoseContext.add(extension);
      const context = this;
      const loseContext = extension.loseContext.bind(extension);
      extension.loseContext = () => {
        deliberatelyLost.add(context);
        loseContext();
      };
    }
    return extension;
  } as typeof prototype.getExtension;
}
const wrappedLoseContext = new WeakSet<object>();

/**
 * Records a lost context as an error, unless the page asked for the loss
 * itself (deliberatelyLost; counted in observed.deliberateContextLosses). The
 * listener only observes: it does not call preventDefault, so the browser
 * handles the loss exactly as without it.
 */
function watchContextLoss(canvas: HTMLCanvasElement, context: RenderingContext, event: 'webglcontextlost' | 'contextlost', what: string): void {
  canvas.addEventListener(event, () => {
    if (deliberatelyLost.has(context as WebGLRenderingContext)) {
      observed.deliberateContextLosses++;
      return;
    }
    observed.errors.push(`Context lost: ${what} on a ${canvas.width}×${canvas.height} canvas`);
  });
}

function installContextObservers(): void {
  installLoseContextObserver(WebGLRenderingContext.prototype);
  installLoseContextObserver(WebGL2RenderingContext.prototype);
  // The options are passed through untouched, so an adapter's canvas is created exactly as without the harness.
  const getContext = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, id: string, options?: unknown) => RenderingContext | null;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, id: string, options?: unknown) {
    const context = getContext.call(this, id, options);
    if (context instanceof WebGL2RenderingContext || context instanceof WebGLRenderingContext) {
      if (!observed.webglContexts.includes(context)) {
        observed.webglContexts.push(context);
        watchContextLoss(this, context, 'webglcontextlost', 'WebGL context');
      }
    } else if (context instanceof CanvasRenderingContext2D) {
      // Only the first call creates the context, so only its options count.
      if (!observed.canvas2dContexts.some((record) => record.context === context)) {
        watchContextLoss(this, context, 'contextlost', '2D context');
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
  /**
   * Chromium JS heap in use; precise only with --enable-precise-memory-info.
   * The runner forces a garbage collection through the DevTools protocol right before reading it.
   */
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
