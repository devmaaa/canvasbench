// The pixel check and operation verification. For each scene and participant,
// one page visits every state of runner/verification.ts: the loaded scene, the
// zoomed view, and the drag and edit states. Each state is compared with the
// Canvas 2D reference's screenshot of the same state, and every state that
// moved nodes is also checked against the participant's own previous state
// (runner/motion-check.ts), which does not depend on the reference.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import type { Browser, Page } from 'playwright-core';
import type { Backend } from '../adapters/contract.ts';
import { REFERENCE_VARIANT } from '../adapters/registry.ts';
import { BACKGROUND, VIEWPORT } from '../harness/constants.ts';
import type { WorkCase } from '../harness/results.ts';
import type { Scene } from '../scenes/types.ts';
import { openBenchPage } from './browser.ts';
import { checkMotion, checkSame, type MotionCheck, type SameCheck } from './motion-check.ts';
import { SCENES_DIR } from './paths.ts';
import { comparePixels, type PixelDiff, type RgbaImage } from './pixel-diff.ts';
import { qualifyState, type Qualification } from './qualify.ts';
import { VERIFICATION_PIXEL_RATIO, verificationStates, type VerificationState, type VerifiedOperation } from './verification.ts';

export interface PixelRecord {
  scene: string;
  /** The verified state: "initial" and "zoomed" are the two views of the loaded scene; the others are operation states, for example "drag100 +12". */
  view: string;
  operation: VerifiedOperation;
  variant: string;
  file: string | null;
  errors: string[];
  /** Comparison with the reference's screenshot of the same state. */
  diff: PixelDiff | null;
  /** Reference-independent check against the participant's previous state; null for states that move no node. */
  motion: MotionCheck | null;
  /** Comparison with the state this one returns to; null when it returns to none. */
  same: SameCheck | null;
  /** How the change was finished (harness/work.ts). */
  workCase: WorkCase | null;
  qualification: Qualification;
}

export function readScene(name: string): Scene {
  return JSON.parse(readFileSync(join(SCENES_DIR, `${name}.json`), 'utf8')) as Scene;
}

export function decodePng(png: Buffer): RgbaImage {
  const image = PNG.sync.read(png);
  return { width: image.width, height: image.height, data: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.length) };
}

function splitVariant(variant: string): { participant: string; backend: Backend } {
  const [participant, backend] = variant.split(':');
  return { participant, backend: backend as Backend };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message.split('\n')[0] : String(error);
}

/** Takes a screenshot while adapter callbacks are held back, then releases them. */
async function heldScreenshot(page: Page): Promise<Buffer> {
  try {
    return await page.screenshot({ type: 'png' });
  } finally {
    await page.evaluate(() => globalThis.bench.verify.release());
  }
}

interface StateShot {
  state: VerificationState;
  png: Buffer | null;
  errors: string[];
  workCase: WorkCase | null;
}

/** Visits every state on one fresh page. Yields each screenshot as soon as it is taken. */
async function* visitStates(browser: Browser, baseUrl: string, variant: string, scene: string, states: VerificationState[]): AsyncGenerator<StateShot> {
  const { participant, backend } = splitVariant(variant);
  const { context, page, pageErrors } = await openBenchPage(browser, baseUrl);
  try {
    let failure: string | null = null;
    try {
      await page.evaluate(({ participant, backend, scene }) => globalThis.bench.start(participant, backend, scene), { participant, backend, scene });
    } catch (error) {
      failure = message(error);
    }
    for (const state of states) {
      if (failure) {
        yield { state, png: null, errors: [...pageErrors, failure], workCase: null };
        continue;
      }
      try {
        const applied = await page.evaluate((change) => globalThis.bench.verify.apply(change), state.change);
        const png = await heldScreenshot(page);
        yield { state, png, errors: [...pageErrors, ...applied.errors], workCase: applied.workCase };
      } catch (error) {
        failure = `${state.name}: ${message(error)}`;
        yield { state, png: null, errors: [...pageErrors, failure], workCase: null };
      }
    }
  } finally {
    await context.close();
  }
}

function fileName(scene: string, state: string, variant: string): string {
  return `${scene}-${state.replace(/\+/g, 'p').replace(/-(?=\d)/g, 'm').replace(/[^a-z0-9]+/gi, '-')}-${variant.replace(':', '-')}.png`;
}

/**
 * Verifies every variant on every scene and compares each state with the
 * reference. Writes the screenshots to `directory`. The reference runs first;
 * it is checked by the motion checks only.
 */
export async function checkPixels(browser: Browser, baseUrl: string, variants: string[], scenes: string[], directory: string): Promise<PixelRecord[]> {
  mkdirSync(directory, { recursive: true });
  const ordered = [REFERENCE_VARIANT, ...variants.filter((variant) => variant !== REFERENCE_VARIANT)];
  const view = { pixelRatio: VERIFICATION_PIXEL_RATIO, width: VIEWPORT.width * VERIFICATION_PIXEL_RATIO, height: VIEWPORT.height * VERIFICATION_PIXEL_RATIO };
  const records: PixelRecord[] = [];
  for (const scene of scenes) {
    const sceneData = readScene(scene);
    const states = verificationStates(sceneData);
    const referenceImages = new Map<string, RgbaImage>();
    for (const variant of ordered) {
      const isReference = variant === REFERENCE_VARIANT;
      // The participant's own earlier states that later states are compared with.
      const own = new Map<string, RgbaImage>();
      const kept = new Set(states.flatMap((state) => [state.motionFrom, state.sameAs]).filter((name) => name !== null));
      let failedStates = 0;
      for await (const shot of visitStates(browser, baseUrl, variant, scene, states)) {
        const { state } = shot;
        let file: string | null = null;
        let diff: PixelDiff | null = null;
        let motion: MotionCheck | null = null;
        let same: SameCheck | null = null;
        const errors = [...shot.errors];
        if (shot.png) {
          file = fileName(scene, state.name, variant);
          writeFileSync(join(directory, file), shot.png);
          const image = decodePng(shot.png);
          if (isReference) referenceImages.set(state.name, image);
          const reference = referenceImages.get(state.name);
          if (reference) diff = comparePixels(reference, image, BACKGROUND);
          else errors.push('Reference screenshot missing');
          const previous = state.motionFrom ? own.get(state.motionFrom) : undefined;
          const from = states.find((candidate) => candidate.name === state.motionFrom);
          if (previous && from) motion = checkMotion(sceneData, { ...view, camera: state.camera }, previous, image, from.offsets, state.offsets);
          else if (state.motionFrom) errors.push(`No screenshot of ${state.motionFrom} to compare with`);
          const returnedTo = state.sameAs ? own.get(state.sameAs) : undefined;
          if (returnedTo) same = checkSame(returnedTo, image);
          if (kept.has(state.name)) own.set(state.name, image);
        }
        const qualification = qualifyState({ state: state.name, operation: state.operation, limits: state.limits, diff, motion, same, sameAs: state.sameAs, isReference, errors });
        if (!qualification.passed) failedStates++;
        if (variants.includes(variant)) {
          records.push({ scene, view: state.name, operation: state.operation, variant, file, errors, diff, motion, same, workCase: shot.workCase, qualification });
        }
      }
      const variantRecords = records.filter((record) => record.scene === scene && record.variant === variant);
      const notes = [...new Set(variantRecords.flatMap((record) => record.qualification.notes))];
      const failures = variantRecords.flatMap((record) => record.qualification.failures);
      process.stdout.write(
        `pixels ${scene} ${variant}: ${failedStates === 0 ? 'pass' : `FAIL (${failedStates} of ${states.length} states) ${failures.slice(0, 4).join('; ')}${failures.length > 4 ? '; …' : ''}`}` +
          `${notes.length ? ` (fidelity notes: ${notes.join('; ')})` : ''}\n`,
      );
    }
  }
  return records;
}
