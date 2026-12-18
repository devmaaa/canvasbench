import assert from 'node:assert/strict';
import { test } from 'node:test';
import { comparePixels, type RgbaImage } from './pixel-diff.ts';
import { PIXEL_THRESHOLD, qualifyPixels, qualifySample } from './qualify.ts';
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
  assert.ok(result.failures.some((failure) => failure.startsWith('Ink ratio')));
});

test('thresholds are ordered sensibly', () => {
  assert.ok(PIXEL_THRESHOLD.inkRatioMin < 1 && PIXEL_THRESHOLD.inkRatioMax > 1);
  assert.ok(PIXEL_THRESHOLD.maxBlockDiff > 4 && PIXEL_THRESHOLD.maxBlockDiff < 32);
});

test('reference passes when it drew something, fails when blank', () => {
  const drawn = comparePixels(grid(64, 32), grid(64, 32), BACKGROUND);
  assert.ok(qualifyPixels(drawn, true, []).passed);
  const empty = comparePixels(blank(64, 32), blank(64, 32), BACKGROUND);
  assert.equal(qualifyPixels(empty, true, []).passed, false);
  assert.equal(qualifyPixels(null, false, []).passed, false);
});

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
      load: { syncMs: 1, callbackMs: 0, cpuMs: 1, gpuCompleteMs: 2, presentedProxyMs: 3 },
      operations: {},
      edits: { cpuMs: { p50: 0, p95: 0, p99: 0, min: 0, max: 0, count: 0 }, presentedProxyMs: { p50: 0, p95: 0, p99: 0, min: 0, max: 0, count: 0 }, raw: { cpu: [], presentedProxy: [] } },
      memory: { jsHeapBytes: 1, gpuEstimatedBytes: null, adapter: {} },
      errors: [],
    },
    error: null,
    pageErrors: [],
    loadAverage: { before: [], after: [] },
    freeMemoryBytes: { before: 0, after: 0 },
    ...overrides,
  };
}

test('a clean sample qualifies', () => {
  assert.deepEqual(qualifySample(sample(), 10000), { passed: true, failures: [] });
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
