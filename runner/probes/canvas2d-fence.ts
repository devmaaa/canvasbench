// npm run probe:canvas2d-fence [-- --frames=200 --out=<dir>]
//
// Is a 1×1 getImageData readback a sound "the canvas has finished drawing"
// point for Canvas 2D, and does repeated readback change how Chrome draws
// that canvas? Each configuration runs on a fresh page:
//
// - nodes: 10,000 or 100,000 rounded rects, drawn like the canvas2d adapter.
// - readback: after every frame's draw, or never (then once at the end).
// - willReadFrequently: false (the default, GPU-backed canvas) or true (Chrome
//   keeps such a canvas in CPU memory). The true case is the reference for what
//   a CPU canvas looks like.
//
// Evidence collected per frame: the JS time of the draw calls, the time of the
// readback, and the rAF interval. Console messages and a Chrome trace (event
// names only) are kept, because Chrome reports some canvas mode changes there.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { launchChrome, openBenchPage } from '../browser.ts';
import { startServer } from '../server.ts';
import { median } from '../../harness/stats.ts';
import { collectPassport, machineSlug } from '../passport.ts';
import { RESULTS_DIR } from '../paths.ts';
import { parseArgs } from '../args.ts';

interface ProbeConfig {
  nodes: number;
  readbackEveryFrame: boolean;
  willReadFrequently: boolean;
}

interface ProbeFrames {
  drawMs: number[];
  readbackMs: number[];
  intervalMs: number[];
  /** Readback right after an earlier readback, with nothing drawn in between. */
  idleReadbackMs: number[];
  finalReadbackMs: number;
}

async function runInPage(page: Page, config: ProbeConfig, frames: number): Promise<ProbeFrames> {
  return page.evaluate(
    async ({ config, frames }) => {
      const width = 1440;
      const height = 900;
      const ratio = devicePixelRatio;
      const canvas = document.createElement('canvas');
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      document.querySelector('#stage')!.appendChild(canvas);
      const context = canvas.getContext('2d', { willReadFrequently: config.willReadFrequently })!;
      const columns = config.nodes > 10000 ? 400 : 100;
      const cellX = 1400 / columns;
      const cellY = 860 / Math.ceil(config.nodes / columns);
      const colors = ['#7d6de8', '#48b39c', '#e49c52', '#539bd4', '#d66c96', '#acbd57', '#865cac', '#55b6c6'];
      const paths: { path: Path2D; color: string }[] = [];
      for (let i = 0; i < config.nodes; i++) {
        const path = new Path2D();
        path.roundRect(20 + (i % columns) * cellX, 20 + Math.floor(i / columns) * cellY, cellX * 0.78, cellY * 0.7, Math.min(2, cellY * 0.15));
        paths.push({ path, color: colors[i % colors.length] });
      }
      const draw = (shift: number): number => {
        const begin = performance.now();
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.fillStyle = '#1f2126';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.setTransform(ratio, 0, 0, ratio, shift * ratio, 0);
        for (const item of paths) {
          context.fillStyle = item.color;
          context.fill(item.path);
        }
        return performance.now() - begin;
      };
      const readback = (): number => {
        const begin = performance.now();
        context.getImageData(0, 0, 1, 1);
        return performance.now() - begin;
      };
      const frame = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(resolve));

      const result = { drawMs: [] as number[], readbackMs: [] as number[], intervalMs: [] as number[], idleReadbackMs: [] as number[], finalReadbackMs: 0 };
      let previous = await frame();
      for (let i = 0; i < frames; i++) {
        result.drawMs.push(draw(i % 2));
        if (config.readbackEveryFrame) {
          result.readbackMs.push(readback());
          result.idleReadbackMs.push(readback());
        }
        const now = await frame();
        result.intervalMs.push(now - previous);
        previous = now;
      }
      draw(0);
      result.finalReadbackMs = readback();
      canvas.remove();
      return result;
    },
    { config, frames },
  );
}

function medianOf(values: number[], from: number, to: number): number {
  return median(values.slice(from, to));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const frames = Number(args.frames ?? 200);
  const server = await startServer();
  const browser = await launchChrome(false);
  const passport = await collectPassport(browser, server.url, false);
  const out = args.out ?? join(RESULTS_DIR, machineSlug(passport), 'probes', `canvas2d-fence-${new Date().toISOString().slice(0, 10)}`);
  mkdirSync(out, { recursive: true });
  const configs: ProbeConfig[] = [];
  for (const nodes of [10000, 100000]) {
    for (const willReadFrequently of [false, true]) {
      for (const readbackEveryFrame of [true, false]) {
        configs.push({ nodes, willReadFrequently, readbackEveryFrame });
      }
    }
  }
  const results: unknown[] = [];
  try {
    for (const config of configs) {
      const { context, page, pageErrors } = await openBenchPage(browser, server.url);
      const consoleMessages: string[] = [];
      page.on('console', (message) => consoleMessages.push(`${message.type()}: ${message.text()}`));
      try {
        await browser.startTracing(page, { categories: ['blink', 'cc', 'gpu', 'disabled-by-default-devtools.timeline'] });
        const measured = await runInPage(page, config, frames);
        const trace = JSON.parse((await browser.stopTracing()).toString('utf8')) as { traceEvents: { name: string }[] };
        const canvasEvents = new Map<string, number>();
        for (const event of trace.traceEvents) {
          if (/canvas|readback|accelerat|software|getimagedata/i.test(event.name)) {
            canvasEvents.set(event.name, (canvasEvents.get(event.name) ?? 0) + 1);
          }
        }
        const summary = {
          config,
          drawMsFirst10: medianOf(measured.drawMs, 0, 10),
          drawMsLast50: medianOf(measured.drawMs, frames - 50, frames),
          readbackMsFirst10: measured.readbackMs.length ? medianOf(measured.readbackMs, 0, 10) : null,
          readbackMsLast50: measured.readbackMs.length ? medianOf(measured.readbackMs, frames - 50, frames) : null,
          idleReadbackMsMedian: measured.idleReadbackMs.length ? median(measured.idleReadbackMs) : null,
          finalReadbackMs: measured.finalReadbackMs,
          intervalMsMedian: median(measured.intervalMs),
          console: consoleMessages,
          pageErrors,
          canvasTraceEvents: Object.fromEntries(canvasEvents),
        };
        process.stdout.write(JSON.stringify(summary) + '\n');
        results.push({ ...summary, raw: measured });
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
  writeFileSync(join(out, 'canvas2d-fence.json'), JSON.stringify({ passport, frames, results }, null, 1));
  process.stdout.write(`Wrote ${join(out, 'canvas2d-fence.json')}\n`);
}

await main();
