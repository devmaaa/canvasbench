// npm run summarize -- <result folder>
// Rebuilds summary.json and summary.md from the raw files in a result folder,
// using the newest noise-floor file for that folder's machine.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { latestNoiseFloor, type RunMeta } from './meta.ts';
import { floorFromNoiseFile } from './noise-floor.ts';
import { writeSummary } from './summary.ts';

const directory = process.argv[2];
if (!directory) {
  throw new Error('Usage: npm run summarize -- <result folder>');
}
const meta = JSON.parse(readFileSync(join(directory, 'meta.json'), 'utf8')) as RunMeta;
const noise = latestNoiseFloor(meta.machine, meta.options.runs, floorFromNoiseFile);
writeSummary(resolve(directory), meta, noise?.floor ?? null, noise?.file ?? null);
console.log(`Wrote ${join(directory, 'summary.md')}`);
