// npm run bench [-- options]
//   --participants=canvas2d,pixi,konva   participants or participant:backend pairs (default: all)
//   --aa=konva:canvas2d                  A/A control: one participant:backend measured under two row labels (+a, +b)
//   --scenes=rects,mixed,paths,stress    (default: all)
//   --runs=10                            runs per row
//   --duration=5000                      ms of each camera path
//   --drag-duration=1000                 ms of each drag path
//   --edits=12                           single edits per sample
//   --fenced-frames=60                   fenced frames per motion operation, in their own block, for work time (0: none)
//   --operations=panZoom,pan,zoom,drag1,drag100
//   --label=<name>                       result folder name (default: today's date, then -2, -3, … if taken)
//   --out=<dir>                          result folder (default: results/<machine>/<label>)
//   --resume                             continue the session in --label or --out: same build and options only
//   --headed                             visible browser window instead of headless
//
// A result folder is one session. Its session.json is written first and never
// changed; every sample file is created once and stamped with the session.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aaLabels, allVariants, expandVariants, parseVariant, REFERENCE_VARIANT, registry } from '../adapters/registry.ts';
import { allOperations, type Operation } from '../harness/results.ts';
import { checkSceneFiles, readManifest as readSceneManifest } from '../scenes/files.ts';
import { sceneNames } from '../scenes/types.ts';
import { listArg, parseArgs } from './args.ts';
import { launchChrome } from './browser.ts';
import type { BuildInfo } from './build.ts';
import { checkParticipantVersion, currentCommit, readParticipantInfo, type RunMeta, type RunOptionsRecord } from './meta.ts';
import { collectPassport, machineSlug } from './passport.ts';
import { BUILD_INFO_PATH, RESULTS_DIR, SCENES_DIR } from './paths.ts';
import { measureSample } from './sample.ts';
import { checkPixels, readScene } from './screenshots.ts';
import { startServer } from './server.ts';
import { verificationStates } from './verification.ts';
import { chooseCalibration } from './session/calibration.ts';
import { checkSession, type StampedSample } from './session/check.ts';
import { sessionDirectory } from './session/folder.ts';
import { hashBuild, hashSource } from './session/hash.ts';
import {
  expectedPixels,
  expectedSamples,
  readManifest,
  resumeProblems,
  runOrder,
  SAMPLE_STAMP_SCHEMA,
  SESSION_SCHEMA,
  writeManifest,
  type SessionManifest,
} from './session/manifest.ts';
import { writeSummary } from './summary.ts';

const PROTOCOL =
  'Per sample: fresh browser context; scene JSON fetched and parsed, adapter created and refresh measured before timing. ' +
  'Work time of a change (load, motion frame, edit): if the change scheduled adapter rAF callbacks, the change plus the time from the start of the first such callback to the end of the fence run right after them; ' +
  'otherwise the change to the end of a fence run right after it. Idle frame waiting is excluded. Load presented proxy = start of load to one rAF after its fence. ' +
  'Motion paths: per frame, synchronous mutation plus adapter rAF callback time (main thread), frames not fenced; then a separate block of fenced frames for work time. ' +
  'Edits: committed single-node move, main thread and work time. ' +
  'Idle fence cost measured after load and at the end. Variants interleaved; order reversed on odd runs.';

const DEFAULT_RUNS = 10;

function parseRows(args: Record<string, string>): { labels: string[]; variants: Record<string, string>; reference: string; aa: boolean } {
  if (args.aa) {
    if (args.participants) throw new Error('--aa and --participants cannot be combined: an A/A session measures one participant.');
    const labels = aaLabels(args.aa);
    return { labels, variants: Object.fromEntries(labels.map((label) => [label, args.aa])), reference: labels[0], aa: true };
  }
  const labels = args.participants ? expandVariants(listArg(args.participants, [])) : allVariants();
  return { labels, variants: Object.fromEntries(labels.map((label) => [label, label])), reference: REFERENCE_VARIANT, aa: false };
}

/** A sample file already written by this session; anything else stops a resume. */
function checkExistingSample(path: string, manifest: SessionManifest): void {
  const sample = JSON.parse(readFileSync(path, 'utf8')) as StampedSample;
  if (sample.session?.session !== manifest.id) {
    throw new Error(`${path} exists but was not written by session ${manifest.id}. Move it out of the folder before resuming.`);
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const resume = args.resume === 'true';
  const rows = parseRows(args);
  const scenes = listArg(args.scenes, [...sceneNames]);
  for (const scene of scenes) {
    if (!(sceneNames as readonly string[]).includes(scene)) throw new Error(`Unknown scene ${scene}`);
  }
  const operations = listArg(args.operations, [...allOperations]) as Operation[];
  for (const operation of operations) {
    if (!allOperations.includes(operation)) throw new Error(`Unknown operation ${operation}`);
  }
  const options: RunOptionsRecord = {
    variants: rows.labels,
    scenes,
    runs: Number(args.runs ?? DEFAULT_RUNS),
    durationMs: Number(args.duration ?? 5000),
    dragDurationMs: Number(args['drag-duration'] ?? 1000),
    editSamples: Number(args.edits ?? 12),
    operations,
    fencedFrames: Number(args['fenced-frames'] ?? 60),
  };
  const headed = args.headed === 'true';

  if (!existsSync(BUILD_INFO_PATH)) throw new Error('No production build. Run `npm run build` first.');
  const build = JSON.parse(readFileSync(BUILD_INFO_PATH, 'utf8')) as BuildInfo;
  const buildHash = hashBuild();
  const mismatched = checkSceneFiles(SCENES_DIR).filter((check) => scenes.includes(check.name) && !check.matches);
  if (mismatched.length) {
    throw new Error(`Scene files missing or different from the manifest: ${mismatched.map((check) => check.name).join(', ')}. Run \`npm run build\`.`);
  }
  const sceneManifest = readSceneManifest();
  const sceneDigests = Object.fromEntries(scenes.map((scene) => [scene, sceneManifest[scene as keyof typeof sceneManifest]]));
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
    const directory = sessionDirectory({
      machineDirectory: join(RESULTS_DIR, machine),
      label: args.label,
      out: args.out,
      resume,
      date: new Date().toISOString().slice(0, 10),
    });
    mkdirSync(join(directory, 'samples'), { recursive: true });

    let manifest: SessionManifest;
    let manifestSha256: string;
    if (resume) {
      const existing = readManifest(directory);
      if (!existing) throw new Error(`${directory} has no session.json; there is no session to resume.`);
      const problems = resumeProblems(existing.manifest, { options, variants: rows.variants, scenes: sceneDigests, build: buildHash });
      if (problems.length) throw new Error(`Cannot resume ${directory}: ${problems.join('; ')}.`);
      ({ manifest, sha256: manifestSha256 } = existing);
      console.log(`Resuming session ${manifest.id} in ${directory}`);
    } else {
      const choice = chooseCalibration(machine, {
        powerSource: passport.power.source,
        browserVersion: passport.browser.version,
        refreshMs: passport.page.refreshMs,
      });
      manifest = {
        schema: SESSION_SCHEMA,
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        machine,
        label: directory.split(/[\\/]/).at(-1)!,
        options,
        scenes: sceneDigests,
        reference: rows.reference,
        variants: rows.variants,
        aa: rows.aa,
        samples: expectedSamples(rows.labels, scenes, options.runs),
        pixels: expectedPixels(rows.labels, scenes, (scene) => verificationStates(readScene(scene)).map((state) => state.name)),
        source: { commit: currentCommit(), ...hashSource() },
        build: buildHash,
        calibration: choice.calibration,
        calibrationNotes: choice.notes,
      };
      manifestSha256 = writeManifest(directory, manifest);
      console.log(`Session ${manifest.id} in ${directory}`);
      if (!manifest.calibration) console.warn(`WARNING: no usable noise calibration (${choice.notes.join('; ')}). The summary will make no comparison.`);
    }

    const metaPath = join(directory, 'meta.json');
    const meta: RunMeta = existsSync(metaPath)
      ? (JSON.parse(readFileSync(metaPath, 'utf8')) as RunMeta)
      : {
          label: manifest.label,
          machine,
          startedAt: manifest.createdAt,
          finishedAt: null,
          source: { commit: manifest.source.commit, sourceHash: manifest.source.hash, buildHash: manifest.build.hash },
          options,
          passport,
          scenes: sceneDigests,
          build,
          participants,
          protocol: PROTOCOL,
        };
    if (resume) meta.resumedAt = [...(meta.resumedAt ?? []), new Date().toISOString()];
    writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n');
    if (!passport.page.crossOriginIsolated) console.warn('WARNING: the page is not cross-origin isolated; timer resolution is reduced.');

    for (const expected of manifest.samples) {
      const path = join(directory, 'samples', expected.file);
      if (existsSync(path)) {
        checkExistingSample(path, manifest);
        continue;
      }
      const currentBuild = hashBuild().hash;
      if (currentBuild !== manifest.build.hash) {
        throw new Error(`The build in dist/ changed during the session (${currentBuild.slice(0, 12)}, session ${manifest.build.hash.slice(0, 12)}). Stopped before ${expected.file}.`);
      }
      const variant = manifest.variants[expected.variant];
      const { participant, backend } = parseVariant(variant);
      const sample = await measureSample(browser, server.url, {
        variant: expected.variant,
        participant,
        backend,
        scene: expected.scene,
        run: expected.run,
        order: runOrder(manifest.options.variants, expected.run).indexOf(expected.variant),
        options: {
          durationMs: options.durationMs,
          dragDurationMs: options.dragDurationMs,
          editSamples: options.editSamples,
          operations,
          fencedFrames: options.fencedFrames,
        },
      });
      const stamped: StampedSample = {
        ...sample,
        session: { schema: SAMPLE_STAMP_SCHEMA, session: manifest.id, manifestSha256, build: currentBuild, sample: randomUUID() },
      };
      writeFileSync(path, JSON.stringify(stamped) + '\n', { flag: 'wx' });
      const result = sample.result;
      const status = sample.error ?? (result?.errors.length ? result.errors.join('; ') : 'ok');
      console.log(
        `run ${expected.run} ${expected.scene} ${expected.variant}: load main thread ${result?.load.mainThreadMs.toFixed(1) ?? '—'} ms, ` +
          `pan+zoom main thread p50 ${result?.operations.panZoom?.mainThreadMs.p50.toFixed(2) ?? '—'} ms, ` +
          `work p50 ${result?.operations.panZoom?.work?.workMs?.p50.toFixed(2) ?? '—'} ms — ${status}`,
      );
    }

    const pixelsPath = join(directory, 'pixels', 'pixels.json');
    if (!existsSync(pixelsPath)) {
      // In A/A mode both labels measure one variant, so it is screenshotted once and the record serves both rows.
      const measured = [...new Set(Object.values(manifest.variants))];
      const records = await checkPixels(browser, server.url, measured, scenes, join(directory, 'pixels'));
      const labelled = manifest.options.variants.flatMap((label) =>
        records.filter((record) => record.variant === manifest.variants[label]).map((record) => ({ ...record, variant: label })),
      );
      writeFileSync(pixelsPath, JSON.stringify(labelled, null, 2) + '\n', { flag: 'wx' });
    }

    meta.finishedAt = new Date().toISOString();
    writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n');
    const check = checkSession(directory, options);
    const { markdownPath, summary } = writeSummary({
      directory,
      meta,
      check,
      calibration: manifest.calibration,
      calibrationOrigin: 'session',
      calibrationNotes: manifest.calibrationNotes,
    });
    console.log(`Summary: ${markdownPath}`);
    if (!summary.session.complete) console.warn(`WARNING: the session is incomplete: ${summary.session.problems.join('; ')}`);
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
