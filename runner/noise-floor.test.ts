import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calibrationProblems, floorFromNoiseFile, metricFloor, noiseFloorFrom } from './noise-floor.ts';

const close = (actual: number, expected: number, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≉ ${expected}`);

const steady = Array.from({ length: 300 }, () => 16.67);

function noiseFile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    crossOriginIsolated: true,
    relativeMad: 0.006,
    timer: { minStepMs: 0.005 },
    animationFrames: { refreshMs: 16.67, raw: steady },
    passport: { power: { source: 'ac' }, browser: { version: '159.0.8154.108' } },
    ...overrides,
  };
}

const context = { powerSource: 'ac', browserVersion: '159.0.8154.108', refreshMs: 16.67 };

test('the floor is two machine standard deviations of one run, whatever the number of runs', () => {
  const floor = noiseFloorFrom(0.006, 0.005, steady, 16.67);
  close(floor.relative, 2 * 1.4826 * 0.006);
  close(floor.absoluteMs, 0.01);
  assert.equal(floor.idleMissedPercent, 0);
  assert.deepEqual(floorFromNoiseFile(noiseFile()), floor);
  assert.throws(() => floorFromNoiseFile({}), /relativeMad/);
  assert.throws(() => floorFromNoiseFile({ relativeMad: 0.01, timer: { minStepMs: 0.005 } }), /animationFrames/);
});

test('missed intervals on the empty page set the idle share', () => {
  // 298 intervals of one refresh, one of two (one missed), one of three (two missed): 3 missed of 303.
  const intervals = [...Array.from({ length: 298 }, () => 16.67), 33.3, 50];
  close(noiseFloorFrom(0.006, 0.005, intervals, 16.67).idleMissedPercent, (3 / 303) * 100);
});

test('metric floors: times relative to the larger median, missed intervals by path length, memory none', () => {
  const floor = noiseFloorFrom(0.006, 0.005, steady, 16.67);
  close(metricFloor('ms', floor, [10, 20], null)!, floor.relative * 20);
  close(metricFloor('ms', floor, [0.1, 0.2], null)!, 0.01); // below the timer floor
  close(metricFloor('%', floor, [1, 2], 5000)!, (200 * 16.67) / 5000); // two intervals of a 5 s path
  assert.equal(metricFloor('%', { ...floor, idleMissedPercent: 5 }, [1, 2], 5000), 5);
  assert.equal(metricFloor('bytes', floor, [1, 2], null), null);
});

test('a calibration must match the session\'s power, browser and refresh interval', () => {
  assert.deepEqual(calibrationProblems(noiseFile(), context), []);
  assert.match(calibrationProblems(noiseFile({ passport: { power: { source: 'battery' }, browser: { version: '159.0.8154.108' } } }), context)[0], /power source battery/);
  assert.match(calibrationProblems(noiseFile({ passport: { power: { source: 'ac' }, browser: { version: '158.0' } } }), context)[0], /browser 158.0/);
  assert.match(calibrationProblems(noiseFile({ animationFrames: { refreshMs: 33.33, raw: steady } }), context)[0], /refresh interval 33.33/);
  assert.match(calibrationProblems(noiseFile({ crossOriginIsolated: false }), context)[0], /cross-origin/);
  assert.match(calibrationProblems({}, context)[0], /relativeMad/);
});
