import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acrossRuns, mad, median, missedFrames, percentile, percentiles } from './stats.ts';

test('nearest-rank percentile returns an observed sample', () => {
  const values = [5, 1, 4, 2, 3];
  assert.equal(percentile(values, 0.5), 3);
  assert.equal(percentile(values, 0.95), 5);
  assert.equal(percentile(values, 0), 1);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2);
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(hundred, 0.95), 95);
  assert.equal(percentile(hundred, 0.99), 99);
  assert.ok(Number.isNaN(percentile([], 0.5)));
});

test('percentiles summarise min and max too', () => {
  assert.deepEqual(percentiles([3, 1, 2]), { p50: 2, p95: 3, p99: 3, min: 1, max: 3, count: 3 });
});

test('median averages the middle pair for even counts', () => {
  assert.equal(median([4, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test('MAD is the median absolute deviation, unscaled', () => {
  // deviations from median 3: 2, 1, 0, 1, 7 → median 1
  assert.equal(mad([1, 2, 3, 4, 10]), 1);
  assert.equal(mad([5, 5, 5]), 0);
});

test('acrossRuns keeps the raw values', () => {
  const result = acrossRuns([10, 12, 11]);
  assert.equal(result.median, 11);
  assert.equal(result.mad, 1);
  assert.equal(result.runs, 3);
  assert.deepEqual(result.values, [10, 12, 11]);
});

test('missed frames count whole skipped refresh periods', () => {
  assert.equal(missedFrames([16.7, 16.6, 33.3, 50.1, 24], 16.67), 0 + 0 + 1 + 2 + 0);
});
