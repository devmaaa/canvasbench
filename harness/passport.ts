// Browser-side part of the machine passport: what the GPU stack reports.
// Runs on its own page, never on a page that is being measured.

export interface GpuDescription {
  crossOriginIsolated: boolean;
  userAgent: string;
  devicePixelRatio: number;
  viewport: { width: number; height: number };
  webgpu: { available: boolean; vendor?: string; architecture?: string; device?: string; description?: string; features?: string[]; error?: string };
  webgl2: { available: boolean; vendor?: string; renderer?: string; version?: string };
  refreshMs: number;
}

async function describeWebGpu(): Promise<GpuDescription['webgpu']> {
  if (!navigator.gpu) {
    return { available: false };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      return { available: false, error: 'requestAdapter returned null' };
    }
    const info = adapter.info;
    return {
      available: true,
      vendor: info.vendor,
      architecture: info.architecture,
      device: info.device,
      description: info.description,
      features: [...adapter.features].sort(),
    };
  } catch (error) {
    return { available: false, error: String(error) };
  }
}

function describeWebGl2(): GpuDescription['webgl2'] {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) {
    return { available: false };
  }
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const result = {
    available: true,
    vendor: String(debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)),
    renderer: String(debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
    version: String(gl.getParameter(gl.VERSION)),
  };
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return result;
}

async function refreshInterval(): Promise<number> {
  const stamps: number[] = [];
  for (let i = 0; i < 61; i++) {
    stamps.push(await new Promise<number>((resolve) => requestAnimationFrame(resolve)));
  }
  const intervals = stamps.slice(1).map((stamp, i) => stamp - stamps[i]).sort((a, b) => a - b);
  return intervals[Math.floor(intervals.length / 2)];
}

export async function describeGpu(): Promise<GpuDescription> {
  return {
    crossOriginIsolated,
    userAgent: navigator.userAgent,
    devicePixelRatio,
    viewport: { width: innerWidth, height: innerHeight },
    webgpu: await describeWebGpu(),
    webgl2: describeWebGl2(),
    refreshMs: await refreshInterval(),
  };
}
