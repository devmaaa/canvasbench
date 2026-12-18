// npm run probe:canvas2d-gpu-path [-- --rounds=40 --out=<dir>]
//
// Does the idle readback (a 1×1 getImageData with nothing new drawn) tell a
// GPU-rasterised Canvas 2D from a CPU one? The canvas2d-readback fence relies on
// it: every sample measures idle readbacks after load and at the end, and fails
// qualification when they look like a CPU canvas (runner/qualify.ts).
//
// Part 1, raw canvas, four cases, each on a fresh page:
// - willReadFrequently: false, passed explicitly, in a normal browser (the GPU
//   path the benchmark expects);
// - the attribute not passed at all, in a normal browser. getContextAttributes()
//   reports false here too, but Chrome moves such a canvas to the CPU after two
//   readbacks and logs a console warning;
// - willReadFrequently: true in a normal browser (Chrome keeps it in CPU memory);
// - willReadFrequently: false in a browser started with --disable-accelerated-2d-canvas
//   (every canvas in software: what a blocklisted GPU or a fallback looks like).
// Each round draws 10,000 rounded rects, reads back once to finish the drawing,
// then times IDLE_FENCES idle readbacks, as harness/fence.ts idleFenceCost does.
// A Chrome trace counts the GPU raster readback events per case.
//
// Part 2, the real harness: a short canvas2d and konva sample in both browsers,
// with the qualification result of each.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { IDLE_FENCES } from '../../harness/constants.ts';
import { median } from '../../harness/stats.ts';
import { readManifest } from '../../scenes/files.ts';
import { parseArgs } from '../args.ts';
import { launchChrome, openBenchPage } from '../browser.ts';
import { collectPassport, machineSlug } from '../passport.ts';
import { RESULTS_DIR } from '../paths.ts';
import { READBACK_GPU_PATH_MIN_IDLE_MS, qualifySample } from '../qualify.ts';
import { measureSample } from '../sample.ts';
import { startServer } from '../server.ts';

const SOFTWARE_CANVAS_FLAG = '--disable-accelerated-2d-canvas';
const GPU_READBACK_EVENT = 'RasterDecoderImpl::DoReadbackARGBImagePixelsINTERNAL';

interface RawCase {
  name: string;
  software: boolean;
  /** null: getContext('2d') without options. */
  willReadFrequently: boolean | null;
}

async function measureIdleReadbacks(browser: Browser, baseUrl: string, willReadFrequently: boolean | null, rounds: number, idleCount: number) {
  const { context, page, consoleMessages } = await openBenchPage(browser, baseUrl);
  try {
    await browser.startTracing(page, { categories: ['gpu', 'disabled-by-default-devtools.timeline'] });
    const rawRounds = await page.evaluate(
      async ({ willReadFrequently, rounds, idleCount }) => {
        const ratio = devicePixelRatio;
        const canvas = document.createElement('canvas');
        canvas.width = 1440 * ratio;
        canvas.height = 900 * ratio;
        canvas.style.width = '1440px';
        canvas.style.height = '900px';
        document.querySelector('#stage')!.appendChild(canvas);
        const context = (willReadFrequently === null ? canvas.getContext('2d') : canvas.getContext('2d', { willReadFrequently }))!;
        const colors = ['#7d6de8', '#48b39c', '#e49c52', '#539bd4', '#d66c96', '#acbd57', '#865cac', '#55b6c6'];
        const frame = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(resolve));
        const result: number[][] = [];
        for (let round = 0; round < rounds; round++) {
          context.setTransform(1, 0, 0, 1, 0, 0);
          context.fillStyle = '#1f2126';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.setTransform(ratio, 0, 0, ratio, (round % 2) * ratio, 0);
          for (let i = 0; i < 10000; i++) {
            context.fillStyle = colors[i % colors.length];
            context.beginPath();
            context.roundRect(20 + (i % 100) * 14, 20 + Math.floor(i / 100) * 8.6, 10.9, 6, 1.3);
            context.fill();
          }
          await frame();
          context.getImageData(0, 0, 1, 1);
          const idle: number[] = [];
          for (let i = 0; i < idleCount; i++) {
            const begin = performance.now();
            context.getImageData(0, 0, 1, 1);
            idle.push(performance.now() - begin);
          }
          result.push(idle);
        }
        return result;
      },
      { willReadFrequently, rounds, idleCount },
    );
    const trace = JSON.parse((await browser.stopTracing()).toString('utf8')) as { traceEvents: { name: string; ph: string }[] };
    // Complete ('X') or begin ('B') events, so each readback counts once.
    const gpuReadbacks = trace.traceEvents.filter((event) => event.name === GPU_READBACK_EVENT && (event.ph === 'X' || event.ph === 'B')).length;
    const warnings = consoleMessages.filter((message) => message.includes('willReadFrequently'));
    return { rawRounds, gpuReadbacks, readbacks: rounds * (idleCount + 1), warnings };
  } finally {
    await context.close();
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const rounds = Number(args.rounds ?? 40);
  const server = await startServer();
  const browsers = { normal: await launchChrome(false), software: await launchChrome(false, [SOFTWARE_CANVAS_FLAG]) };
  const output: Record<string, unknown> = { threshold: READBACK_GPU_PATH_MIN_IDLE_MS, idleFences: IDLE_FENCES, rounds };
  try {
    const passport = await collectPassport(browsers.normal, server.url, false);
    output.passport = passport;
    const out = args.out ?? join(RESULTS_DIR, machineSlug(passport), 'probes', `canvas2d-gpu-path-${new Date().toISOString().slice(0, 10)}`);
    mkdirSync(out, { recursive: true });

    const cases: RawCase[] = [
      { name: 'willReadFrequently false, normal browser', software: false, willReadFrequently: false },
      { name: 'attribute not passed, normal browser', software: false, willReadFrequently: null },
      { name: 'willReadFrequently true, normal browser', software: false, willReadFrequently: true },
      { name: `willReadFrequently false, ${SOFTWARE_CANVAS_FLAG}`, software: true, willReadFrequently: false },
    ];
    const raw: unknown[] = [];
    console.log(`Part 1: idle readbacks, ${rounds} rounds of ${IDLE_FENCES}; threshold ${READBACK_GPU_PATH_MIN_IDLE_MS} ms on the round median`);
    console.log('case                                               round median min / p50 / max    single readback min / max   GPU readback events');
    for (const item of cases) {
      const browser = item.software ? browsers.software : browsers.normal;
      const measured = await measureIdleReadbacks(browser, server.url, item.willReadFrequently, rounds, IDLE_FENCES);
      const roundMedians = measured.rawRounds.map((round) => median(round));
      const singles = measured.rawRounds.flat();
      const summary = {
        case: item.name,
        roundMedianMin: Math.min(...roundMedians),
        roundMedianP50: median(roundMedians),
        roundMedianMax: Math.max(...roundMedians),
        singleMin: Math.min(...singles),
        singleMax: Math.max(...singles),
        roundsBelowThreshold: roundMedians.filter((value) => value < READBACK_GPU_PATH_MIN_IDLE_MS).length,
        gpuReadbackEvents: measured.gpuReadbacks,
        readbacks: measured.readbacks,
        readbackWarnings: measured.warnings.length,
      };
      raw.push({ ...summary, rawRounds: measured.rawRounds });
      const f = (value: number) => value.toFixed(3);
      console.log(
        `${item.name.padEnd(50)} ${f(summary.roundMedianMin)} / ${f(summary.roundMedianP50)} / ${f(summary.roundMedianMax)} ms      ${f(summary.singleMin)} / ${f(summary.singleMax)} ms        ${summary.gpuReadbackEvents} of ${summary.readbacks}  (${summary.roundsBelowThreshold}/${rounds} rounds below threshold, ${summary.readbackWarnings} console warnings)`,
      );
    }
    output.idleReadbacks = raw;

    console.log('Part 2: harness samples (rects scene, short options)');
    const manifest = readManifest();
    const harness: unknown[] = [];
    for (const [browserName, browser] of Object.entries(browsers)) {
      for (const participant of ['canvas2d', 'konva']) {
        const sample = await measureSample(browser, server.url, {
          variant: `${participant}:canvas2d`,
          participant,
          backend: 'canvas2d',
          scene: 'rects',
          run: 0,
          order: 0,
          options: { durationMs: 500, dragDurationMs: 300, editSamples: 4, operations: ['panZoom', 'drag100'], completedFrames: 20 },
        });
        const qualification = qualifySample(sample, manifest.rects.nodes);
        const fence = sample.result?.fence;
        const entry = {
          browser: browserName,
          participant,
          idleAfterLoadMedian: fence ? median(fence.idleMs.afterLoad) : null,
          idleAtEndMedian: fence ? median(fence.idleMs.atEnd) : null,
          canvas2d: fence?.canvas2d ?? null,
          consoleMessages: sample.consoleMessages,
          qualification,
        };
        harness.push(entry);
        console.log(JSON.stringify(entry));
      }
    }
    output.harness = harness;
    writeFileSync(join(out, 'canvas2d-gpu-path.json'), JSON.stringify(output, null, 1) + '\n');
    console.log(`Wrote ${join(out, 'canvas2d-gpu-path.json')}`);
  } finally {
    await browsers.normal.close();
    await browsers.software.close();
    await server.close();
  }
}

await main();
