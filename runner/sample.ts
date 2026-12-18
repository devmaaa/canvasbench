// One timing sample: a fresh browser context, one participant, one scene.

import { freemem, loadavg } from 'node:os';
import type { Browser } from 'playwright-core';
import type { Backend } from '../adapters/contract.ts';
import type { RunOptions, RunResult, StartInfo } from '../harness/results.ts';
import { collectGarbage, openBenchPage } from './browser.ts';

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
  loadAverage: { before: number[]; after: number[] };
  freeMemoryBytes: { before: number; after: number };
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

export async function measureSample(browser: Browser, baseUrl: string, request: SampleRequest): Promise<SampleRecord> {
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
    loadAverage: { before: loadavg(), after: [] },
    freeMemoryBytes: { before: freemem(), after: 0 },
  };
  const { context, page, pageErrors } = await openBenchPage(browser, baseUrl);
  record.pageErrors = pageErrors;
  try {
    await collectGarbage(page);
    record.info = await page.evaluate(
      ({ participant, backend, scene }) => globalThis.bench.start(participant, backend, scene),
      { participant: request.participant, backend: request.backend, scene: request.scene },
    );
    await collectGarbage(page);
    record.result = await page.evaluate((options) => globalThis.bench.run(options), request.options);
  } catch (error) {
    record.error = error instanceof Error ? error.message.split('\n')[0] : String(error);
  } finally {
    await context.close();
  }
  record.loadAverage.after = loadavg();
  record.freeMemoryBytes.after = freemem();
  return record;
}
