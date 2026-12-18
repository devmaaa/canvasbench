// Seeded simulations of the comparison rule under "no difference" and under a
// real shift. No browser: the data shapes are the ones seen or feared on the
// test machine (normal, two modes 10 % apart, rare outliers, discrete counts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { xorshift, type Random } from '../../scenes/random.ts';
import { comparePaired, pairByRun } from './paired.ts';
import { intervalRank } from './signed-rank.ts';

const SIMULATIONS = 20000;

function normalFrom(random: Random): () => number {
  return () => Math.sqrt(-2 * Math.log(random() || 1e-12)) * Math.cos(2 * Math.PI * random());
}

/** Draws for one run of one row, with mean 10 (ms). */
function shapes(random: Random): Record<string, () => number> {
  const normal = normalFrom(random);
  return {
    'normal, sd 1 %': () => 10 + 0.1 * normal(),
    'normal, sd 5 %': () => 10 + 0.5 * normal(),
    'two modes 10 % apart': () => (random() < 0.5 ? 10 : 11) + 0.1 * normal(),
    'rare outlier (10 % of runs +30 %)': () => 10 + 0.1 * normal() + (random() < 0.1 ? 3 : 0),
    'discrete counts (missed intervals %)': () => {
      let missed = 0;
      for (let i = 0; i < 300; i++) if (random() < 0.01) missed++;
      return (missed / 300) * 100;
    },
  };
}

/** Share of simulated pairs of rows marked as resolved; floor 0 judges the interval alone. */
function markedShare(draw: () => number, runs: number, floor: number, shift = 0, positionEffect = 0): number {
  let marked = 0;
  for (let i = 0; i < SIMULATIONS; i++) {
    const differences = Array.from({ length: runs }, (_, run) => shift + (run % 2 === 0 ? positionEffect : -positionEffect) + draw() - draw());
    if (comparePaired(differences, floor).resolved) marked++;
  }
  return marked / SIMULATIONS;
}

/** The nominal false-mark rate plus three simulation standard errors. */
function allowed(runs: number): number {
  const nominal = 1 - intervalRank(runs)!.level;
  return nominal + 3 * Math.sqrt((nominal * (1 - nominal)) / SIMULATIONS);
}

test('under no difference, false marks stay at or below the stated level (7 and 10 runs)', () => {
  const random = xorshift(20261218);
  const table: string[] = [];
  for (const runs of [7, 10]) {
    for (const [name, draw] of Object.entries(shapes(random))) {
      const share = markedShare(draw, runs, 0);
      table.push(`${runs} runs, ${name}: ${(share * 100).toFixed(2)} % (stated ≤ ${((1 - intervalRank(runs)!.level) * 100).toFixed(2)} %)`);
      assert.ok(share <= allowed(runs), `${runs} runs, ${name}: ${share}`);
    }
  }
  console.log(table.join('\n'));
});

test('a position effect that reverses on odd runs does not raise false marks', () => {
  const random = xorshift(7);
  const normal = normalFrom(random);
  for (const runs of [7, 10]) {
    for (const effect of [0.05, 0.1, 0.3]) {
      assert.ok(markedShare(() => 10 + 0.1 * normal(), runs, 0, 0, effect) <= allowed(runs));
    }
  }
});

test('with 1 to 5 runs nothing is ever marked, however large the difference', () => {
  for (let runs = 1; runs <= 5; runs++) {
    const result = comparePaired(Array.from({ length: runs }, (_, i) => 100 + i), 0);
    assert.equal(result.interval, null);
    assert.equal(result.resolved, false);
  }
});

test('a shift of five noise floors is marked at 10 runs', () => {
  const random = xorshift(99);
  const normal = normalFrom(random);
  const floor = 0.18; // 1.8 % of 10 ms, about the test machine's floor
  const share = markedShare(() => 10 + 0.1 * normal(), 10, floor, 5 * floor);
  assert.ok(share > 0.99, `marked ${share}`);
  // The same shift is never marked when the floor is above the estimate.
  assert.equal(markedShare(() => 10 + 0.1 * normal(), 10, 10 * floor, 5 * floor), 0);
});

test('pairs by run index and ignores runs missing from either row', () => {
  assert.deepEqual(pairByRun({ 0: 5, 1: 6, 3: 9 }, { 0: 4, 1: 4, 2: 1 }), { runs: [0, 1], differences: [1, 2] });
});
