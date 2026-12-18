// npm run pixels [-- --participants=... --scenes=... --out=<dir>]
// Runs only the pixel check and operation verification (runner/screenshots.ts)
// and prints the numbers for every participant, scene and state. The full
// benchmark runs the same check itself. Writes to a git-ignored folder under
// .cache/ unless --out names another; committed results are never overwritten.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { allVariants, expandVariants } from '../adapters/registry.ts';
import { sceneNames } from '../scenes/types.ts';
import { listArg, parseArgs } from './args.ts';
import { launchChrome } from './browser.ts';
import { collectPassport, machineSlug } from './passport.ts';
import { CACHE_DIR } from './paths.ts';
import { printRecords } from './pixel-report.ts';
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
  const directory = args.out ?? join(CACHE_DIR, 'pixels', machineSlug(passport), new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(directory, { recursive: true });
  const records = await checkPixels(browser, server.url, variants, scenes, directory);
  writeFileSync(join(directory, 'pixels.json'), JSON.stringify({ passport, records }, null, 2) + '\n');
  printRecords(records);
  console.log(`Wrote ${directory}`);
} finally {
  await browser.close();
  await server.close();
}
