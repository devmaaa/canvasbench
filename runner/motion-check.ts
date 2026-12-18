// The reference-independent part of operation verification: did the nodes an
// operation moved really move, by the right amount, and did nothing else
// change? Pure functions on RGBA buffers and scene data, so the unit tests can
// feed synthetic images. METHODOLOGY.md, "Operation verification".
//
// For two screenshots of one participant, taken before and after a change
// that moves some nodes horizontally by a whole number of device pixels:
// - translation: wherever a moved node is the only node that can touch a
//   pixel, both before and after, the after-image must equal the before-image
//   shifted by the node's movement. A participant that did not move the node,
//   moved it by another amount or still shows the previous state fails there.
//   Only pixels where the shift makes a visible difference (the before-image
//   differs from its shifted self) count, so a uniform interior proves nothing.
// - outside: pixels that no moved node can touch, before or after, must not change.
// Which nodes can touch a pixel comes from the scene data: each node's bounding
// box (control points and half the stroke width included), plus an
// anti-aliasing margin, at its position in that state.

import type { Camera, Scene, SceneNode } from '../scenes/types.ts';
import type { RgbaImage } from './pixel-diff.ts';

/** Device pixels added around every node box for anti-aliasing. */
export const AA_MARGIN_PX = 2;
/** A pixel differs when its largest channel difference exceeds this (0–255). */
export const PIXEL_DIFF = 24;
/** A moved node can be checked when at least this many of its pixels are informative. */
export const MIN_INFORMATIVE_PIXELS = 16;
/** A checked node fails when more than this share of its informative pixels is wrong. */
export const MAX_NODE_MISMATCH = 0.05;
/** Pixels outside every moved node that may change: none. */
export const MAX_OUTSIDE_CHANGED_PIXELS = 0;

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** World-space box of a node at its scene position: shape, curve control points, half the stroke. */
export function nodeBox(node: SceneNode): Box {
  let x0 = 0;
  let y0 = 0;
  let x1 = node.w;
  let y1 = node.h;
  for (const command of node.commands ?? []) {
    for (let i = 1; i + 1 < command.length; i += 2) {
      const x = command[i] as number;
      const y = command[i + 1] as number;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  const half = node.stroke ? node.stroke.width / 2 : 0;
  return { x0: node.x + x0 - half, y0: node.y + y0 - half, x1: node.x + x1 + half, y1: node.y + y1 + half };
}

/** Node boxes at scene positions, computed once per scene. */
const boxCache = new WeakMap<Scene, Box[]>();
export function sceneBoxes(scene: Scene): Box[] {
  let boxes = boxCache.get(scene);
  if (!boxes) {
    boxes = scene.nodes.map(nodeBox);
    boxCache.set(scene, boxes);
  }
  return boxes;
}

export interface View {
  camera: Camera;
  /** Device pixels per CSS pixel. */
  pixelRatio: number;
  width: number;
  height: number;
}

/** Device-pixel rectangle [x0, x1) × [y0, y1) of a world box shifted by `dx`, with the margin, clipped to the image. */
function deviceRect(box: Box, dx: number, view: View): Box | null {
  const scale = view.camera.zoom * view.pixelRatio;
  const x0 = Math.max(0, Math.floor((box.x0 + dx - view.camera.x) * scale) - AA_MARGIN_PX);
  const y0 = Math.max(0, Math.floor((box.y0 - view.camera.y) * scale) - AA_MARGIN_PX);
  const x1 = Math.min(view.width, Math.ceil((box.x1 + dx - view.camera.x) * scale) + AA_MARGIN_PX);
  const y1 = Math.min(view.height, Math.ceil((box.y1 - view.camera.y) * scale) + AA_MARGIN_PX);
  return x0 < x1 && y0 < y1 ? { x0, y0, x1, y1 } : null;
}

/** For every pixel: how many node boxes cover it (0, 1 or 2 meaning "two or more"), and the last one. */
interface Coverage {
  count: Uint8Array;
  owner: Int32Array;
}

function coverage(boxes: Box[], offsets: ReadonlyMap<number, number>, view: View): Coverage {
  const count = new Uint8Array(view.width * view.height);
  const owner = new Int32Array(view.width * view.height);
  for (let index = 0; index < boxes.length; index++) {
    const rect = deviceRect(boxes[index], offsets.get(index) ?? 0, view);
    if (!rect) continue;
    for (let y = rect.y0; y < rect.y1; y++) {
      for (let p = y * view.width + rect.x0, end = y * view.width + rect.x1; p < end; p++) {
        if (count[p] < 2) count[p]++;
        owner[p] = index;
      }
    }
  }
  return { count, owner };
}

function channelDiff(a: Uint8Array, pa: number, b: Uint8Array, pb: number): number {
  return Math.max(Math.abs(a[pa] - b[pb]), Math.abs(a[pa + 1] - b[pb + 1]), Math.abs(a[pa + 2] - b[pb + 2]));
}

export interface NodeCheck {
  index: number;
  /** Pixels where the node alone can draw, before and after, and the shift changes the image. */
  informativePixels: number;
  /** Of those, pixels where the after-image is not the shifted before-image. */
  wrongPixels: number;
}

export interface MotionCheck {
  /** Nodes whose x differs between the two states. */
  movedNodes: number;
  /** Moved nodes with at least MIN_INFORMATIVE_PIXELS informative pixels. */
  checkedNodes: number;
  /** Checked nodes with more than MAX_NODE_MISMATCH of their informative pixels wrong. */
  failedNodes: number[];
  /** Largest wrong share over the checked nodes. */
  worstNodeMismatch: number;
  /** Fewest informative pixels of a checked node: how much evidence the weakest check had. */
  fewestInformativePixels: number | null;
  /** Pixels outside every moved node (before and after) that changed by more than PIXEL_DIFF. */
  outsideChangedPixels: number;
  /** Largest channel difference outside every moved node. */
  outsideMaxDiff: number;
  /** The failed nodes, with their numbers. */
  failures: NodeCheck[];
}

/**
 * Compares two screenshots of one participant. `before` and `after` give the
 * world x offset from the scene position of every node that is not at its
 * scene position in that state. Every movement must be a whole number of
 * device pixels, so that a correct renderer draws the moved node identically.
 */
export function checkMotion(
  scene: Scene,
  view: View,
  beforeImage: RgbaImage,
  afterImage: RgbaImage,
  before: ReadonlyMap<number, number>,
  after: ReadonlyMap<number, number>,
): MotionCheck {
  const boxes = sceneBoxes(scene);
  const scale = view.camera.zoom * view.pixelRatio;
  const moved = [...new Set([...before.keys(), ...after.keys()])].filter((index) => (before.get(index) ?? 0) !== (after.get(index) ?? 0)).sort((a, b) => a - b);
  const beforeCoverage = coverage(boxes, before, view);
  const afterCoverage = coverage(boxes, after, view);
  const width = view.width;
  const a = afterImage.data;
  const b = beforeImage.data;

  const nodes: NodeCheck[] = [];
  const movedMask = new Uint8Array(view.width * view.height);
  for (const index of moved) {
    const shiftWorld = (after.get(index) ?? 0) - (before.get(index) ?? 0);
    const shift = shiftWorld * scale;
    if (Math.abs(shift - Math.round(shift)) > 1e-6) {
      throw new Error(`Node ${index} moves by ${shift} device pixels; the check needs whole pixels`);
    }
    const s = Math.round(shift);
    for (const rect of [deviceRect(boxes[index], before.get(index) ?? 0, view), deviceRect(boxes[index], after.get(index) ?? 0, view)]) {
      if (!rect) continue;
      for (let y = rect.y0; y < rect.y1; y++) movedMask.fill(1, y * width + rect.x0, y * width + rect.x1);
    }
    const rect = deviceRect(boxes[index], after.get(index) ?? 0, view);
    let informativePixels = 0;
    let wrongPixels = 0;
    if (rect) {
      for (let y = rect.y0; y < rect.y1; y++) {
        for (let x = rect.x0; x < rect.x1; x++) {
          const sx = x - s;
          if (sx < 0 || sx >= width) continue;
          const p = y * width + x;
          const q = y * width + sx;
          if (afterCoverage.count[p] !== 1 || afterCoverage.owner[p] !== index) continue;
          if (beforeCoverage.count[q] !== 1 || beforeCoverage.owner[q] !== index) continue;
          // Informative: had the node not moved, this pixel would differ.
          if (channelDiff(b, q * 4, b, p * 4) <= PIXEL_DIFF) continue;
          informativePixels++;
          if (channelDiff(a, p * 4, b, q * 4) > PIXEL_DIFF) wrongPixels++;
        }
      }
    }
    nodes.push({ index, informativePixels, wrongPixels });
  }

  let outsideChangedPixels = 0;
  let outsideMaxDiff = 0;
  for (let p = 0; p < movedMask.length; p++) {
    if (movedMask[p]) continue;
    const difference = channelDiff(a, p * 4, b, p * 4);
    if (difference > outsideMaxDiff) outsideMaxDiff = difference;
    if (difference > PIXEL_DIFF) outsideChangedPixels++;
  }

  const checked = nodes.filter((node) => node.informativePixels >= MIN_INFORMATIVE_PIXELS);
  const share = (node: NodeCheck) => node.wrongPixels / node.informativePixels;
  const failed = checked.filter((node) => share(node) > MAX_NODE_MISMATCH);
  return {
    movedNodes: moved.length,
    checkedNodes: checked.length,
    failedNodes: failed.map((node) => node.index),
    worstNodeMismatch: checked.reduce((worst, node) => Math.max(worst, share(node)), 0),
    fewestInformativePixels: checked.length ? Math.min(...checked.map((node) => node.informativePixels)) : null,
    outsideChangedPixels,
    outsideMaxDiff,
    failures: failed,
  };
}

export interface SameCheck {
  changedPixels: number;
  maxDiff: number;
}

/** Two screenshots that must be identical (a return to an earlier state). */
export function checkSame(first: RgbaImage, second: RgbaImage): SameCheck {
  let changedPixels = 0;
  let maxDiff = 0;
  for (let p = 0; p < first.data.length; p += 4) {
    const difference = channelDiff(first.data, p, second.data, p);
    if (difference > maxDiff) maxDiff = difference;
    if (difference > PIXEL_DIFF) changedPixels++;
  }
  return { changedPixels, maxDiff };
}
