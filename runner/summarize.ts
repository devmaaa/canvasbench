// npm run summarize -- <result folder> [--calibration=<noise file>]
// Rebuilds summary.json and summary.md from the raw files of a session, judged
// with the calibration stored in its session.json. With --calibration, it
// judges with that noise file instead and writes summary.calibration-<name>.*
// next to the session's own summary, which stays as it is.

import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from './args.ts';
import type { RunMeta } from './meta.ts';
import { calibrationProblems } from './noise-floor.ts';
import { readCalibration } from './session/calibration.ts';
import { checkSession } from './session/check.ts';
import { writeSummary } from './summary.ts';

const positional = process.argv.slice(2).filter((item) => !item.startsWith('--'));
const args = parseArgs(process.argv.slice(2).filter((item) => item.startsWith('--')));
if (positional.length !== 1) {
  throw new Error('Usage: npm run summarize -- <result folder> [--calibration=<noise file>]');
}
const directory = resolve(positional[0]);
const meta = JSON.parse(readFileSync(join(directory, 'meta.json'), 'utf8')) as RunMeta;
const check = checkSession(directory, meta.options);

if (args.calibration) {
  const calibration = readCalibration(resolve(args.calibration));
  const notes = calibrationProblems(calibration.data, {
    powerSource: meta.passport.power.source,
    browserVersion: meta.passport.browser.version,
    refreshMs: meta.passport.page.refreshMs,
  }).map((problem) => `does not fit this session: ${problem}`);
  const name = `calibration-${basename(calibration.file, '.json')}`;
  const { markdownPath } = writeSummary({ directory, meta, check, calibration, calibrationOrigin: 'recalculation', calibrationNotes: notes }, name);
  console.log(`Wrote ${markdownPath}`);
} else {
  const manifest = check.manifest;
  const notes = manifest ? manifest.calibrationNotes : ['no session manifest, so no calibration of its own'];
  const { markdownPath, summary } = writeSummary({
    directory,
    meta,
    check,
    calibration: manifest?.calibration ?? null,
    calibrationOrigin: 'session',
    calibrationNotes: notes,
  });
  console.log(`Wrote ${markdownPath}`);
  if (!summary.session.complete) console.log(`Session incomplete: ${summary.session.problems.length} problem(s), listed at the top of the summary.`);
}
