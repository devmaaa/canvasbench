// Values the page and the runner must agree on.

/** CSS pixels. */
export const VIEWPORT = { width: 1440, height: 900 };
export const DEVICE_SCALE_FACTOR = 2;
/** Every adapter clears to this colour; the pixel check treats it as empty. */
export const BACKGROUND = '#1f2126';
/**
 * The second pixel-check view: the scene at 4× its initial zoom, centred on
 * this world point (the middle of the initial view). At 4× a stress-scene
 * object covers about 20×20 device pixels, larger than one 16×16 block.
 */
export const ZOOMED_VIEW = { zoomFactor: 4, centerX: 720, centerY: 450 };
/** Number of fences in one idle fence-cost measurement (harness/fence.ts, idleFenceCost). */
export const IDLE_FENCES = 9;
