// npm run pixels [-- --participants=... --scenes=... --out=<dir>]
// Runs only the pixel check (both views) and prints the difference numbers for every
// participant and scene. The full benchmark runs the same check itself.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { allVariants, expandVariants } from '../adapters/registry.ts';
import { sceneNames } from '../scenes/types.ts';
import { listArg, parseArgs } from './args.ts';
import { launchChrome } from './browser.ts';
import { collectPassport, machineSlug } from './passport.ts';
import { RESULTS_DIR } from './paths.ts';
import { checkPixels } from './screenshots.ts';
import { startServer } from './server.ts';

const args = parseArgs(process.argv.slice(2));
const variants = args.participants ? expandVariants(listArg(args.participants, [])) : allVariants();
const scenes = listArg(args.scenes, [...sceneNames]);
const headed = args.headed === 'true';

const server = await startServer();
const browser = await launchChrome(headed);
try {
  const passport = await collectPassport(browser, server.url, headed);
  const directory = args.out ?? join(RESULTS_DIR, machineSlug(passport), 'pixels', new Date().toISOString().slice(0, 10));
  mkdirSync(directory, { recursive: true });
  const records = await checkPixels(browser, server.url, variants, scenes, directory);
  writeFileSync(join(directory, 'pixels.json'), JSON.stringify({ passport, records }, null, 2) + '\n');
  console.log('scene   view     variant            blocks>8  blocks>16  blocks>32  maxBlock  ink ratio  mean diff  px>16    px>64');
  for (const record of records) {
    const diff = record.diff;
    if (!diff) {
      console.log(`${record.scene.padEnd(7)} ${record.view.padEnd(8)} ${record.variant.padEnd(18)} no comparison: ${record.errors.join('; ')}`);
      continue;
    }
    const percent = (value: number) => `${(value * 100).toFixed(3)}%`.padStart(9);
    console.log(
      `${record.scene.padEnd(7)} ${record.view.padEnd(8)} ${record.variant.padEnd(18)} ${percent(diff.blocksOver8)} ${percent(diff.blocksOver16)}  ${percent(diff.blocksOver32)}  ${diff.maxBlockDiff.toFixed(1).padStart(7)}  ${diff.inkRatio.toFixed(4).padStart(9)}  ${diff.meanPixelDiff.toFixed(3).padStart(9)} ${percent(diff.pixelsOver16)} ${percent(diff.pixelsOver64)}`,
    );
  }
  console.log(`Wrote ${directory}`);
} finally {
  await browser.close();
  await server.close();
}
