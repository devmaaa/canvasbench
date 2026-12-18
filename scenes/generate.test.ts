import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeGeneratedScenes, readManifest, sha256 } from './files.ts';
import { generateScenes, serializeScene } from './generate.ts';
import { sceneNames } from './types.ts';

test('every scene matches the committed manifest', () => {
  const manifest = readManifest();
  const { manifest: generated } = describeGeneratedScenes();
  for (const name of sceneNames) {
    assert.deepEqual(generated[name], manifest[name], name);
  }
});

test('generation is deterministic', () => {
  const first = generateScenes();
  const second = generateScenes();
  for (const name of sceneNames) {
    assert.equal(sha256(serializeScene(first[name])), sha256(serializeScene(second[name])), name);
  }
});

test('scenes have the documented contents', () => {
  const scenes = generateScenes();
  assert.equal(scenes.rects.nodes.length, 10000);
  assert.ok(scenes.rects.nodes.every((node) => node.type === 'rect' && !node.gradient));
  assert.equal(scenes.stress.nodes.length, 100000);

  const mixedTypes = scenes.mixed.nodes.map((node) => (node.gradient ? 'gradient' : node.type));
  for (const kind of ['rect', 'ellipse', 'path', 'gradient']) {
    assert.equal(mixedTypes.filter((type) => type === kind).length, 2500, kind);
  }

  const paths = scenes.paths.nodes;
  assert.equal(paths.length, 2500);
  assert.equal(new Set(paths.map((node) => JSON.stringify(node.commands))).size, 2500, 'every path is distinct');
  assert.ok(paths.every((node) => node.commands!.length >= 4 && node.commands!.length <= 40));
  assert.equal(paths.filter((node) => node.fillRule === 'evenodd').length, 358);
  assert.equal(paths.filter((node) => node.stroke && node.fill !== false).length, 486);
  assert.equal(paths.filter((node) => node.fill === false).length, 68);
});

test('every node starts inside the page', () => {
  for (const scene of Object.values(generateScenes())) {
    for (const node of scene.nodes) {
      assert.ok(node.x >= 0 && node.y >= 0 && node.x + node.w <= scene.width && node.y + node.h <= scene.height, `${scene.name} ${node.id}`);
    }
  }
});
