// Control: draws like the Canvas 2D reference, but from an animation-frame
// loop started in create(), never in the change itself. A change only marks
// the scene dirty; the loop draws it in the next frame. The loop's callbacks
// are not scheduled by the change, so the harness fences right after the
// change, before the drawing (adapters/contract.ts). Every change is
// therefore shown one frame after the harness considered it finished.
import type { Adapter, AdapterOptions } from '../contract.ts';
import { createRenderer } from '../canvas2d/adapter.ts';

export async function create(options: AdapterOptions): Promise<Adapter> {
  const renderer = createRenderer(options);
  let dirty = false;
  let running = true;
  function tick(): void {
    if (!running) return;
    if (dirty) {
      dirty = false;
      renderer.draw();
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  return {
    fenceKind: 'canvas2d-readback',
    load(scene) {
      renderer.load(scene);
      dirty = true;
    },
    setCamera(camera) {
      renderer.setCamera(camera);
      dirty = true;
    },
    select() {},
    drag(count, dx) {
      for (let i = 0; i < count; i++) renderer.moveNode(i, renderer.sceneX(i) + dx);
      dirty = true;
    },
    edit(index, x) {
      renderer.moveNode(index, x);
      dirty = true;
    },
    memory: () => ({}),
    dispose() {
      running = false;
      renderer.dispose();
    },
  };
}
