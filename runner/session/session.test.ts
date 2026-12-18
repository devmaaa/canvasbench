// Synthetic session folders on disk: the completeness check, the folder rules
// and the summary built from them. No browser.

import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { xorshift } from '../../scenes/random.ts';
import type { RunMeta } from '../meta.ts';
import { buildSummary, type Summary } from '../summary.ts';
import { renderMarkdown } from '../summary-markdown.ts';
import { checkSession } from './check.ts';
import { sessionDirectory } from './folder.ts';
import { expectedPixels, expectedSamples, resumeProblems, SAMPLE_STAMP_SCHEMA, SESSION_SCHEMA, writeManifest, type SessionManifest } from './manifest.ts';

const REFERENCE = 'canvas2d:canvas2d';
const CANDIDATE = 'pixi:webgpu';
const STATES = ['initial', 'zoomed'];

const noiseFile = {
  crossOriginIsolated: true,
  relativeMad: 0.006,
  timer: { minStepMs: 0.005 },
  animationFrames: { refreshMs: 16.67, raw: Array.from({ length: 300 }, () => 16.67) },
  passport: { power: { source: 'ac' }, browser: { version: '159' } },
};

function spread(value: number, count: number) {
  return { p50: value, p95: value * 1.2, p99: value * 1.5, min: value * 0.9, max: value * 1.6, count };
}

/** A sample result in which every time scales with `base`. */
function result(base: number, fencedFrames: number) {
  const work = { workMs: spread(base, fencedFrames), fenceWaitMs: spread(1, fencedFrames), mainThreadMs: spread(base, fencedFrames), cases: { callbacks: 0, synchronous: fencedFrames }, samples: [] };
  const operation = {
    mainThreadMs: spread(base, 300),
    mutationMs: spread(base, 300),
    callbackMs: spread(0, 300),
    intervalMs: spread(16.67, 300),
    frames: 300,
    missedFrames: 0,
    missedPercent: 0,
    elapsedMs: 5000,
    raw: { mainThread: [], mutation: [], callback: [], interval: [] },
    work,
  };
  return {
    load: { syncMs: base, callbackMs: 0, mainThreadMs: 10 * base, work: { case: 'synchronous', workMs: 10 * base, mutationMs: base, callbacksMs: 0, fenceWaitMs: 1, mainThreadMs: base, elapsedMs: 10 * base, callbackFrames: 0 }, presentedProxyMs: 12 * base },
    operations: { panZoom: operation, drag100: operation },
    edits: { ...work, workMs: spread(base, 12), mainThreadMs: spread(base, 12) },
    fence: { kind: 'webgpu-submitted-work-done', idleMs: { afterLoad: [0.1], atEnd: [0.1] }, canvas2d: [] },
    memory: { jsHeapBytes: 1e6, jsHeapAfterLoadBytes: 1e6, gpuEstimatedBytes: null, adapter: {} },
    errors: [],
  };
}

interface FixtureOptions {
  runs: number;
  labels?: string[];
  aa?: boolean;
  /** Relative shift of every time of the candidate row. */
  shift?: number;
  fencedFrames?: number;
  calibration?: boolean;
}

interface Fixture {
  directory: string;
  manifest: SessionManifest;
  meta: RunMeta;
}

function makeSession(options: FixtureOptions): Fixture {
  const directory = mkdtempSync(join(tmpdir(), 'canvas-bench-session-'));
  mkdirSync(join(directory, 'samples'));
  mkdirSync(join(directory, 'pixels'));
  const labels = options.labels ?? [REFERENCE, CANDIDATE];
  const scenes = ['rects'];
  const runOptions = { variants: labels, scenes, runs: options.runs, durationMs: 5000, dragDurationMs: 1000, editSamples: 12, operations: ['panZoom', 'drag100'], fencedFrames: options.fencedFrames ?? 60 };
  const manifest: SessionManifest = {
    schema: SESSION_SCHEMA,
    id: 'session-1',
    createdAt: '2026-12-18T00:00:00.000Z',
    machine: 'test-machine',
    label: 'test',
    options: runOptions,
    scenes: { rects: { nodes: 10, sha256: 'x', bytes: 1 } } as SessionManifest['scenes'],
    reference: options.aa ? labels[0] : REFERENCE,
    variants: Object.fromEntries(labels.map((label) => [label, label.replace(/\+[ab]$/, '')])),
    aa: options.aa ?? false,
    samples: expectedSamples(labels, scenes, options.runs),
    pixels: expectedPixels(labels, scenes, () => STATES),
    source: { commit: 'abc', hash: 'source-hash', files: {} },
    build: { hash: 'build-hash', files: {} },
    calibration: options.calibration === false ? null : { file: 'results/test-machine/noise/n.json', sha256: 'n', data: noiseFile },
    calibrationNotes: options.calibration === false ? ['no noise files'] : [],
  };
  const manifestSha256 = writeManifest(directory, manifest);
  const random = xorshift(12345);
  const normal = () => Math.sqrt(-2 * Math.log(random() || 1e-12)) * Math.cos(2 * Math.PI * random());
  for (const expected of manifest.samples) {
    const isCandidate = expected.variant !== manifest.reference;
    const base = 10 * (1 + 0.01 * normal()) * (isCandidate ? 1 + (options.shift ?? 0) : 1);
    const sample = {
      variant: expected.variant,
      participant: expected.variant.split(':')[0],
      backend: expected.variant.split(':')[1].replace(/\+[ab]$/, ''),
      scene: expected.scene,
      run: expected.run,
      order: 0,
      startedAt: '2026-12-18T00:00:00.000Z',
      info: { fenceKind: 'webgpu-submitted-work-done', sceneNodes: 10, scripts: [], crossOriginIsolated: true, refreshMs: 16.67 },
      result: result(base, runOptions.fencedFrames),
      error: null,
      pageErrors: [],
      consoleMessages: [],
      power: { source: 'ac', lowPowerMode: false, detail: '' },
      loadAverage: { before: [1, 1, 1], after: [1, 1, 1] },
      freeMemoryBytes: { before: 0, after: 0 },
      endState: null,
      session: { schema: SAMPLE_STAMP_SCHEMA, session: manifest.id, manifestSha256, build: manifest.build.hash, sample: `${expected.file}-id` },
    };
    writeFileSync(join(directory, 'samples', expected.file), JSON.stringify(sample));
  }
  const pixels = manifest.pixels.map((view) => ({ ...view, file: null, errors: [], diff: null, qualification: { passed: true, failures: [], notes: [] } }));
  writeFileSync(join(directory, 'pixels', 'pixels.json'), JSON.stringify(pixels));
  const meta = {
    label: 'test',
    machine: 'test-machine',
    startedAt: manifest.createdAt,
    finishedAt: null,
    source: { commit: 'abc', sourceHash: 'source-hash', buildHash: 'build-hash' },
    options: runOptions,
    passport: {
      cpu: { model: 'Test CPU', cores: 12, arch: 'arm64' },
      memory: { totalBytes: 2 ** 34, freeBytes: 0 },
      os: { name: 'TestOS', version: '1', kernel: 'k' },
      browser: { name: 'Chrome', version: '159', headless: true, args: [] },
      page: { webgpu: { available: false, error: 'none' }, webgl2: { renderer: null }, viewport: { width: 1440, height: 900 }, devicePixelRatio: 2, refreshMs: 16.67, crossOriginIsolated: true },
      power: { source: 'ac', lowPowerMode: false, detail: '' },
    },
    scenes: manifest.scenes,
    build: { entry: { rawBytes: 1, gzipBytes: 1 }, adapters: {} },
    participants: {},
    protocol: '',
  } as unknown as RunMeta;
  writeFileSync(join(directory, 'meta.json'), JSON.stringify(meta));
  return { directory, manifest, meta };
}

function summarise(fixture: Fixture): Summary {
  const check = checkSession(fixture.directory, fixture.meta.options);
  const manifest = check.manifest;
  return buildSummary({
    directory: fixture.directory,
    meta: fixture.meta,
    check,
    calibration: manifest?.calibration ?? null,
    calibrationOrigin: 'session',
    calibrationNotes: manifest?.calibrationNotes ?? [],
  });
}

function candidateRow(summary: Summary) {
  return summary.rows.find((row) => row.variant !== summary.session.reference)!;
}

function sampleFile(fixture: Fixture, run: number, label = CANDIDATE): string {
  return join(fixture.directory, 'samples', fixture.manifest.samples.find((sample) => sample.run === run && sample.variant === label)!.file);
}

function editSample(path: string, edit: (sample: Record<string, any>) => void): void {
  const sample = JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;
  edit(sample);
  writeFileSync(path, JSON.stringify(sample));
}

test('a complete session with no difference is compared and marks are counted', () => {
  const fixture = makeSession({ runs: 10 });
  const summary = summarise(fixture);
  assert.deepEqual(summary.session.problems, []);
  assert.equal(summary.comparisons.made, true);
  assert.equal(summary.comparisons.markable, 4);
  const row = candidateRow(summary);
  assert.equal(row.comparisons['panZoom.work.p50'].status, 'not resolved');
  assert.equal(row.comparisons['panZoom.mainThread.p50'].status, 'interval only');
  close(row.comparisons['panZoom.work.p50'].interval!.level, 1 - 50 / 1024);
  rmSync(fixture.directory, { recursive: true });
});

test('a real shift of several floors is resolved; markdown carries no ranking words', () => {
  const fixture = makeSession({ runs: 10, shift: 0.2 });
  const summary = summarise(fixture);
  const row = candidateRow(summary);
  assert.equal(row.comparisons['panZoom.work.p50'].status, 'resolved');
  assert.equal(row.comparisons['load.work'].status, 'resolved');
  assert.equal(row.comparisons['panZoom.missed'].status, 'not resolved'); // 0 % against 0 %
  assert.equal(summary.comparisons.marked, 3);
  const markdown = renderMarkdown(summary, fixture.meta);
  assert.doesNotMatch(markdown, /\b(faster|slower|better|worse|wins?|winner|lower|higher)\b/i);
  assert.match(markdown, /\*\*3 of 4\*\* primary comparisons are marked resolved/);
  rmSync(fixture.directory, { recursive: true });
});

test('with 2 runs nothing is marked, and the summary says why', () => {
  const fixture = makeSession({ runs: 2, shift: 0.5 });
  const summary = summarise(fixture);
  assert.equal(summary.comparisons.made, true);
  assert.equal(summary.comparisons.marked, 0);
  assert.equal(summary.comparisons.markable, 0);
  assert.equal(candidateRow(summary).comparisons['load.work'].status, 'too few runs');
  const markdown = renderMarkdown(summary, fixture.meta);
  assert.match(markdown, /2 runs support no interval/);
  assert.match(markdown, /no distribution-free interval of at least 95 % exists/);
  rmSync(fixture.directory, { recursive: true });
});

test('percentiles with too few values in a run are replaced by the count and the maximum', () => {
  const fixture = makeSession({ runs: 10 });
  const row = candidateRow(summarise(fixture));
  assert.equal(row.values['panZoom.work.p99'].across, null);
  assert.deepEqual({ ...row.values['panZoom.work.p99'].tooFewValues, maximum: undefined }, { needed: 100, fewest: 60, maximum: undefined });
  assert.ok(row.values['panZoom.work.p95'].across); // 60 ≥ 20
  assert.ok(row.values['panZoom.mainThread.p99'].across); // 300 ≥ 100
  assert.equal(row.comparisons['panZoom.work.p99'].status, 'not comparable');
  rmSync(fixture.directory, { recursive: true });
});

test('a missing sample makes the session incomplete, with no comparison at all', () => {
  const fixture = makeSession({ runs: 10 });
  unlinkSync(sampleFile(fixture, 3));
  const summary = summarise(fixture);
  assert.equal(summary.session.complete, false);
  assert.deepEqual(summary.session.problems, ['Missing sample rects--pixi-webgpu--run-3.json']);
  assert.equal(summary.comparisons.made, false);
  assert.ok(summary.rows.every((row) => Object.keys(row.comparisons).length === 0));
  assert.match(renderMarkdown(summary, fixture.meta), /^> \*\*INCOMPLETE SESSION/m);
  rmSync(fixture.directory, { recursive: true });
});

test('extra, renamed, duplicated, foreign and unreadable samples are reported by name', () => {
  const fixture = makeSession({ runs: 2 });
  const run0 = sampleFile(fixture, 0);
  copyFileSync(run0, join(fixture.directory, 'samples', 'rects--pixi-webgpu--run-2.json'));
  copyFileSync(run0, sampleFile(fixture, 1));
  copyFileSync(sampleFile(fixture, 0, REFERENCE), sampleFile(fixture, 1, REFERENCE));
  editSample(sampleFile(fixture, 1, REFERENCE), (sample) => {
    sample.run = 1;
  });
  const problems = summarise(fixture).session.problems;
  assert.deepEqual(problems, [
    'Sample rects--canvas2d-canvas2d--run-1.json: duplicate of rects--canvas2d-canvas2d--run-0.json',
    'Sample rects--pixi-webgpu--run-1.json: its content is rects pixi:webgpu run 0 (rects--pixi-webgpu--run-0.json)',
    'Extra sample rects--pixi-webgpu--run-2.json: not in the session\'s set',
  ]);
  rmSync(fixture.directory, { recursive: true });
});

test('samples of another build or session, a changed manifest and an unknown schema are refused', () => {
  const fixture = makeSession({ runs: 2 });
  editSample(sampleFile(fixture, 0), (sample) => {
    sample.session.build = 'other-build-hash';
  });
  editSample(sampleFile(fixture, 1), (sample) => {
    sample.session.session = 'session-2';
  });
  editSample(sampleFile(fixture, 0, REFERENCE), (sample) => {
    delete sample.result.load;
  });
  editSample(sampleFile(fixture, 1, REFERENCE), (sample) => {
    delete sample.session;
  });
  const problems = summarise(fixture).session.problems;
  assert.deepEqual(problems, [
    'Sample rects--canvas2d-canvas2d--run-0.json: unknown sample schema (missing result.load.work)',
    'Sample rects--canvas2d-canvas2d--run-1.json: not stamped by a session (written before sessions existed, or by hand)',
    'Sample rects--pixi-webgpu--run-0.json: from another build (other-build-, session build-hash)',
    'Sample rects--pixi-webgpu--run-1.json: from another session (session-2)',
  ]);
  const manifestPath = join(fixture.directory, 'session.json');
  writeFileSync(manifestPath, readFileSync(manifestPath, 'utf8').replace('"label": "test"', '"label": "edited"'));
  assert.ok(summarise(fixture).session.problems.some((problem) => problem.endsWith('session.json changed after this sample was written')));
  rmSync(fixture.directory, { recursive: true });
});

test('missing and extra pixel records are reported', () => {
  const fixture = makeSession({ runs: 2 });
  const path = join(fixture.directory, 'pixels', 'pixels.json');
  const records = JSON.parse(readFileSync(path, 'utf8')) as { view: string }[];
  records[0].view = 'drag100 +12';
  writeFileSync(path, JSON.stringify(records));
  assert.deepEqual(summarise(fixture).session.problems, ['Extra pixel record rects drag100 +12 canvas2d:canvas2d: not in the session\'s set', 'Missing pixel record rects initial canvas2d:canvas2d']);
  rmSync(fixture.directory, { recursive: true });
});

test('a folder without a manifest gets a diagnostic summary only', () => {
  const fixture = makeSession({ runs: 2 });
  unlinkSync(join(fixture.directory, 'session.json'));
  const summary = summarise(fixture);
  assert.equal(summary.comparisons.made, false);
  assert.match(summary.session.problems[0], /^No session manifest/);
  assert.equal(summary.rows[0].samples, 2);
  rmSync(fixture.directory, { recursive: true });
});

test('a session without calibration makes no comparison and says so', () => {
  const fixture = makeSession({ runs: 10, calibration: false, shift: 0.2 });
  const summary = summarise(fixture);
  assert.equal(summary.session.complete, true);
  assert.equal(summary.comparisons.made, false);
  assert.match(summary.comparisons.reason!, /no usable noise calibration/);
  assert.match(renderMarkdown(summary, fixture.meta), /^> \*\*No calibration: no comparison\.\*\*/m);
  rmSync(fixture.directory, { recursive: true });
});

test('an A/A session compares its two labels and counts marks over every metric with a floor', () => {
  const fixture = makeSession({ runs: 10, labels: ['konva:canvas2d+a', 'konva:canvas2d+b'], aa: true });
  const summary = summarise(fixture);
  assert.equal(summary.session.reference, 'konva:canvas2d+a');
  assert.ok(summary.comparisons.aa);
  assert.ok(summary.comparisons.aa.judged > summary.comparisons.markable);
  assert.match(renderMarkdown(summary, fixture.meta), /A\/A check over every metric with a noise floor/);
  rmSync(fixture.directory, { recursive: true });
});

test('a new session never reuses an occupied folder; resume needs a named folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-bench-folder-'));
  const request = { machineDirectory: root, resume: false, date: '2026-12-18' };
  assert.equal(sessionDirectory(request), join(root, '2026-12-18'));
  mkdirSync(join(root, '2026-12-18'));
  writeFileSync(join(root, '2026-12-18', 'session.json'), '{}');
  assert.equal(sessionDirectory(request), join(root, '2026-12-18-2'));
  assert.throws(() => sessionDirectory({ ...request, label: '2026-12-18' }), /already holds files/);
  assert.throws(() => sessionDirectory({ ...request, resume: true }), /--resume needs/);
  assert.equal(sessionDirectory({ ...request, resume: true, label: '2026-12-18' }), join(root, '2026-12-18'));
  rmSync(root, { recursive: true });
});

test('resume is refused for another build or other options', () => {
  const fixture = makeSession({ runs: 2 });
  const { manifest } = fixture;
  assert.deepEqual(resumeProblems(manifest, manifest), []);
  assert.match(resumeProblems(manifest, { ...manifest, build: { hash: 'other', files: {} } })[0], /build differs/);
  assert.deepEqual(resumeProblems(manifest, { ...manifest, options: { ...manifest.options, runs: 3 } }), ['options differ']);
  rmSync(fixture.directory, { recursive: true });
});

function close(actual: number, expected: number, tolerance = 1e-12): void {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≉ ${expected}`);
}
