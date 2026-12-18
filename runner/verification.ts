// The states operation verification visits, in order, on one page per
// participant and scene. Each state is one change, settled like a timed change.
// METHODOLOGY.md, "Operation verification".

import { DEVICE_SCALE_FACTOR, VIEWPORT, ZOOMED_VIEW } from '../harness/constants.ts';
import type { ScreenshotView } from '../harness/results.ts';
import type { VerificationChange } from '../harness/verify.ts';
import type { Camera, Scene } from '../scenes/types.ts';
import { sceneBoxes, type Box } from './motion-check.ts';

export type VerifiedOperation = 'load' | 'camera' | 'drag1' | 'drag100' | 'edit';

export interface VerificationState {
  /** Unique within a scene, for example "drag100 +12". */
  name: string;
  operation: VerifiedOperation;
  change: VerificationChange;
  /** The camera in effect after the change. */
  camera: Camera;
  /** Pixel-check limits for the comparison with the reference. */
  limits: ScreenshotView;
  /** World x offset from the scene position of every node that is not at its scene position. */
  offsets: Map<number, number>;
  /** The state before this one, for the motion check; null when the change moves no node. */
  motionFrom: string | null;
  /** A state this one must reproduce exactly (a return to it); null when none. */
  sameAs: string | null;
}

/** Drag offsets in world px (the timed paths use 12·sin φ): the largest one, one on the other side, and the return to 0. */
export const DRAG_OFFSETS = [12, -6, 0];

/** The camera of the zoomed pixel-check view. */
export function zoomedCamera(initial: Camera): Camera {
  const zoom = initial.zoom * ZOOMED_VIEW.zoomFactor;
  return { x: ZOOMED_VIEW.centerX - VIEWPORT.width / 2 / zoom, y: ZOOMED_VIEW.centerY - VIEWPORT.height / 2 / zoom, zoom };
}

/**
 * A camera that shows nodes 0..count-1 at every x offset in `offsets`. The zoom
 * is the largest whole multiple of the initial zoom, up to the zoomed view's
 * 4×, at which all of them fit with a margin. A whole multiple keeps every
 * offset a whole number of device pixels, which the motion check needs. At 3×,
 * the smallest moved object (a `stress` rectangle, 2.73 × 2.4 world px) is
 * 16.4 × 14.4 device px, about one 16 × 16 block.
 */
export function detailCamera(scene: Scene, count: number, offsets: number[]): Camera {
  const boxes = sceneBoxes(scene);
  const margin = 4;
  let union: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let index = 0; index < count; index++) {
    const box = boxes[index];
    union = {
      x0: Math.min(union.x0, box.x0 + Math.min(...offsets)),
      y0: Math.min(union.y0, box.y0),
      x1: Math.max(union.x1, box.x1 + Math.max(...offsets)),
      y1: Math.max(union.y1, box.y1),
    };
  }
  const width = union.x1 - union.x0 + 2 * margin;
  const height = union.y1 - union.y0 + 2 * margin;
  const fit = Math.min(VIEWPORT.width / width, VIEWPORT.height / height) / scene.camera.zoom;
  const factor = Math.max(1, Math.min(ZOOMED_VIEW.zoomFactor, Math.floor(fit)));
  const zoom = scene.camera.zoom * factor;
  const centerX = (union.x0 + union.x1) / 2;
  const centerY = (union.y0 + union.y1) / 2;
  return { x: centerX - VIEWPORT.width / 2 / zoom, y: centerY - VIEWPORT.height / 2 / zoom, zoom };
}

function limitsFor(scene: Scene, camera: Camera): ScreenshotView {
  return camera.zoom > scene.camera.zoom ? 'zoomed' : 'initial';
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

/** Every verified state for `scene`, in the order the page visits them. */
export function verificationStates(scene: Scene): VerificationState[] {
  const states: VerificationState[] = [];
  const none = new Map<number, number>();
  const initial = scene.camera;
  states.push({ name: 'initial', operation: 'load', change: { load: true }, camera: initial, limits: 'initial', offsets: none, motionFrom: null, sameAs: null });
  const zoomed = zoomedCamera(initial);
  states.push({ name: 'zoomed', operation: 'camera', change: { camera: zoomed }, camera: zoomed, limits: 'zoomed', offsets: none, motionFrom: null, sameAs: null });

  for (const [operation, count] of [['drag1', 1], ['drag100', 100]] as const) {
    const camera = detailCamera(scene, count, DRAG_OFFSETS);
    const limits = limitsFor(scene, camera);
    const base = `${operation} base`;
    states.push({ name: base, operation, change: { select: count, camera }, camera, limits, offsets: none, motionFrom: null, sameAs: null });
    let previous = base;
    for (const dx of DRAG_OFFSETS) {
      const name = `${operation} ${signed(dx)}`;
      const offsets = new Map<number, number>();
      if (dx !== 0) for (let index = 0; index < count; index++) offsets.set(index, dx);
      states.push({ name, operation, change: { drag: { count, dx } }, camera, limits, offsets, motionFrom: previous, sameAs: dx === 0 ? base : null });
      previous = name;
    }
  }

  // The timed edits alternate node 0 between x + 2 and x + 1 (harness/protocol.ts, editX); the last state restores it.
  const firstX = scene.nodes[0].x;
  const editOffsets = [2, 1, 0];
  const camera = detailCamera(scene, 1, editOffsets);
  const limits = limitsFor(scene, camera);
  states.push({ name: 'edit base', operation: 'edit', change: { select: 0, camera }, camera, limits, offsets: none, motionFrom: null, sameAs: null });
  let previous = 'edit base';
  for (const dx of editOffsets) {
    const name = `edit x${signed(dx) === '0' ? '+0' : signed(dx)}`;
    const offsets = dx === 0 ? none : new Map([[0, dx]]);
    states.push({ name, operation: 'edit', change: { edit: { index: 0, x: firstX + dx } }, camera, limits, offsets, motionFrom: previous, sameAs: dx === 0 ? 'edit base' : null });
    previous = name;
  }
  return states;
}

export const VERIFICATION_PIXEL_RATIO = DEVICE_SCALE_FACTOR;
