import assert from 'node:assert/strict';
import { test } from 'node:test';
import { comparePixels, type PixelDiff, type RgbaImage } from './pixel-diff.ts';
import { PIXEL_THRESHOLD, PIXEL_THRESHOLDS, READBACK_GPU_PATH_MIN_IDLE_MS, qualifyPixels, qualifySample, qualifyState } from './qualify.ts';
import type { SampleRecord } from './sample.ts';

const BACKGROUND = '#1f2126';

function blank(width: number, height: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 0x1f;
    data[i + 1] = 0x21;
    data[i + 2] = 0x26;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function fillRect(image: RgbaImage, x0: number, y0: number, w: number, h: number, rgb: [number, number, number]): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const offset = (y * image.width + x) * 4;
      image.data.set(rgb, offset);
    }
  }
}

/** A grid of 20×10 px rects every 32×16 px, like the rects scene at device resolution. */
function grid(width: number, height: number, skip: (index: number) => boolean = () => false): RgbaImage {
  const image = blank(width, height);
  let index = 0;
  for (let y = 4; y + 10 < height; y += 16) {
    for (let x = 4; x + 20 < width; x += 32) {
      if (!skip(index)) fillRect(image, x, y, 20, 10, [125, 109, 232]);
      index++;
    }
  }
  return image;
}

test('identical images pass', () => {
  const image = grid(640, 320);
  const diff = comparePixels(image, image, BACKGROUND);
  assert.equal(diff.meanPixelDiff, 0);
  assert.equal(diff.inkRatio, 1);
  assert.ok(qualifyPixels(diff, false, []).passed);
});

test('edge-only differences (anti-aliasing) pass', () => {
  const reference = grid(640, 320);
  const candidate = grid(640, 320);
  // Soften the left edge column of every rect, as a different anti-aliasing filter would.
  for (let y = 4; y + 10 < 320; y += 16) {
    for (let x = 4; x + 20 < 640; x += 32) fillRect(candidate, x, y, 1, 10, [70, 65, 130]);
  }
  const diff = comparePixels(reference, candidate, BACKGROUND);
  assert.ok(diff.pixelsOver16 > 0, 'edges differ per pixel');
  assert.ok(qualifyPixels(diff, false, []).passed, JSON.stringify(diff));
});

test('one missing object in a block fails the block check', () => {
  const reference = grid(640, 320);
  const candidate = grid(640, 320, (index) => index === 50);
  const diff = comparePixels(reference, candidate, BACKGROUND);
  assert.ok(diff.maxBlockDiff > 32);
  assert.ok(diff.blocksOver32 > 0);
  assert.equal(qualifyPixels(diff, false, []).passed, false);
});

test('one percent of objects missing fails qualification', () => {
  const reference = grid(1280, 640);
  const candidate = grid(1280, 640, (index) => index % 100 === 7);
  const diff = comparePixels(reference, candidate, BACKGROUND);
  const result = qualifyPixels(diff, false, []);
  assert.equal(result.passed, false, JSON.stringify(diff));
});

test('a blank candidate fails on ink ratio', () => {
  const diff = comparePixels(grid(640, 320), blank(640, 320), BACKGROUND);
  assert.equal(diff.inkRatio, 0);
  const result = qualifyPixels(diff, false, []);
  assert.equal(result.passed, false);
  assert.ok(result.failures.some((failure) => failure.includes('ink ratio')));
});

/** Stress-scene objects at 1× are about 5×5 device px every 7 px; at the zoomed view (4×) about 20×20 every 28 px. */
function stressGrid(width: number, height: number, size: number, pitch: number, skip: (index: number) => boolean = () => false): RgbaImage {
  const image = blank(width, height);
  let index = 0;
  for (let y = 1; y + size < height; y += pitch) {
    for (let x = 1; x + size < width; x += pitch) {
      if (!skip(index)) fillRect(image, x, y, size, size, [125, 109, 232]);
      index++;
    }
  }
  return image;
}

test('one missing stress object is below the limit at 1×, caught at 4×', () => {
  // Every offset of the missing object relative to the 16×16 block grid.
  for (let shift = 0; shift < 16; shift++) {
    const small = comparePixels(stressGrid(320, 160, 5, 7), stressGrid(320, 160, 5, 7, (index) => index === 100 + shift), BACKGROUND);
    assert.ok(qualifyPixels(small, false, []).passed, `1× shift ${shift} ${small.maxBlockDiff}`);
  }
  for (let offset = 0; offset < 16; offset++) {
    const reference = stressGrid(640, 320, 20, 28);
    const candidate = stressGrid(640, 320, 20, 28, (index) => index === 30 + offset);
    const diff = comparePixels(reference, candidate, BACKGROUND);
    assert.equal(qualifyPixels(diff, false, [], 'zoomed').passed, false, `4× object ${offset}: ${diff.maxBlockDiff}`);
  }
});

test('thresholds are ordered sensibly', () => {
  assert.ok(PIXEL_THRESHOLD.inkRatioMin < 1 && PIXEL_THRESHOLD.inkRatioMax > 1);
  assert.ok(PIXEL_THRESHOLD.maxBlockDiff > 4 && PIXEL_THRESHOLD.maxBlockDiff < 32);
  assert.equal(PIXEL_THRESHOLDS.initial.missingObjectBlockDiff, PIXEL_THRESHOLDS.initial.maxBlockDiff, 'the initial view has a single limit');
  // Measured (METHODOLOGY.md): rows that draw every object peak at 19.1 zoomed; one missing object moves a block by at least 31.1.
  const zoomed = PIXEL_THRESHOLDS.zoomed;
  assert.ok(zoomed.maxBlockDiff < 19.1 && zoomed.missingObjectBlockDiff > 19.1 && zoomed.missingObjectBlockDiff < 31.1);
});

/** A comparison result that differs from the reference only in its largest block difference. */
function diffWithBlock(maxBlockDiff: number): PixelDiff {
  return {
    width: 2880,
    height: 1800,
    meanPixelDiff: 0.3,
    pixelsOver16: 0.005,
    pixelsOver64: 0.001,
    maxBlockDiff,
    blocksOver8: 0.001,
    blocksOver16: maxBlockDiff > 16 ? 0.0002 : 0,
    blocksOver32: maxBlockDiff > 32 ? 0.0001 : 0,
    inkRatio: 0.999,
    referenceInkPixels: 1_000_000,
    candidateInkPixels: 999_000,
  };
}

test('zoomed view: a difference between the two limits is a fidelity note, not a failure', () => {
  const noted = qualifyPixels(diffWithBlock(19.1), false, [], 'zoomed');
  assert.equal(noted.passed, true);
  assert.deepEqual(noted.failures, []);
  assert.equal(noted.notes.length, 1);
  assert.match(noted.notes[0], /zoomed view \(4×\): largest block difference 19\.1/);
  const clean = qualifyPixels(diffWithBlock(2.5), false, [], 'zoomed');
  assert.deepEqual(clean, { passed: true, failures: [], notes: [] });
  const missing = qualifyPixels(diffWithBlock(31.1), false, [], 'zoomed');
  assert.equal(missing.passed, false);
  assert.deepEqual(missing.notes, []);
  assert.match(missing.failures.join(), /a block differs by 31\.1/);
});

test('initial view: the single limit fails anything above 16', () => {
  const result = qualifyPixels(diffWithBlock(19.1), false, [], 'initial');
  assert.equal(result.passed, false);
  assert.deepEqual(result.notes, []);
});

test('reference passes when it drew something, fails when blank', () => {
  const drawn = comparePixels(grid(64, 32), grid(64, 32), BACKGROUND);
  assert.ok(qualifyPixels(drawn, true, []).passed);
  const empty = comparePixels(blank(64, 32), blank(64, 32), BACKGROUND);
  assert.equal(qualifyPixels(empty, true, []).passed, false);
  assert.equal(qualifyPixels(null, false, []).passed, false);
});

const EMPTY = { p50: 0, p95: 0, p99: 0, min: 0, max: 0, count: 0 };
const WORK = { case: 'synchronous', workMs: 2, mutationMs: 1, callbacksMs: 0, fenceWaitMs: 1, mainThreadMs: 1, elapsedMs: 2, callbackFrames: 0 } as const;

function sample(overrides: Partial<SampleRecord> = {}): SampleRecord {
  return {
    variant: 'pixi:webgl',
    participant: 'pixi',
    backend: 'webgl',
    scene: 'rects',
    run: 0,
    order: 0,
    startedAt: '',
    info: {
      participant: 'pixi',
      backend: 'webgl',
      fenceKind: 'webgl2-fence-sync',
      sceneNodes: 10000,
      refreshMs: 16.7,
      devicePixelRatio: 2,
      viewport: { width: 1440, height: 900 },
      crossOriginIsolated: true,
      gpuAdapters: [],
      webglRenderers: [],
      scripts: ['/assets/index-a.js', '/assets/adapter-pixi-b.js', '/assets/WebGLRenderer-c.js'],
    },
    result: {
      load: { syncMs: 1, callbackMs: 0, mainThreadMs: 1, work: WORK, presentedProxyMs: 3 },
      operations: {},
      edits: { workMs: EMPTY, fenceWaitMs: EMPTY, mainThreadMs: EMPTY, cases: { callbacks: 0, synchronous: 0 }, samples: [] },
      fence: { kind: 'webgl2-fence-sync', idleMs: { afterLoad: [0.05], atEnd: [0.05] }, canvas2d: [] },
      memory: { jsHeapBytes: 1, jsHeapAfterLoadBytes: 1, gpuEstimatedBytes: null, adapter: {} },
      deliberateContextLosses: 0,
      errors: [],
    },
    error: null,
    pageErrors: [],
    consoleMessages: [],
    power: { source: 'ac', lowPowerMode: false, detail: '' },
    loadAverage: { before: [], after: [] },
    freeMemoryBytes: { before: 0, after: 0 },
    endState: { diff: comparePixels(grid(64, 32), grid(64, 32), BACKGROUND), errors: [] },
    ...overrides,
  };
}

test('a clean sample qualifies', () => {
  assert.deepEqual(qualifySample(sample(), 10000), { passed: true, failures: [], notes: [] });
});

test('errors, wrong node counts, foreign adapters and missing isolation fail a sample', () => {
  assert.equal(qualifySample(sample({ error: 'Pixi fell back' }), 10000).passed, false);
  assert.equal(qualifySample(sample({ pageErrors: ['boom'] }), 10000).passed, false);
  assert.equal(qualifySample(sample(), 2500).passed, false);
  const base = sample();
  const foreign = sample({ info: { ...base.info!, scripts: [...base.info!.scripts, '/assets/adapter-konva-x.js'] } });
  assert.match(qualifySample(foreign, 10000).failures.join(), /other adapters/);
  const isolated = sample({ info: { ...base.info!, crossOriginIsolated: false } });
  assert.match(qualifySample(isolated, 10000).failures.join(), /cross-origin/);
  assert.equal(qualifySample(sample({ result: null }), 10000).passed, false);
});

function readbackSample(afterLoad: number[], atEnd: number[], fenced = true): SampleRecord {
  const base = sample();
  const canvas = { width: 2880, height: 1800, connected: true, requestedWillReadFrequently: false, fenced };
  return sample({
    variant: 'canvas2d:canvas2d',
    participant: 'canvas2d',
    backend: 'canvas2d',
    info: { ...base.info!, participant: 'canvas2d', backend: 'canvas2d', fenceKind: 'canvas2d-readback', scripts: ['/assets/adapter-canvas2d-a.js'] },
    result: { ...base.result!, fence: { kind: 'canvas2d-readback', idleMs: { afterLoad, atEnd }, canvas2d: [canvas] } },
  });
}

test('a readback-fenced sample qualifies only while idle readbacks look like the GPU path', () => {
  const gpu = [0.25, 0.27, 0.3];
  const cpu = [0.005, 0.01, 0.005];
  assert.ok(qualifySample(readbackSample(gpu, gpu), 10000).passed);
  const leftAtEnd = qualifySample(readbackSample(gpu, cpu), 10000);
  assert.equal(leftAtEnd.passed, false);
  assert.match(leftAtEnd.failures.join(), /left the GPU raster path at the end/);
  assert.equal(qualifySample(readbackSample(cpu, cpu), 10000).passed, false);
  assert.match(qualifySample(readbackSample([], gpu), 10000).failures.join(), /No idle readback/);
  assert.match(qualifySample(readbackSample(gpu, gpu, false), 10000).failures.join(), /read no canvas/);
  assert.ok(READBACK_GPU_PATH_MIN_IDLE_MS > 0.01 && READBACK_GPU_PATH_MIN_IDLE_MS < 0.25);
});

test('the timed page must end showing the scene as loaded', () => {
  const blankEnd = sample({ endState: { diff: comparePixels(grid(640, 320), blank(640, 320), BACKGROUND), errors: [] } });
  assert.match(qualifySample(blankEnd, 10000).failures.join(), /End of sample, initial view: ink ratio/);
  const lost = sample({ endState: { diff: comparePixels(grid(64, 32), grid(64, 32), BACKGROUND), errors: ['Context lost: GPUDevice (unknown: gone)'] } });
  assert.match(qualifySample(lost, 10000).failures.join(), /End of sample: Context lost/);
  assert.match(qualifySample(sample({ endState: { diff: null, errors: [] } }), 10000).failures.join(), /no screenshot comparison/);
  // Samples written before the check existed are not judged by it.
  assert.ok(qualifySample(sample({ endState: undefined as unknown as null }), 10000).passed);
});

test('a lost context reported during the sample fails it', () => {
  const base = sample();
  const lost = sample({ result: { ...base.result!, errors: ['Context lost: WebGL context on a 2880×1800 canvas'] } });
  assert.match(qualifySample(lost, 10000).failures.join(), /Context lost/);
});

test('state reasons name the state and the check', () => {
  const diff = comparePixels(grid(64, 32), grid(64, 32), BACKGROUND);
  const motion = { movedNodes: 100, checkedNodes: 100, failedNodes: [1, 2], worstNodeMismatch: 1, fewestInformativePixels: 40, outsideChangedPixels: 0, outsideMaxDiff: 0, failures: [] };
  const failed = qualifyState({ state: 'drag100 +12', operation: 'drag100', limits: 'initial', diff, motion, same: null, sameAs: null, isReference: false, errors: [] });
  assert.match(failed.failures.join(), /^drag100 \+12: 2 of 100 moved nodes are not drawn where the operation puts them/);
  const unchecked = qualifyState({ state: 'edit x+2', operation: 'edit', limits: 'zoomed', diff, motion: { ...motion, movedNodes: 1, checkedNodes: 0, failedNodes: [] }, same: null, sameAs: null, isReference: false, errors: [] });
  assert.match(unchecked.failures.join(), /edit x\+2: only 0 of 1 moved nodes could be checked/);
  const notRestored = qualifyState({ state: 'drag1 0', operation: 'drag1', limits: 'zoomed', diff, motion: null, same: { changedPixels: 5, maxDiff: 200 }, sameAs: 'drag1 base', isReference: true, errors: [] });
  assert.match(notRestored.failures.join(), /drag1 0: 5 pixels differ from drag1 base/);
});
