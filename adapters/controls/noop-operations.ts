// Control: the Canvas 2D reference adapter with drag and edit doing nothing.
// Load and camera work. Verification must fail it on every drag and edit state.
import type { Adapter, AdapterOptions } from '../contract.ts';
import { create as createReference } from '../canvas2d/adapter.ts';

export async function create(options: AdapterOptions): Promise<Adapter> {
  const inner = await createReference(options);
  return {
    fenceKind: inner.fenceKind,
    load: (scene) => inner.load(scene),
    setCamera: (camera) => inner.setCamera(camera),
    select: (count) => inner.select(count),
    drag() {},
    edit() {},
    memory: () => inner.memory(),
    dispose: () => inner.dispose(),
  };
}
