// Baseline: the raw Canvas 2D API, no library. Each node becomes a Path2D in
// world coordinates once, at load. Every frame clears the canvas and fills
// (and strokes) every path in scene order, with the camera as the context
// transform. No culling, no batching by colour: nothing a library could not do too.

import type { Adapter, AdapterOptions } from '../contract.ts';
import type { Camera, PathCommand, Scene, SceneNode } from '../../scenes/types.ts';

interface DrawItem {
  path: Path2D;
  fill: string | CanvasGradient | null;
  fillRule: CanvasFillRule;
  stroke: { color: string; width: number } | null;
}

function appendCommands(path: Path2D, commands: PathCommand[], x: number, y: number): void {
  for (const command of commands) {
    switch (command[0]) {
      case 'M':
        path.moveTo(x + command[1], y + command[2]);
        break;
      case 'L':
        path.lineTo(x + command[1], y + command[2]);
        break;
      case 'C':
        path.bezierCurveTo(x + command[1], y + command[2], x + command[3], y + command[4], x + command[5], y + command[6]);
        break;
      case 'Z':
        path.closePath();
        break;
    }
  }
}

function buildPath(node: SceneNode, x: number): Path2D {
  const path = new Path2D();
  if (node.type === 'ellipse') {
    path.ellipse(x + node.w / 2, node.y + node.h / 2, node.w / 2, node.h / 2, 0, 0, Math.PI * 2);
  } else if (node.type === 'path') {
    appendCommands(path, node.commands ?? [], x, node.y);
  } else {
    path.roundRect(x, node.y, node.w, node.h, node.radius ?? 0);
  }
  return path;
}

function getContext2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  // false is the specified default. Passing it explicitly matters only to Chrome's
  // readback heuristic: a canvas created without the attribute is moved to CPU
  // rasterisation after two getImageData calls, which the harness's readback
  // fence makes. Konva passes it explicitly too. See info.json.
  const context = canvas.getContext('2d', { willReadFrequently: false });
  if (!context) {
    throw new Error('Canvas 2D context unavailable');
  }
  return context;
}

/** The Canvas 2D drawing without frame scheduling. The adapter below schedules it; adapters/controls reuse it. */
export interface Canvas2dRenderer {
  load(scene: Scene): void;
  setCamera(camera: Camera): void;
  /** Moves node `index` to world x `x`. */
  moveNode(index: number, x: number): void;
  /** Scene x of node `index`. */
  sceneX(index: number): number;
  draw(): void;
  dispose(): void;
}

export function createRenderer(options: AdapterOptions): Canvas2dRenderer {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(options.width * options.pixelRatio);
  canvas.height = Math.round(options.height * options.pixelRatio);
  canvas.style.width = `${options.width}px`;
  canvas.style.height = `${options.height}px`;
  options.container.appendChild(canvas);
  const context = getContext2d(canvas);

  let nodes: SceneNode[] = [];
  let items: DrawItem[] = [];
  let camera: Camera = { x: 0, y: 0, zoom: 1 };

  function makeItem(node: SceneNode, x: number): DrawItem {
    let fill: DrawItem['fill'] = node.fill === false ? null : node.color;
    if (node.gradient) {
      const gradient = context.createLinearGradient(x, 0, x + node.w, 0);
      gradient.addColorStop(0, node.gradient[0]);
      gradient.addColorStop(1, node.gradient[1]);
      fill = gradient;
    }
    return {
      path: buildPath(node, x),
      fill,
      fillRule: node.fillRule ?? 'nonzero',
      stroke: node.stroke ?? null,
    };
  }

  return {
    load(scene) {
      nodes = scene.nodes;
      camera = scene.camera;
      items = scene.nodes.map((node) => makeItem(node, node.x));
    },
    setCamera(next) {
      camera = next;
    },
    moveNode(index, x) {
      items[index] = makeItem(nodes[index], x);
    },
    sceneX(index) {
      return nodes[index].x;
    },
    draw() {
      const ratio = options.pixelRatio;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = options.background;
      context.fillRect(0, 0, canvas.width, canvas.height);
      const scale = ratio * camera.zoom;
      context.setTransform(scale, 0, 0, scale, -camera.x * scale, -camera.y * scale);
      context.lineJoin = 'round';
      for (const item of items) {
        if (item.fill !== null) {
          context.fillStyle = item.fill;
          context.fill(item.path, item.fillRule);
        }
        if (item.stroke) {
          context.strokeStyle = item.stroke.color;
          context.lineWidth = item.stroke.width;
          context.stroke(item.path);
        }
      }
    },
    dispose() {
      canvas.remove();
    },
  };
}

export async function create(options: AdapterOptions): Promise<Adapter> {
  const renderer = createRenderer(options);
  let framePending = false;

  function draw(): void {
    framePending = false;
    renderer.draw();
  }

  function requestDraw(): void {
    if (!framePending) {
      framePending = true;
      requestAnimationFrame(draw);
    }
  }

  return {
    fenceKind: 'canvas2d-readback',
    load(next) {
      renderer.load(next);
      requestDraw();
    },
    setCamera(next) {
      renderer.setCamera(next);
      requestDraw();
    },
    select() {
      // Nothing to draw: selection only decides which nodes drag() moves.
    },
    drag(count, dx) {
      for (let i = 0; i < count; i++) {
        renderer.moveNode(i, renderer.sceneX(i) + dx);
      }
      requestDraw();
    },
    edit(index, x) {
      renderer.moveNode(index, x);
      requestDraw();
    },
    memory() {
      return {};
    },
    dispose() {
      renderer.dispose();
    },
  };
}
