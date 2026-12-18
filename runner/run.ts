// npm run bench [-- options]
//   --participants=canvas2d,pixi,konva   participants or participant:backend pairs (default: all)
//   --scenes=rects,mixed,paths,stress    (default: all)
//   --runs=7                             runs per row
//   --duration=5000                      ms of each camera path
//   --drag-duration=1000                 ms of each drag path
//   --edits=12                           single edits per sample
//   --fenced-frames=60                   fenced frames per motion operation, in their own block, for work time (0: none)
//   --operations=panZoom,pan,zoom,drag1,drag100
//   --label=<name>                       result folder suffix (default: today's date)
//   --out=<dir>                          result folder (default: results/<machine>/<label>)
//   --headed                             visible browser window instead of headless
//
// Writes raw samples as they finish, so an interrupted run keeps its data.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { allVariants, expandVariants, parseVariant, registry } from '../adapters/registry.ts';
import { allOperations, type Operation } from '../harness/results.ts';
import { readManifest, checkSceneFiles } from '../scenes/files.ts';
import { sceneNames } from '../scenes/types.ts';
import { listArg, parseArgs } from './args.ts';
import { launchChrome } from './browser.ts';
import type { BuildInfo } from './build.ts';
import { checkParticipantVersion, latestNoiseFloor, readParticipantInfo, sourceState, type RunMeta } from './meta.ts';
import { floorFromNoiseFile } from './noise-floor.ts';
import { collectPassport, machineSlug } from './passport.ts';
import { BUILD_INFO_PATH, RESULTS_DIR, SCENES_DIR } from './paths.ts';
import { measureSample } from './sample.ts';
import { checkPixels } from './screenshots.ts';
import { startServer } from './server.ts';
import { writeSummary } from './summary.ts';

const PROTOCOL =
  'Per sample: fresh browser context; scene JSON fetched and parsed, adapter created and refresh measured before timing. ' +
  'Work time of a change (load, motion frame, edit): if the change scheduled adapter rAF callbacks, the change plus the time from the start of the first such callback to the end of the fence run right after them; ' +
  'otherwise the change to the end of a fence run right after it. Idle frame waiting is excluded. Load presented proxy = start of load to one rAF after its fence. ' +
  'Motion paths: per frame, synchronous mutation plus adapter rAF callback time (main thread), frames not fenced; then a separate block of fenced frames for work time. ' +
  'Edits: committed single-node move, main thread and work time. ' +
  'Idle fence cost measured after load and at the end. Variants interleaved; order reversed on odd runs.';

function sampleFileName(scene: string, variant: string, run: number): string {
  return `${scene}--${variant.replace(':', '-')}--run-${run}.json`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const variants = args.participants ? expandVariants(listArg(args.participants, [])) : allVariants();
  const scenes = listArg(args.scenes, [...sceneNames]);
  for (const scene of scenes) {
    if (!(sceneNames as readonly string[]).includes(scene)) throw new Error(`Unknown scene ${scene}`);
  }
  const operations = listArg(args.operations, [...allOperations]) as Operation[];
  for (const operation of operations) {
    if (!allOperations.includes(operation)) throw new Error(`Unknown operation ${operation}`);
  }
  const options = {
    variants,
    scenes,
    runs: Number(args.runs ?? 7),
    durationMs: Number(args.duration ?? 5000),
    dragDurationMs: Number(args['drag-duration'] ?? 1000),
    editSamples: Number(args.edits ?? 12),
    operations,
    fencedFrames: Number(args['fenced-frames'] ?? 60),
  };
  const headed = args.headed === 'true';

  if (!existsSync(BUILD_INFO_PATH)) throw new Error('No production build. Run `npm run build` first.');
  const build = JSON.parse(readFileSync(BUILD_INFO_PATH, 'utf8')) as BuildInfo;
  const mismatched = checkSceneFiles(SCENES_DIR).filter((check) => scenes.includes(check.name) && !check.matches);
  if (mismatched.length) {
    throw new Error(`Scene files missing or different from the manifest: ${mismatched.map((check) => check.name).join(', ')}. Run \`npm run build\`.`);
  }
  const participants = Object.fromEntries(
    Object.keys(registry).map((name) => {
      const info = readParticipantInfo(name);
      checkParticipantVersion(name, info);
      return [name, info];
    }),
  );

  const server = await startServer();
  const browser = await launchChrome(headed);
  try {
    const passport = await collectPassport(browser, server.url, headed);
    const machine = machineSlug(passport);
    const label = args.label ?? new Date().toISOString().slice(0, 10);
    const directory = args.out ?? join(RESULTS_DIR, machine, label);
    mkdirSync(join(directory, 'samples'), { recursive: true });
    const manifest = readManifest();
    const meta: RunMeta = {
      label,
      machine,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      source: sourceState(),
      options,
      passport,
      scenes: Object.fromEntries(scenes.map((scene) => [scene, manifest[scene as keyof typeof manifest]])),
      build,
      participants,
      protocol: PROTOCOL,
    };
    writeFileSync(join(directory, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
    console.log(`Writing to ${directory}`);
    if (!passport.page.crossOriginIsolated) console.warn('WARNING: the page is not cross-origin isolated; timer resolution is reduced.');

    for (let run = 0; run < options.runs; run++) {
      const order = run % 2 === 1 ? [...variants].reverse() : variants;
      for (const scene of scenes) {
        for (const [position, variant] of order.entries()) {
          const { participant, backend } = parseVariant(variant);
          const sample = await measureSample(browser, server.url, {
            variant,
            participant,
            backend,
            scene,
            run,
            order: position,
            options: {
              durationMs: options.durationMs,
              dragDurationMs: options.dragDurationMs,
              editSamples: options.editSamples,
              operations,
              fencedFrames: options.fencedFrames,
            },
          });
          writeFileSync(join(directory, 'samples', sampleFileName(scene, variant, run)), JSON.stringify(sample) + '\n');
          const result = sample.result;
          const status = sample.error ?? (result?.errors.length ? result.errors.join('; ') : 'ok');
          console.log(
            `run ${run} ${scene} ${variant}: load main thread ${result?.load.mainThreadMs.toFixed(1) ?? '—'} ms, ` +
              `pan+zoom main thread p50 ${result?.operations.panZoom?.mainThreadMs.p50.toFixed(2) ?? '—'} ms, ` +
              `work p50 ${result?.operations.panZoom?.work?.workMs?.p50.toFixed(2) ?? '—'} ms — ${status}`,
          );
        }
      }
    }

    const pixels = await checkPixels(browser, server.url, variants, scenes, join(directory, 'pixels'));
    writeFileSync(join(directory, 'pixels', 'pixels.json'), JSON.stringify(pixels, null, 2) + '\n');

    meta.finishedAt = new Date().toISOString();
    writeFileSync(join(directory, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
    const noise = latestNoiseFloor(machine, options.runs, floorFromNoiseFile);
    writeSummary(directory, meta, noise?.floor ?? null, noise?.file ?? null);
    console.log(`Summary: ${join(directory, 'summary.md')}`);
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
