// Operation verification, page side. The runner applies one change at a time
// (load, camera, drag or edit) and takes a screenshot after each. A change is
// settled exactly as a timed change is (measureWork: the change, the callbacks
// it scheduled, the fence). Then adapter callbacks are held back until the
// screenshot is taken, so it shows what a timed frame would have produced and
// nothing the adapter drew later. METHODOLOGY.md, "Operation verification".

import type { Camera } from '../scenes/types.ts';
import { freezeCallbacks, nextFrame, observed, releaseCallbacks } from './instrument.ts';
import { requireStarted } from './protocol.ts';
import type { WorkCase } from './results.ts';
import { measureWork } from './work.ts';

/** One change. `load` is exclusive; the others are applied in the order select, camera, drag, edit. */
export interface VerificationChange {
  load?: boolean;
  select?: number;
  camera?: Camera;
  drag?: { count: number; dx: number };
  edit?: { index: number; x: number };
}

export interface AppliedChange {
  workCase: WorkCase;
  errors: string[];
}

/** Applies `change`, settles it like a timed change and holds back adapter callbacks. Call release() after the screenshot. */
export async function apply(change: VerificationChange): Promise<AppliedChange> {
  const { adapter: target, scene: data } = requireStarted();
  // A timed change starts in a new frame too (measureChanges), unless it follows a change finished inside a frame.
  await nextFrame();
  const { sample } = await measureWork(() => {
    if (change.load) return target.load(data);
    if (change.select !== undefined) target.select(change.select);
    if (change.camera) target.setCamera(change.camera);
    if (change.drag) target.drag(change.drag.count, change.drag.dx);
    if (change.edit) target.edit(change.edit.index, change.edit.x);
  }, target.fenceKind);
  freezeCallbacks();
  return { workCase: sample.case, errors: [...observed.errors] };
}

/** Holds back adapter callbacks without a change, for a screenshot of the current state. */
export function freeze(): string[] {
  freezeCallbacks();
  return [...observed.errors];
}

export function release(): void {
  releaseCallbacks();
}
