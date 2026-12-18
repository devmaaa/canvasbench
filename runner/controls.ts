// npm run controls [-- --scenes=rects,stress --out=<dir>]
//
// A correctness run, not a timing run. Runs operation verification
// (runner/screenshots.ts) on the deliberately wrong adapters in
// adapters/controls and on a correct one under another name, and exits
// non-zero unless each wrong one fails exactly the operations it breaks, for
// the reason it breaks them, and the correct one passes everything.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { controls } from '../adapters/controls/registry.ts';
import { listArg, parseArgs } from './args.ts';
import { launchChrome } from './browser.ts';
import { BUILD_INFO_PATH, CACHE_DIR, ROOT } from './paths.ts';
import { printRecords } from './pixel-report.ts';
import { checkEndState } from './qualify.ts';
import { measureSample } from './sample.ts';
import { checkPixels, type PixelRecord } from './screenshots.ts';
import { startServer } from './server.ts';
import type { VerifiedOperation } from './verification.ts';

function newestSource(directory: string): number {
  let newest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestSource(path) : entry.name.endsWith('.ts') || entry.name.endsWith('.html') ? statSync(path).mtimeMs : 0);
  }
  return newest;
}

/** Builds when there is no build or a page source is newer than it. */
function buildIfNeeded(): void {
  const built = existsSync(BUILD_INFO_PATH) ? statSync(BUILD_INFO_PATH).mtimeMs : 0;
  const sources = Math.max(...['harness', 'adapters', 'scenes'].map((folder) => newestSource(join(ROOT, folder))));
  if (built >= sources) return;
  console.log('Building: no build, or sources changed since the last one.');
  const result = spawnSync(process.execPath, [join(ROOT, 'runner', 'build.ts')], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('Build failed');
}

/** Any reason the reference-independent motion check gives (runner/qualify.ts, qualifyState). */
const MOTION_CHECK = /moved nodes are not drawn where the operation puts them|moved nodes could be checked|away from the moved nodes|the return did not restore it/;

/** The reason each control must fail each broken operation for. */
function expectedReason(control: string, operation: VerifiedOperation): RegExp {
  // A load or camera change that is not drawn yet leaves the screen blank or stale: the comparison with the reference fails.
  if (operation === 'load') return /initial view: (ink ratio|a block differs)/;
  if (operation === 'camera') return /zoomed view.*(ink ratio|a block differs)/;
  // Drag and edit must fail on the motion check, which does not depend on the reference. A late
  // adapter's earlier state is already stale, so its moved nodes may be uncheckable rather than
  // misplaced; any motion-check reason counts. The others must be caught as misplaced nodes.
  return control === 'late-frame' ? MOTION_CHECK : /moved nodes are not drawn where the operation puts them/;
}

const OPERATIONS: VerifiedOperation[] = ['load', 'camera', 'drag1', 'drag100', 'edit'];

interface Verdict {
  control: string;
  scene: string;
  ok: boolean;
  lines: string[];
}

function judge(control: string, scene: string, records: PixelRecord[]): Verdict {
  const expected = new Set(controls[control].expectedFailures);
  const lines: string[] = [];
  let ok = true;
  for (const operation of OPERATIONS) {
    const failures = records.filter((record) => record.operation === operation).flatMap((record) => record.qualification.failures);
    const failed = failures.length > 0;
    if (failed !== expected.has(operation)) {
      ok = false;
      lines.push(`  ${operation}: ${failed ? 'failed' : 'passed'}, expected ${expected.has(operation) ? 'failure' : 'pass'}${failed ? `: ${failures[0]}` : ''}`);
      continue;
    }
    const reason = expectedReason(control, operation);
    if (failed && !failures.some((failure) => reason.test(failure))) {
      ok = false;
      lines.push(`  ${operation}: failed, but not for the expected reason: ${failures[0]}`);
      continue;
    }
    lines.push(`  ${operation}: ${failed ? `failed as expected: ${failures.find((failure) => reason.test(failure))}` : 'passed'}`);
  }
  return { control, scene, ok, lines };
}

/**
 * The timed page's own check: one very short sample per control (not a
 * timing), judged only on its end-of-sample screenshot. A late adapter still
 * shows the state before the last restore there. Drag and edit doing nothing,
 * or moving too few nodes, leaves the scene as loaded at the end, so those
 * controls pass this check; operation verification is what catches them.
 */
async function judgeEndState(browser: Browser, baseUrl: string, control: string, scene: string): Promise<Verdict> {
  const sample = await measureSample(browser, baseUrl, {
    variant: `${control}:canvas2d`,
    participant: control,
    backend: 'canvas2d',
    scene,
    run: 0,
    order: 0,
    options: { durationMs: 100, dragDurationMs: 100, editSamples: 2, operations: ['drag1', 'drag100'], fencedFrames: 2 },
  });
  const failures = sample.error ? [sample.error] : checkEndState(sample);
  const expectFailure = control === 'late-frame';
  const failed = failures.length > 0;
  const ok = failed === expectFailure && (!failed || failures.some((failure) => /^End of sample, initial view/.test(failure)));
  const line = failed ? `failed${expectFailure ? ' as expected' : ''}: ${failures[0]}` : `passed${expectFailure ? ', expected failure' : ''}`;
  return { control, scene: `${scene}, end of a timed sample`, ok, lines: [`  end state: ${line}`] };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const scenes = listArg(args.scenes, ['rects', 'stress']);
  buildIfNeeded();
  const names = Object.keys(controls);
  const variants = names.map((name) => `${name}:canvas2d`);
  const directory = args.out ?? join(CACHE_DIR, 'controls', new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(directory, { recursive: true });

  const server = await startServer();
  const browser = await launchChrome(args.headed === 'true');
  let records: PixelRecord[];
  const endChecks: Verdict[] = [];
  try {
    records = await checkPixels(browser, server.url, variants, scenes, directory);
    for (const name of names) endChecks.push(await judgeEndState(browser, server.url, name, scenes[0]));
  } finally {
    await browser.close();
    await server.close();
  }
  writeFileSync(join(directory, 'pixels.json'), JSON.stringify(records, null, 2) + '\n');
  printRecords(records);

  const verdicts = [
    ...scenes.flatMap((scene) => names.map((name) => judge(name, scene, records.filter((record) => record.scene === scene && record.variant === `${name}:canvas2d`)))),
    ...endChecks,
  ];
  console.log('');
  for (const verdict of verdicts) {
    console.log(`${verdict.ok ? 'ok  ' : 'BAD '} ${verdict.control} on ${verdict.scene} (${controls[verdict.control].description})`);
    for (const line of verdict.lines) console.log(line);
  }
  console.log(`Wrote ${directory}`);
  if (verdicts.some((verdict) => !verdict.ok)) {
    console.log('Controls: FAILED. The verification does not separate wrong adapters from correct ones as expected.');
    process.exitCode = 1;
  } else {
    console.log('Controls: every wrong adapter failed for the expected reason, and the known-good one passed.');
  }
}

await main();
