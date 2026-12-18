// npm run noise [-- --pages=15 --runs=7 --frames=300 --headed]
//
// Measures this machine before any comparison:
// 1. the effective resolution of performance.now() in the page;
// 2. rAF intervals on an empty page;
// 3. the spread of a fixed CPU workload across fresh pages (each page is a
//    fresh browser context, like a benchmark sample).
// From these it states the smallest difference between two medians of
// `runs` runs that this machine can distinguish. See METHODOLOGY.md.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acrossRuns, median, percentiles } from '../harness/stats.ts';
import { parseArgs } from './args.ts';
import { launchChrome, openBenchPage } from './browser.ts';
import { noiseFloorFrom } from './noise-floor.ts';
import { collectPassport, machineSlug } from './passport.ts';
import { RESULTS_DIR } from './paths.ts';
import { startServer } from './server.ts';

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const pages = Number(args.pages ?? 15);
  const runs = Number(args.runs ?? 7);
  const frames = Number(args.frames ?? 300);
  const headed = args.headed === 'true';

  const server = await startServer();
  const browser = await launchChrome(headed);
  try {
    const passport = await collectPassport(browser, server.url, headed);

    const first = await openBenchPage(browser, server.url);
    const timer = await first.page.evaluate(() => globalThis.bench.noise.timerResolution());
    const intervals = await first.page.evaluate((count) => globalThis.bench.noise.animationFrameIntervals(count), frames);
    await first.context.close();

    const cold: number[] = [];
    const warm: number[] = [];
    const checksums = new Set<number>();
    for (let i = 0; i < pages; i++) {
      const { context, page } = await openBenchPage(browser, server.url);
      const series = await page.evaluate(() => globalThis.bench.noise.workloadSeries());
      await context.close();
      cold.push(series.coldMs);
      warm.push(median(series.warmMs));
      checksums.add(series.checksum);
    }
    if (checksums.size !== 1) {
      throw new Error('The workload checksum differs between pages; the workload is not deterministic');
    }

    const coldStats = acrossRuns(cold);
    const warmStats = acrossRuns(warm);
    const coldRelativeMad = coldStats.mad / coldStats.median;
    const warmRelativeMad = warmStats.mad / warmStats.median;
    const relativeMad = Math.max(coldRelativeMad, warmRelativeMad);
    const floorByRuns = Object.fromEntries([3, 5, 7, 10, 15].map((n) => [n, noiseFloorFrom(relativeMad, timer.minStepMs, n)]));
    const floor = noiseFloorFrom(relativeMad, timer.minStepMs, runs);
    const frameStats = percentiles(intervals);

    const machine = machineSlug(passport);
    const directory = join(RESULTS_DIR, machine, 'noise');
    mkdirSync(directory, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:]/g, '-').replace(/\..*$/, '');
    const file = join(directory, `${stamp}.json`);
    const record = {
      passport,
      crossOriginIsolated: passport.page.crossOriginIsolated,
      timer,
      animationFrames: { ...frameStats, refreshMs: passport.page.refreshMs, raw: intervals },
      workload: { pages, cold: coldStats, warm: warmStats, coldRelativeMad, warmRelativeMad },
      relativeMad,
      runs,
      floor,
      floorByRuns,
    };
    writeFileSync(file, JSON.stringify(record, null, 2) + '\n');

    const percent = (value: number) => `${(value * 100).toFixed(2)} %`;
    console.log(`Noise floor for ${machine}`);
    console.log(`  cross-origin isolated: ${passport.page.crossOriginIsolated}`);
    console.log(`  performance.now() smallest step: ${(timer.minStepMs * 1000).toFixed(1)} µs (median step ${(timer.medianStepMs * 1000).toFixed(1)} µs)`);
    console.log(`  rAF interval on an empty page: p50 ${frameStats.p50.toFixed(2)} ms, p95 ${frameStats.p95.toFixed(2)}, p99 ${frameStats.p99.toFixed(2)}, min ${frameStats.min.toFixed(2)}, max ${frameStats.max.toFixed(2)} (${frameStats.count} frames)`);
    console.log(`  workload, cold, ${pages} fresh pages: median ${coldStats.median.toFixed(2)} ms, MAD ${coldStats.mad.toFixed(3)} (${percent(coldRelativeMad)}), min ${coldStats.min.toFixed(2)}, max ${coldStats.max.toFixed(2)}`);
    console.log(`  workload, warm, ${pages} fresh pages: median ${warmStats.median.toFixed(2)} ms, MAD ${warmStats.mad.toFixed(3)} (${percent(warmRelativeMad)}), min ${warmStats.min.toFixed(2)}, max ${warmStats.max.toFixed(2)}`);
    console.log(`  smallest distinguishable difference with ${runs} runs per row: ${percent(floor.relative)} of the larger median, and at least ${(floor.absoluteMs * 1000).toFixed(1)} µs`);
    for (const [n, value] of Object.entries(floorByRuns)) {
      console.log(`    ${n.padStart(2)} runs: ${percent(value.relative)}`);
    }
    console.log(`Wrote ${file}`);
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
