// The pixel check: two screenshots per participant and scene, one at the
// initial camera and one at 4× zoom on a fixed region, each compared with the
// Canvas 2D reference of the same view.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import type { Browser } from 'playwright-core';
import { REFERENCE_VARIANT, parseVariant } from '../adapters/registry.ts';
import { BACKGROUND } from '../harness/constants.ts';
import { screenshotViews, type ScreenshotView } from '../harness/results.ts';
import { openBenchPage } from './browser.ts';
import { comparePixels, type PixelDiff, type RgbaImage } from './pixel-diff.ts';
import { qualifyPixels, type Qualification } from './qualify.ts';

export interface PixelRecord {
  scene: string;
  view: ScreenshotView;
  variant: string;
  file: string | null;
  errors: string[];
  diff: PixelDiff | null;
  qualification: Qualification;
}

async function screenshot(browser: Browser, baseUrl: string, variant: string, scene: string, view: ScreenshotView): Promise<{ png: Buffer | null; errors: string[] }> {
  const { participant, backend } = parseVariant(variant);
  const { context, page, pageErrors } = await openBenchPage(browser, baseUrl);
  try {
    await page.evaluate(({ participant, backend, scene }) => globalThis.bench.start(participant, backend, scene), { participant, backend, scene });
    const { errors } = await page.evaluate((view) => globalThis.bench.prepareScreenshot(view), view);
    const png = await page.screenshot({ type: 'png' });
    return { png, errors: [...pageErrors, ...errors] };
  } catch (error) {
    return { png: null, errors: [...pageErrors, error instanceof Error ? error.message.split('\n')[0] : String(error)] };
  } finally {
    await context.close();
  }
}

function decode(png: Buffer): RgbaImage {
  const image = PNG.sync.read(png);
  return { width: image.width, height: image.height, data: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.length) };
}

/** Screenshots every variant of every scene in every view and compares each with the reference. Writes PNGs to `directory`. */
export async function checkPixels(browser: Browser, baseUrl: string, variants: string[], scenes: string[], directory: string): Promise<PixelRecord[]> {
  mkdirSync(directory, { recursive: true });
  const ordered = [REFERENCE_VARIANT, ...variants.filter((variant) => variant !== REFERENCE_VARIANT)];
  const records: PixelRecord[] = [];
  for (const scene of scenes) {
    for (const view of screenshotViews) {
      let reference: RgbaImage | null = null;
      for (const variant of ordered) {
        const shot = await screenshot(browser, baseUrl, variant, scene, view);
        let file: string | null = null;
        let diff: PixelDiff | null = null;
        if (shot.png) {
          file = `${scene}-${view}-${variant.replace(':', '-')}.png`;
          writeFileSync(join(directory, file), shot.png);
          const image = decode(shot.png);
          if (variant === REFERENCE_VARIANT) {
            reference = image;
          }
          if (reference) {
            diff = comparePixels(reference, image, BACKGROUND);
          }
        }
        const isReference = variant === REFERENCE_VARIANT;
        const errors = reference || isReference ? shot.errors : [...shot.errors, 'Reference screenshot missing'];
        const qualification = qualifyPixels(diff, isReference, errors, view);
        if (variants.includes(variant)) {
          records.push({ scene, view, variant, file, errors: shot.errors, diff, qualification });
        }
        const notes = qualification.notes.length ? ` (fidelity note: ${qualification.notes.join('; ')})` : '';
        process.stdout.write(`pixels ${scene} ${view} ${variant}: ${qualification.passed ? 'pass' : 'FAIL ' + qualification.failures.join('; ')}${notes}\n`);
      }
    }
  }
  return records;
}
