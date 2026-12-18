// Konva: one Stage, one Layer, one Konva shape per node. The camera is the
// stage position and scale. Konva redraws automatically (autoDrawEnabled,
// on by default): a change schedules one layer draw in the next animation
// frame, which the harness counts as frame main-thread time.

import Konva from 'konva';
import type { Adapter, AdapterOptions } from '../contract.ts';
import type { Camera, PathCommand, SceneNode } from '../../scenes/types.ts';

function pathData(commands: PathCommand[]): string {
  return commands.map((command) => command.join(' ')).join(' ');
}

function buildShape(node: SceneNode): Konva.Shape {
  const fill = node.fill === false || node.gradient ? undefined : node.color;
  const gradient = node.gradient
    ? {
        fillLinearGradientStartPoint: { x: 0, y: 0 },
        fillLinearGradientEndPoint: { x: node.w, y: 0 },
        fillLinearGradientColorStops: [0, node.gradient[0], 1, node.gradient[1]],
      }
    : {};
  const stroke = node.stroke ? { stroke: node.stroke.color, strokeWidth: node.stroke.width, lineJoin: 'round' as const } : {};

  if (node.type === 'ellipse') {
    // Konva positions an ellipse by its centre; the offset puts (x, y) at the box corner like every other node.
    return new Konva.Ellipse({
      x: node.x,
      y: node.y,
      radiusX: node.w / 2,
      radiusY: node.h / 2,
      offsetX: -node.w / 2,
      offsetY: -node.h / 2,
      fill,
      ...gradient,
      ...stroke,
    });
  }
  if (node.type === 'path') {
    return new Konva.Path({
      x: node.x,
      y: node.y,
      data: pathData(node.commands ?? []),
      fill,
      fillRule: node.fillRule ?? 'nonzero',
      ...gradient,
      ...stroke,
    });
  }
  return new Konva.Rect({
    x: node.x,
    y: node.y,
    width: node.w,
    height: node.h,
    cornerRadius: node.radius ?? 0,
    fill,
    ...gradient,
    ...stroke,
  });
}

export async function create(options: AdapterOptions): Promise<Adapter> {
  const element = document.createElement('div');
  // Konva canvases are transparent; the page background shows through, as it
  // would in an application. The scene layer paints nothing else.
  element.style.background = options.background;
  options.container.appendChild(element);
  // Konva draws at Konva.pixelRatio, which defaults to window.devicePixelRatio.
  const stage = new Konva.Stage({ container: element, width: options.width, height: options.height });
  // Documented performance setting: no hit graph, because nothing here handles pointer events.
  const layer = new Konva.Layer({ listening: false });
  stage.add(layer);

  let nodes: SceneNode[] = [];
  let shapes: Konva.Shape[] = [];

  function applyCamera(camera: Camera): void {
    stage.scale({ x: camera.zoom, y: camera.zoom });
    stage.position({ x: -camera.x * camera.zoom, y: -camera.y * camera.zoom });
  }

  return {
    fenceKind: 'canvas2d-readback',
    load(next) {
      nodes = next.nodes;
      layer.destroyChildren();
      shapes = next.nodes.map(buildShape);
      // One at a time, as Layer.add(...shapes) does internally; spreading 100,000
      // arguments would depend on the engine's argument limit.
      for (const shape of shapes) layer.add(shape);
      applyCamera(next.camera);
    },
    setCamera(camera) {
      applyCamera(camera);
    },
    select() {
      // Nothing to draw: selection only decides which nodes drag() moves.
    },
    drag(count, dx) {
      for (let i = 0; i < count; i++) {
        shapes[i].x(nodes[i].x + dx);
      }
    },
    edit(index, x) {
      shapes[index].x(x);
    },
    memory() {
      return {};
    },
    dispose() {
      stage.destroy();
      element.remove();
    },
  };
}
