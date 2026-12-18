// One timing sample: a fresh browser context, one participant, one scene.
// The page runs it in phases (start, load, blocks) so that the runner can
// force a garbage collection and read the JS heap after load and at the end.
// After the last phase, outside every timer, the runner takes a screenshot of
// the timed page and compares it with the scene as loaded (endState).

import { freemem, loadavg } from 'node:os';
import type { Browser, Page } from 'playwright-core';
import type { Backend } from '../adapters/contract.ts';
import { REFERENCE_VARIANT } from '../adapters/registry.ts';
import { BACKGROUND } from '../harness/constants.ts';
import type { RunOptions, RunResult, StartInfo } from '../harness/results.ts';
import { collectGarbage, openBenchPage } from './browser.ts';
import { describePower, type PowerState } from './passport.ts';
import { comparePixels, type PixelDiff, type RgbaImage } from './pixel-diff.ts';
import { decodePng } from './screenshots.ts';

/** The timed page's last frame, compared with the reference drawing of the scene as loaded. */
export interface EndState {
  /** Comparison with the reference's screenshot of the loaded scene at the initial camera. */
  diff: PixelDiff | null;
  /** Errors seen while taking it, including lost contexts reported after the last phase. */
  errors: string[];
}

export interface SampleRecord {
  variant: string;
  participant: string;
  backend: Backend;
  scene: string;
  run: number;
  /** Position of this sample within its run, 0-based. */
  order: number;
  startedAt: string;
  info: StartInfo | null;
  result: RunResult | null;
  error: string | null;
  pageErrors: string[];
  /** Console warnings and errors of the page. */
  consoleMessages: string[];
  /** Read before the page is opened, outside every timed part. */
  power: PowerState;
  loadAverage: { before: number[]; after: number[] };
  freeMemoryBytes: { before: number; after: number };
  /** Null when the sample failed before its end. */
  endState: EndState | null;
}

export interface SampleRequest {
  variant: string;
  participant: string;
  backend: Backend;
  scene: string;
  run: number;
  order: number;
  options: RunOptions;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message.split('\n')[0] : String(error);
}

async function heapAfterCollection(page: Page): Promise<number | null> {
  await collectGarbage(page);
  return page.evaluate(() => globalThis.bench.readMemory().jsHeapBytes);
}

/** Screenshot of the page while adapter callbacks are held back, so it shows the last finished frame. */
async function finishedFrame(page: Page): Promise<{ png: Buffer; errors: string[] }> {
  const errors = await page.evaluate(() => globalThis.bench.verify.freeze());
  try {
    return { png: await page.screenshot({ type: 'png' }), errors };
  } finally {
    await page.evaluate(() => globalThis.bench.verify.release());
  }
}

/** The reference participant's drawing of each scene as loaded, made once per scene on its own page. */
const referenceEnd = new Map<string, Promise<RgbaImage>>();

function referenceImage(browser: Browser, baseUrl: string, scene: string): Promise<RgbaImage> {
  const key = `${baseUrl} ${scene}`;
  let image = referenceEnd.get(key);
  if (!image) {
    image = (async () => {
      const [participant, backend] = REFERENCE_VARIANT.split(':');
      const { context, page } = await openBenchPage(browser, baseUrl);
      try {
        await page.evaluate((args) => globalThis.bench.start(args.participant, args.backend as Backend, args.scene), { participant, backend, scene });
        await page.evaluate(() => globalThis.bench.verify.apply({ load: true }));
        const png = await page.screenshot({ type: 'png' });
        return decodePng(png);
      } finally {
        await context.close();
      }
    })();
    referenceEnd.set(key, image);
    // A failed reference must not poison later samples.
    image.catch(() => referenceEnd.delete(key));
  }
  return image;
}

async function checkEnd(browser: Browser, baseUrl: string, page: Page, scene: string): Promise<EndState> {
  const end: EndState = { diff: null, errors: [] };
  try {
    const shot = await finishedFrame(page);
    end.errors.push(...shot.errors);
    const reference = await referenceImage(browser, baseUrl, scene);
    end.diff = comparePixels(reference, decodePng(shot.png), BACKGROUND);
  } catch (error) {
    end.errors.push(message(error));
  }
  return end;
}

export async function measureSample(browser: Browser, baseUrl: string, request: SampleRequest): Promise<SampleRecord> {
  const power = describePower();
  const record: SampleRecord = {
    variant: request.variant,
    participant: request.participant,
    backend: request.backend,
    scene: request.scene,
    run: request.run,
    order: request.order,
    startedAt: new Date().toISOString(),
    info: null,
    result: null,
    error: null,
    pageErrors: [],
    consoleMessages: [],
    power,
    loadAverage: { before: loadavg(), after: [] },
    freeMemoryBytes: { before: freemem(), after: 0 },
    endState: null,
  };
  const { context, page, pageErrors, consoleMessages } = await openBenchPage(browser, baseUrl);
  record.pageErrors = pageErrors;
  record.consoleMessages = consoleMessages;
  try {
    await collectGarbage(page);
    record.info = await page.evaluate(
      ({ participant, backend, scene }) => globalThis.bench.start(participant, backend, scene),
      { participant: request.participant, backend: request.backend, scene: request.scene },
    );
    await collectGarbage(page);
    const loaded = await page.evaluate(() => globalThis.bench.runLoad());
    const jsHeapAfterLoadBytes = await heapAfterCollection(page);
    const blocks = await page.evaluate((options) => globalThis.bench.runBlocks(options), request.options);
    const jsHeapBytes = await heapAfterCollection(page);
    const memory = await page.evaluate(() => globalThis.bench.readMemory());
    const result: RunResult = {
      load: loaded.load,
      operations: blocks.operations,
      edits: blocks.edits,
      fence: blocks.fence,
      memory: { jsHeapBytes, jsHeapAfterLoadBytes, gpuEstimatedBytes: memory.gpuEstimatedBytes, adapter: blocks.adapterMemory },
      deliberateContextLosses: blocks.deliberateContextLosses,
      errors: blocks.errors,
    };
    record.result = result;
    record.endState = await checkEnd(browser, baseUrl, page, request.scene);
  } catch (error) {
    record.error = message(error);
  } finally {
    await context.close();
  }
  record.loadAverage.after = loadavg();
  record.freeMemoryBytes.after = freemem();
  return record;
}
