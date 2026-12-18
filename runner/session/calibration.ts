// Chooses the noise calibration a session is judged with. It is chosen once,
// when the session starts, and copied whole into the session manifest; a
// summary never looks for a newer one.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { calibrationProblems, type CalibrationContext } from '../noise-floor.ts';
import { RESULTS_DIR, ROOT } from '../paths.ts';
import { sha256 } from './hash.ts';

export interface Calibration {
  /** Path relative to the repository root, as it was when the session copied it. */
  file: string;
  sha256: string;
  /** The whole noise file. */
  data: unknown;
}

export interface CalibrationChoice {
  calibration: Calibration | null;
  /** Newer noise files that were passed over, and why; or why there is none. */
  notes: string[];
}

export function readCalibration(path: string): Calibration {
  const bytes = readFileSync(path);
  return { file: relative(ROOT, path), sha256: sha256(bytes), data: JSON.parse(bytes.toString('utf8')) as unknown };
}

/** The newest noise file of `machine` that fits the session's context. */
export function chooseCalibration(machine: string, context: CalibrationContext, resultsDirectory = RESULTS_DIR): CalibrationChoice {
  const directory = join(resultsDirectory, machine, 'noise');
  if (!existsSync(directory)) return { calibration: null, notes: [`no noise files in ${relative(ROOT, directory)}; run \`npm run noise\``] };
  const files = readdirSync(directory)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .reverse();
  const notes: string[] = [];
  for (const file of files) {
    let calibration: Calibration;
    try {
      calibration = readCalibration(join(directory, file));
    } catch (error) {
      notes.push(`${file}: unreadable (${(error as Error).message})`);
      continue;
    }
    const problems = calibrationProblems(calibration.data, context);
    if (problems.length === 0) return { calibration, notes };
    notes.push(`${basename(file)}: ${problems.join('; ')}`);
  }
  if (files.length === 0) notes.push(`no noise files in ${relative(ROOT, directory)}; run \`npm run noise\``);
  return { calibration: null, notes };
}
