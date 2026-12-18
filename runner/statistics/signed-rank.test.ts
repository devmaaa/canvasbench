import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateShift, intervalRank, minimumPairs, signedRankCdf, signedRankCounts, walshAverages } from './signed-rank.ts';

const close = (actual: number, expected: number, tolerance = 1e-12) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≉ ${expected}`);

test('exact signed-rank distribution for 6 pairs', () => {
  // Number of subsets of {1..6} with each sum 0..21.
  assert.deepEqual(signedRankCounts(6), [1, 1, 1, 2, 2, 3, 4, 4, 4, 5, 5, 5, 5, 4, 4, 4, 3, 2, 2, 1, 1, 1]);
  close(signedRankCdf(6, 0), 1 / 64);
  close(signedRankCdf(6, 2), 3 / 64);
});

test('exact signed-rank distribution for 7 and 10 pairs matches the tables', () => {
  const seven = signedRankCounts(7);
  assert.equal(seven.length, 29);
  assert.equal(seven.reduce((a, b) => a + b, 0), 128);
  assert.deepEqual(seven.slice(0, 6), [1, 1, 1, 2, 2, 3]);
  // Two-sided 5 % critical values from the standard tables: T ≤ 2 for n = 7, T ≤ 8 for n = 10.
  close(signedRankCdf(7, 2), 3 / 128);
  assert.ok(signedRankCdf(7, 3) > 0.025);
  const ten = signedRankCounts(10);
  assert.equal(ten.reduce((a, b) => a + b, 0), 1024);
  assert.deepEqual(ten.slice(0, 10), [1, 1, 1, 2, 2, 3, 4, 5, 6, 8]);
  close(signedRankCdf(10, 8), 25 / 1024);
  assert.ok(signedRankCdf(10, 9) > 0.025);
});

test('the distribution is symmetric', () => {
  for (const pairs of [6, 7, 10, 12]) {
    const counts = signedRankCounts(pairs);
    assert.deepEqual(counts, [...counts].reverse());
  }
});

test('smallest exact level of at least 95 %', () => {
  assert.equal(intervalRank(5), null);
  assert.deepEqual(intervalRank(6), { k: 1, level: 1 - 2 / 64 });
  assert.deepEqual(intervalRank(7), { k: 3, level: 1 - 6 / 128 });
  assert.deepEqual(intervalRank(10), { k: 9, level: 1 - 50 / 1024 });
  assert.equal(minimumPairs(), 6);
  for (let pairs = 6; pairs <= 30; pairs++) assert.ok(intervalRank(pairs)!.level >= 0.95);
});

test('Walsh averages and the Hodges–Lehmann estimate', () => {
  assert.deepEqual(walshAverages([1, 3]), [1, 2, 3]);
  const shift = estimateShift([1, 2, 3, 4, 5, 6, 7]);
  assert.equal(shift.estimate, 4);
  // 28 Walsh averages of 1..7 start 1, 1.5, 2 and end 6, 6.5, 7; the 95.3 % interval cuts two from each end.
  assert.deepEqual(shift.interval, { low: 2, high: 6, level: 1 - 6 / 128 });
  assert.equal(estimateShift([1, 2, 3, 4, 5]).interval, null);
  assert.equal(estimateShift([5]).estimate, 5);
});
