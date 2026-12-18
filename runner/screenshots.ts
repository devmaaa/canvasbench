// The pixel check: one screenshot per participant and scene at the initial
// camera, compared with the Canvas 2D reference.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import type { Browser } from 'playwright-core';
import { REFERENCE_VARIANT, parseVariant } from '../adapters/registry.ts';
import { BACKGROUND } from '../harness/constants.ts';
import { openBenchPage } from './browser.ts';
import { comparePixels, type PixelDiff, type RgbaImage } from './pixel-diff.ts';
import { qualifyPixels, type Qualification } from './qualify.ts';

export interface PixelRecord {
  scene: string;
  variant: string;
  file: string | null;
  errors: string[];
  diff: PixelDiff | null;
  qualification: Qualification;
}

async function screenshot(browser: Browser, baseUrl: string, variant: string, scene: string): Promise<{ png: Buffer | null; errors: string[] }> {
  const { participant, backend } = parseVariant(variant);
  const { context, page, pageErrors } = await openBenchPage(browser, baseUrl);
  try {
    await page.evaluate(({ participant, backend, scene }) => globalThis.bench.start(participant, backend, scene), { participant, backend, scene });
    const { errors } = await page.evaluate(() => globalThis.bench.prepareScreenshot());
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

/** Screenshots every variant of every scene and compares each with the reference. Writes PNGs to `directory`. */
export async function checkPixels(browser: Browser, baseUrl: string, variants: string[], scenes: string[], directory: string): Promise<PixelRecord[]> {
  mkdirSync(directory, { recursive: true });
  const ordered = [REFERENCE_VARIANT, ...variants.filter((variant) => variant !== REFERENCE_VARIANT)];
  const records: PixelRecord[] = [];
  for (const scene of scenes) {
    let reference: RgbaImage | null = null;
    for (const variant of ordered) {
      const shot = await screenshot(browser, baseUrl, variant, scene);
      let file: string | null = null;
      let diff: PixelDiff | null = null;
      if (shot.png) {
        file = `${scene}-${variant.replace(':', '-')}.png`;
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
      const qualification = qualifyPixels(diff, isReference, errors);
      if (variants.includes(variant)) {
        records.push({ scene, variant, file, errors: shot.errors, diff, qualification });
      }
      process.stdout.write(`pixels ${scene} ${variant}: ${qualification.passed ? 'pass' : 'FAIL ' + qualification.failures.join('; ')}\n`);
    }
  }
  return records;
}
