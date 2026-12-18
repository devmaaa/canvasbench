// Launches the installed Google Chrome through playwright-core. No browser is downloaded.

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { DEVICE_SCALE_FACTOR, VIEWPORT } from '../harness/constants.ts';

export const CHROME_ARGS = [
  // WebGPU is on by default on macOS and Windows, so participants run in the
  // browser users get. Linux still needs this flag.
  ...(process.platform === 'linux' ? ['--enable-unsafe-webgpu'] : []),
  // Without it performance.memory is bucketed and delayed.
  '--enable-precise-memory-info',
  // Keep timers and rAF running at full rate in a background or headless window.
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
];

/** `extraArgs` is for probes only (for example a software-canvas comparison); measurements use CHROME_ARGS alone. */
export async function launchChrome(headed: boolean, extraArgs: string[] = []): Promise<Browser> {
  return chromium.launch({ channel: 'chrome', headless: !headed, args: [...CHROME_ARGS, ...extraArgs] });
}

export interface BenchPage {
  context: BrowserContext;
  page: Page;
  pageErrors: string[];
  /** Console warnings and errors. Chrome reports canvas readback advice there. */
  consoleMessages: string[];
}

/** A fresh context (no shared cache, storage or GPU objects) with one page on the harness. */
export async function openBenchPage(browser: Browser, baseUrl: string): Promise<BenchPage> {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE_FACTOR });
  const page = await context.newPage();
  page.setDefaultTimeout(180_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('crash', () => pageErrors.push('Renderer process crashed'));
  const consoleMessages: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') consoleMessages.push(`${message.type()}: ${message.text()}`);
  });
  await page.goto(`${baseUrl}/`);
  await page.waitForFunction(() => typeof globalThis.bench === 'object');
  return { context, page, pageErrors, consoleMessages };
}

export async function collectGarbage(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send('HeapProfiler.collectGarbage');
  await session.detach();
}
