import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ManifestEntry, SceneManifest, SceneName } from './types.ts';
import { sceneNames } from './types.ts';
import { generateScenes, serializeScene } from './generate.ts';

export const MANIFEST_PATH = new URL('./manifest.json', import.meta.url);

export function sha256(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function readManifest(): SceneManifest {
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as SceneManifest;
}

/** Generates every scene in memory and describes it as a manifest entry. */
export function describeGeneratedScenes(): { manifest: SceneManifest; json: Record<SceneName, string> } {
  const scenes = generateScenes();
  const manifest = {} as SceneManifest;
  const json = {} as Record<SceneName, string>;
  for (const name of sceneNames) {
    const text = serializeScene(scenes[name]);
    json[name] = text;
    manifest[name] = { nodes: scenes[name].nodes.length, bytes: Buffer.byteLength(text), sha256: sha256(text) };
  }
  return { manifest, json };
}

export interface SceneCheck {
  name: SceneName;
  expected: ManifestEntry;
  actual: ManifestEntry | null;
  matches: boolean;
}

/** Compares the scene files on disk with the committed manifest. */
export function checkSceneFiles(directory: string, manifest: SceneManifest = readManifest()): SceneCheck[] {
  return sceneNames.map((name) => {
    const path = join(directory, `${name}.json`);
    const expected = manifest[name];
    if (!existsSync(path)) {
      return { name, expected, actual: null, matches: false };
    }
    const bytes = readFileSync(path);
    const scene = JSON.parse(bytes.toString('utf8')) as { nodes: unknown[] };
    const actual = { nodes: scene.nodes.length, bytes: bytes.length, sha256: sha256(bytes) };
    return { name, expected, actual, matches: actual.sha256 === expected.sha256 && actual.bytes === expected.bytes };
  });
}

/**
 * Makes sure `directory` holds every scene with the committed digest,
 * generating the files that are missing or different. Throws if the generator
 * itself no longer produces the committed bytes.
 */
export function ensureSceneFiles(directory: string): SceneCheck[] {
  const before = checkSceneFiles(directory);
  if (before.every((check) => check.matches)) {
    return before;
  }
  const { manifest, json } = describeGeneratedScenes();
  const committed = readManifest();
  for (const name of sceneNames) {
    if (manifest[name].sha256 !== committed[name].sha256) {
      throw new Error(`Generated ${name} has digest ${manifest[name].sha256}, but the committed manifest says ${committed[name].sha256}.`);
    }
  }
  mkdirSync(directory, { recursive: true });
  for (const check of before) {
    if (!check.matches) {
      writeFileSync(join(directory, `${check.name}.json`), json[check.name]);
    }
  }
  return checkSceneFiles(directory);
}
