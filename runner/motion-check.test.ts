import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene, SceneNode } from '../scenes/types.ts';
import { checkMotion, checkSame, nodeBox } from './motion-check.ts';
import type { RgbaImage } from './pixel-diff.ts';

const VIEW = { camera: { x: 0, y: 0, zoom: 1 }, pixelRatio: 2, width: 400, height: 120 };
const COLORS: [number, number, number][] = [
  [125, 109, 232],
  [72, 179, 156],
  [228, 156, 82],
];

/** A row of ten 10×6 world-px rects every 14 px, like the first row of `rects`. */
function rowScene(): Scene {
  const nodes: SceneNode[] = [];
  for (let i = 0; i < 10; i++) nodes.push({ id: i, x: 10 + i * 14, y: 10, w: 10, h: 6, radius: 0, color: '#000000', type: 'rect' });
  nodes.push({ id: 10, x: 10, y: 30, w: 10, h: 6, radius: 0, color: '#000000', type: 'rect' });
  return { name: 'rects', seed: 0, width: 200, height: 60, camera: VIEW.camera, nodes, font: '', fontSize: 0, images: [] };
}

/** Draws the scene in device pixels, nodes in order, each at its scene x plus its offset. */
function render(scene: Scene, offsets: Map<number, number>): RgbaImage {
  const { width, height, pixelRatio } = VIEW;
  const data = new Uint8Array(width * height * 4);
  for (let p = 0; p < data.length; p += 4) data.set([31, 33, 38, 255], p);
  scene.nodes.forEach((node, index) => {
    const x0 = (node.x + (offsets.get(index) ?? 0)) * pixelRatio;
    for (let y = node.y * pixelRatio; y < (node.y + node.h) * pixelRatio; y++) {
      for (let x = x0; x < x0 + node.w * pixelRatio; x++) data.set(COLORS[index % COLORS.length], (y * width + x) * 4);
    }
  });
  return { width, height, data };
}

function offsetsOf(count: number, dx: number): Map<number, number> {
  return new Map(Array.from({ length: count }, (_, index) => [index, dx]));
}

test('a correct drag passes: every moved node checked, nothing else changed', () => {
  const scene = rowScene();
  const result = checkMotion(scene, VIEW, render(scene, new Map()), render(scene, offsetsOf(10, 12)), new Map(), offsetsOf(10, 12));
  assert.equal(result.movedNodes, 10);
  assert.equal(result.checkedNodes, 10);
  assert.deepEqual(result.failedNodes, []);
  assert.equal(result.outsideChangedPixels, 0);
});

test('a drag that draws nothing new fails every moved node', () => {
  const scene = rowScene();
  const before = render(scene, new Map());
  const result = checkMotion(scene, VIEW, before, before, new Map(), offsetsOf(10, 12));
  assert.equal(result.failedNodes.length, 10);
  assert.equal(result.worstNodeMismatch, 1);
});

test('moving only the first node fails the others', () => {
  const scene = rowScene();
  const result = checkMotion(scene, VIEW, render(scene, new Map()), render(scene, offsetsOf(1, 12)), new Map(), offsetsOf(10, 12));
  // Node 0 fails too: node 1, which should have moved away, still covers its new place.
  for (let index = 1; index < 10; index++) assert.ok(result.failedNodes.includes(index), `node ${index}`);
});

test('moving by the wrong amount fails, and so does a change away from the moved nodes', () => {
  const scene = rowScene();
  const half = checkMotion(scene, VIEW, render(scene, new Map()), render(scene, offsetsOf(10, 6)), new Map(), offsetsOf(10, 12));
  assert.equal(half.failedNodes.length, 10);
  const strayed = checkMotion(scene, VIEW, render(scene, new Map()), render(scene, new Map([...offsetsOf(10, 12), [10, 3]])), new Map(), offsetsOf(10, 12));
  assert.deepEqual(strayed.failedNodes, []);
  assert.ok(strayed.outsideChangedPixels > 0);
});

test('a return to offset 0 is checked from the previous offset', () => {
  const scene = rowScene();
  const result = checkMotion(scene, VIEW, render(scene, offsetsOf(10, -6)), render(scene, new Map()), offsetsOf(10, -6), new Map());
  assert.deepEqual(result.failedNodes, []);
  assert.equal(result.checkedNodes, 10);
  assert.equal(checkSame(render(scene, new Map()), render(scene, new Map())).changedPixels, 0);
});

test('a movement that is not a whole number of device pixels is refused', () => {
  const scene = rowScene();
  assert.throws(() => checkMotion(scene, VIEW, render(scene, new Map()), render(scene, new Map()), new Map(), offsetsOf(1, 0.25)), /whole pixels/);
});

test('node boxes include curve control points and half the stroke', () => {
  const box = nodeBox({ id: 0, x: 10, y: 20, w: 8, h: 4, color: '#000000', type: 'path', commands: [['M', 0, 2], ['C', 1, -3, 7, 6, 8, 2], ['Z']], stroke: { color: '#000000', width: 2 } });
  assert.deepEqual(box, { x0: 9, y0: 16, x1: 19, y1: 27 });
});
