// npm run scenes                    generate missing scene files and check them against the manifest
// npm run scenes -- --write-manifest  rewrite scenes/manifest.json from the generator (only when the scenes change on purpose)
import { writeFileSync } from 'node:fs';
import { describeGeneratedScenes, ensureSceneFiles, MANIFEST_PATH } from '../scenes/files.ts';
import { SCENES_DIR } from './paths.ts';

if (process.argv.includes('--write-manifest')) {
  const { manifest } = describeGeneratedScenes();
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n');
  console.log('Wrote', MANIFEST_PATH.pathname);
}

for (const check of ensureSceneFiles(SCENES_DIR)) {
  const state = check.matches ? 'ok' : 'MISMATCH';
  console.log(`${check.name.padEnd(7)} ${String(check.expected.nodes).padStart(6)} nodes  ${check.expected.sha256}  ${state}`);
}
