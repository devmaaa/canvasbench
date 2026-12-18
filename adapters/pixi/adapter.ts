// PixiJS: one Graphics object per node in one Container. The camera is the
// container transform. Rendering is explicit: the ticker is not started and
// every change is followed by app.render(), so frame main-thread time contains the render.

import { Application, Container, FillGradient, Graphics, GraphicsPath, RendererType } from 'pixi.js';
import type { Adapter, AdapterOptions } from '../contract.ts';
import type { Camera, PathCommand, SceneNode } from '../../scenes/types.ts';

function buildPath(commands: PathCommand[], detectHoles: boolean): GraphicsPath {
  // With detectHoles, Pixi treats a contour nested inside an earlier contour as
  // a hole. Every compound path in the scenes is an outer contour with one
  // inner contour, which both fill rules render as a hole.
  const path = new GraphicsPath(undefined, detectHoles);
  for (const command of commands) {
    switch (command[0]) {
      case 'M':
        path.moveTo(command[1], command[2]);
        break;
      case 'L':
        path.lineTo(command[1], command[2]);
        break;
      case 'C':
        path.bezierCurveTo(command[1], command[2], command[3], command[4], command[5], command[6]);
        break;
      case 'Z':
        path.closePath();
        break;
    }
  }
  return path;
}

function addOutline(graphics: Graphics, node: SceneNode, detectHoles: boolean): void {
  if (node.type === 'ellipse') {
    graphics.ellipse(node.w / 2, node.h / 2, node.w / 2, node.h / 2);
  } else if (node.type === 'path') {
    graphics.path(buildPath(node.commands ?? [], detectHoles));
  } else {
    graphics.roundRect(0, 0, node.w, node.h, node.radius ?? 0);
  }
}

function fillStyle(node: SceneNode): string | FillGradient {
  if (!node.gradient) {
    return node.color;
  }
  // Local texture space: (0, 0)–(1, 0) spans the node's own box from left to right.
  return new FillGradient({
    type: 'linear',
    start: { x: 0, y: 0 },
    end: { x: 1, y: 0 },
    colorStops: [
      { offset: 0, color: node.gradient[0] },
      { offset: 1, color: node.gradient[1] },
    ],
  });
}

function buildGraphics(node: SceneNode): Graphics {
  const graphics = new Graphics();
  if (node.fill !== false) {
    addOutline(graphics, node, true);
    graphics.fill(fillStyle(node));
  }
  if (node.stroke) {
    // A stroke chained after fill() reuses the fill's path, and Pixi does not
    // stroke the contours it detected as holes. The stroke therefore gets its
    // own path without hole detection, so every contour is outlined.
    addOutline(graphics, node, false);
    graphics.stroke({ width: node.stroke.width, color: node.stroke.color, join: 'round' });
  }
  graphics.position.set(node.x, node.y);
  return graphics;
}

export async function create(options: AdapterOptions): Promise<Adapter> {
  if (options.backend !== 'webgpu' && options.backend !== 'webgl') {
    throw new Error(`Pixi adapter has no backend ${options.backend}`);
  }
  const app = new Application();
  await app.init({
    width: options.width,
    height: options.height,
    resolution: options.pixelRatio,
    autoDensity: true,
    antialias: true,
    background: options.background,
    preference: options.backend,
    autoStart: false,
  });
  // Pixi falls back to the other backend when the preferred one fails. A
  // fallback would silently measure the wrong thing, so it is an error.
  const wanted = options.backend === 'webgpu' ? RendererType.WEBGPU : RendererType.WEBGL;
  if (app.renderer.type !== wanted) {
    app.destroy(true);
    throw new Error(`Pixi fell back from ${options.backend} to renderer type ${app.renderer.type}`);
  }
  app.stop();
  options.container.appendChild(app.canvas);

  const root = new Container();
  app.stage.addChild(root);
  let nodes: SceneNode[] = [];
  let objects: Graphics[] = [];

  function applyCamera(camera: Camera): void {
    root.scale.set(camera.zoom);
    root.position.set(-camera.x * camera.zoom, -camera.y * camera.zoom);
  }

  return {
    fenceKind: options.backend === 'webgpu' ? 'webgpu-submitted-work-done' : 'webgl2-fence-sync',
    load(next) {
      nodes = next.nodes;
      for (const child of root.removeChildren()) {
        child.destroy({ children: true });
      }
      objects = next.nodes.map(buildGraphics);
      // One at a time, as Container.addChild(...objects) does internally; spreading
      // 100,000 arguments would depend on the engine's argument limit.
      for (const object of objects) root.addChild(object);
      applyCamera(next.camera);
      app.render();
    },
    setCamera(camera) {
      applyCamera(camera);
      app.render();
    },
    select() {
      // Nothing to draw: selection only decides which nodes drag() moves.
    },
    drag(count, dx) {
      for (let i = 0; i < count; i++) {
        objects[i].x = nodes[i].x + dx;
      }
      app.render();
    },
    edit(index, x) {
      objects[index].x = x;
      app.render();
    },
    memory() {
      return {};
    },
    dispose() {
      app.destroy(true, { children: true, texture: true, textureSource: true });
    },
  };
}
