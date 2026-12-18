import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acrossRuns } from '../harness/stats.ts';
import { compareRows, floorFromNoiseFile, medianStandardError, minimumRelativeDifference, noiseFloorFrom } from './noise-floor.ts';

const close = (actual: number, expected: number, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≉ ${expected}`);

test('median standard error from MAD', () => {
  close(medianStandardError(1, 1), 1.2533 * 1.4826);
  close(medianStandardError(2, 4), (1.2533 * 1.4826 * 2) / 2);
  assert.equal(medianStandardError(1, 0), Number.POSITIVE_INFINITY);
});

test('minimum relative difference shrinks with the square root of runs', () => {
  const seven = minimumRelativeDifference(0.02, 7);
  close(seven, (2 * Math.SQRT2 * 1.2533 * 1.4826 * 0.02) / Math.sqrt(7));
  close(minimumRelativeDifference(0.02, 28), seven / 2);
});

test('noise floor uses twice the timer step as the absolute minimum', () => {
  const floor = noiseFloorFrom(0.01, 0.005, 7);
  close(floor.absoluteMs, 0.01);
  assert.equal(floor.runs, 7);
  assert.deepEqual(floorFromNoiseFile({ relativeMad: 0.01, timer: { minStepMs: 0.005 } }, 7), floor);
  assert.throws(() => floorFromNoiseFile({}, 7));
});

test('a difference inside the machine floor is not distinguishable', () => {
  const floor = noiseFloorFrom(0.02, 0.005, 7); // about 5.6 %
  const reference = acrossRuns([100, 100, 100, 100, 100, 100, 100]);
  const candidate = acrossRuns([104, 104, 104, 104, 104, 104, 104]);
  const result = compareRows(candidate, reference, floor);
  assert.equal(result.verdict, 'not distinguishable');
  close(result.differenceMs, 4);
});

test('a difference beyond the floor and both rows\' spread is reported with its sign', () => {
  const floor = noiseFloorFrom(0.01, 0.005, 7); // about 2.8 %
  const reference = acrossRuns([100, 101, 99, 100, 102, 98, 100]);
  const faster = acrossRuns([80, 81, 79, 80, 82, 78, 80]);
  assert.equal(compareRows(faster, reference, floor).verdict, 'lower');
  assert.equal(compareRows(reference, faster, floor).verdict, 'higher');
});

test('a noisy row widens the threshold beyond the machine floor', () => {
  const floor = noiseFloorFrom(0.001, 0.005, 7);
  const reference = acrossRuns([100, 100, 100, 100, 100, 100, 100]);
  const noisy = acrossRuns([90, 130, 70, 92, 125, 75, 95]); // median 92, MAD 17
  const result = compareRows(noisy, reference, floor);
  assert.equal(result.verdict, 'not distinguishable');
  assert.ok(result.thresholdMs > 10);
});

test('tiny absolute differences below the timer resolution never count', () => {
  const floor = noiseFloorFrom(0, 0.005, 7);
  const reference = acrossRuns([0.02, 0.02, 0.02]);
  const candidate = acrossRuns([0.012, 0.012, 0.012]);
  assert.equal(compareRows(candidate, reference, floor).verdict, 'not distinguishable');
});
