import type { Scene, SceneName, SceneNode } from './types.ts';
import { SCENE_SEED, pathRandom, xorshift, type Random } from './random.ts';
import { pathGeometry } from './path-geometry.ts';

const PALETTE = ['#7d6de8', '#48b39c', '#e49c52', '#539bd4', '#d66c96', '#acbd57', '#865cac', '#55b6c6'];
const PAGE_WIDTH = 1440;
const PAGE_HEIGHT = 900;

// The lab this generator comes from also built text, shadow and image scenes
// from the same random stream, between `mixed` and `stress`. Those scenes are
// not part of this benchmark, but `stress` must still see the same random
// numbers, so the stream is advanced past their draws:
// text 2,200 colours + 2,200 strings, shadows 1,000 colours, images 500 colours.
const DRAWS_OF_SKIPPED_SCENES = 2200 + 2200 + 1000 + 500;

function pickColor(random: Random): string {
  return PALETTE[Math.floor(random() * PALETTE.length)];
}

/** A grid of `count` small shapes filling the page, one colour draw per node. */
function gridScene(name: 'rects' | 'mixed' | 'stress', count: number, columns: number, random: Random): Scene {
  const cellX = 1400 / columns;
  const cellY = 860 / Math.ceil(count / columns);
  const nodes: SceneNode[] = [];
  for (let i = 0; i < count; i++) {
    const node: SceneNode = {
      id: i,
      x: 20 + (i % columns) * cellX,
      y: 20 + Math.floor(i / columns) * cellY,
      w: cellX * 0.78,
      h: cellY * 0.7,
      radius: Math.min(2, cellY * 0.15),
      color: pickColor(random),
      type: 'rect',
    };
    if (name === 'mixed') {
      // Alternating primitives and paints, so batching by type cannot hide submission cost.
      node.type = (['rect', 'ellipse', 'path', 'rect'] as const)[i % 4];
      if (i % 4 === 3) {
        node.gradient = [node.color, PALETTE[(i + 3) % PALETTE.length]];
      }
      if (node.type === 'path') {
        const { w, h } = node;
        node.commands = [['M', 0, h * 0.7], ['C', w * 0.1, -h * 0.3, w * 0.7, h * 1.2, w, h * 0.3], ['L', w, h], ['L', 0, h], ['Z']];
      }
    }
    nodes.push(node);
  }
  return {
    name,
    seed: SCENE_SEED,
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT,
    camera: { x: 0, y: 0, zoom: 1 },
    nodes,
    font: 'Work Sans',
    fontSize: 14,
    images: [],
  };
}

/** 2,500 distinct closed paths of very different sizes, some stroked, some even-odd. */
function pathsScene(base: Scene): Scene {
  const nodes: SceneNode[] = [];
  for (let i = 0; i < 2500; i++) {
    const random = pathRandom(i, SCENE_SEED ^ 0x70617468);
    const size = random();
    let w: number;
    if (i % 499 === 0) {
      w = 300;
    } else if (i === 1) {
      w = 8;
    } else if (size < 0.8) {
      w = 8 + random() * 18;
    } else if (size < 0.98) {
      w = 18 + random() * 46;
    } else {
      w = 64 + random() * 100;
    }
    let h: number;
    if (i % 499 === 0) {
      h = 160 + random() * 140;
    } else if (i === 1) {
      h = 8;
    } else {
      h = Math.max(8, Math.min(300, w * (0.5 + random() * 0.5)));
    }
    const node: SceneNode = {
      id: i,
      x: Math.min(1420 - w, 20 + (i % 50) * 28),
      y: Math.min(880 - h, 20 + Math.floor(i / 50) * 17.2),
      w,
      h,
      color: pickColor(random),
      type: 'path',
      fillRule: i % 7 === 0 ? 'evenodd' : 'nonzero',
    };
    node.commands = pathGeometry(i, w, h, node.fillRule === 'evenodd');
    if (i % 5 === 0 || i % 37 === 0) {
      const strokeColor = PALETTE[(Math.floor(random() * PALETTE.length) + 3) % PALETTE.length];
      node.stroke = { color: strokeColor, width: Math.min(4, Math.max(0.6, Math.min(w, h) * 0.075)) };
    }
    if (i % 37 === 0) {
      node.fill = false;
    }
    nodes.push(node);
  }
  // Same page, camera and field order as `mixed`; only the name and nodes differ.
  return { ...base, name: 'paths', nodes };
}

/** Generates all scenes. The result is fully determined by the code: no clock, no environment. */
export function generateScenes(): Record<SceneName, Scene> {
  const random = xorshift(SCENE_SEED);
  const rects = gridScene('rects', 10000, 100, random);
  const mixed = gridScene('mixed', 10000, 100, random);
  for (let i = 0; i < DRAWS_OF_SKIPPED_SCENES; i++) {
    random();
  }
  const stress = gridScene('stress', 100000, 400, random);
  const paths = pathsScene(mixed);
  return { rects, mixed, paths, stress };
}

/** The exact bytes that are hashed and served. */
export function serializeScene(scene: Scene): string {
  return JSON.stringify(scene);
}
