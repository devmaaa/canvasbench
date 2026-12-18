// Control: the Canvas 2D reference adapter, except that a drag moves only the
// first of the selected nodes. Verification must fail it on drag100 and pass
// it on drag1 and edit.
import type { Adapter, AdapterOptions } from '../contract.ts';
import { create as createReference } from '../canvas2d/adapter.ts';

export async function create(options: AdapterOptions): Promise<Adapter> {
  const inner = await createReference(options);
  return {
    fenceKind: inner.fenceKind,
    load: (scene) => inner.load(scene),
    setCamera: (camera) => inner.setCamera(camera),
    select: (count) => inner.select(count),
    drag: (count, dx) => inner.drag(Math.min(count, 1), dx),
    edit: (index, x) => inner.edit(index, x),
    memory: () => inner.memory(),
    dispose: () => inner.dispose(),
  };
}
