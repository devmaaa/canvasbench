// npm run probe:missing-object [-- --scenes=... --max-objects=1500 --out=<dir>]
//
// How much does one missing object change the zoomed pixel-check view? The
// zoomed view fails a row when a block differs by more than the missing-object
// limit (runner/qualify.ts); this probe gives the numbers that limit comes from.
//
// For each scene, on one page, the probe draws the zoomed view (ZOOMED_VIEW)
// the way the Canvas 2D adapter does, then once more for each object that lies
// wholly inside the view, leaving out that one object. It reads back the
// 16×16 blocks under the object and records the largest block-mean difference
// from the full drawing, as runner/pixel-diff.ts computes it. An object hidden
// under later objects changes little or nothing; such objects are counted, not
// excluded, so the smallest values show what the check can and cannot see.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND, VIEWPORT, ZOOMED_VIEW } from '../../harness/constants.ts';
import { median, percentile } from '../../harness/stats.ts';
import { sceneNames } from '../../scenes/types.ts';
import { listArg, parseArgs } from '../args.ts';
import { launchChrome, openBenchPage } from '../browser.ts';
import { BLOCK } from '../pixel-diff.ts';
import { collectPassport, machineSlug } from '../passport.ts';
import { RESULTS_DIR } from '../paths.ts';
import { startServer } from '../server.ts';

interface ObjectChange {
  id: number;
  type: string;
  /** Largest block-mean difference (largest channel) the missing object causes. */
  maxBlockDiff: number;
  /** Device-pixel size of the object's bounding box. */
  width: number;
  height: number;
}

interface ProbeInput {
  scene: string;
  background: string;
  block: number;
  viewport: { width: number; height: number };
  view: typeof ZOOMED_VIEW;
  maxObjects: number;
}

async function probeScene(input: ProbeInput): Promise<{ inView: number; whollyInView: number; measured: ObjectChange[] }> {
  type Command = ['M', number, number] | ['L', number, number] | ['C', number, number, number, number, number, number] | ['Z'];
  interface SceneNode {
    id: number;
    x: number;
    y: number;
    w: number;
    h: number;
    color: string;
    type: string;
    radius?: number;
    gradient?: [string, string];
    commands?: Command[];
    fillRule?: CanvasFillRule;
    stroke?: { color: string; width: number };
    fill?: false;
  }
  const scene = (await (await fetch(`/scenes/${input.scene}.json`)).json()) as { camera: { zoom: number }; nodes: SceneNode[] };
  const ratio = devicePixelRatio;
  const zoom = scene.camera.zoom * input.view.zoomFactor;
  const cameraX = input.view.centerX - input.viewport.width / 2 / zoom;
  const cameraY = input.view.centerY - input.viewport.height / 2 / zoom;
  const scale = ratio * zoom;

  const canvas = document.createElement('canvas');
  canvas.width = input.viewport.width * ratio;
  canvas.height = input.viewport.height * ratio;
  document.querySelector('#stage')!.appendChild(canvas);
  const context = canvas.getContext('2d', { willReadFrequently: false })!;

  // As adapters/canvas2d/adapter.ts builds and draws each node.
  function buildPath(node: SceneNode): Path2D {
    const path = new Path2D();
    if (node.type === 'ellipse') {
      path.ellipse(node.x + node.w / 2, node.y + node.h / 2, node.w / 2, node.h / 2, 0, 0, Math.PI * 2);
    } else if (node.type === 'path') {
      for (const c of node.commands ?? []) {
        if (c[0] === 'M') path.moveTo(node.x + c[1], node.y + c[2]);
        else if (c[0] === 'L') path.lineTo(node.x + c[1], node.y + c[2]);
        else if (c[0] === 'C') path.bezierCurveTo(node.x + c[1], node.y + c[2], node.x + c[3], node.y + c[4], node.x + c[5], node.y + c[6]);
        else path.closePath();
      }
    } else {
      path.roundRect(node.x, node.y, node.w, node.h, node.radius ?? 0);
    }
    return path;
  }

  // Device-pixel bounds: the node box, or the path's control points, plus half the stroke and one pixel of anti-aliasing.
  function bounds(node: SceneNode): [number, number, number, number] {
    let x0 = node.x;
    let y0 = node.y;
    let x1 = node.x + node.w;
    let y1 = node.y + node.h;
    for (const c of node.commands ?? []) {
      for (let i = 1; i + 1 < c.length; i += 2) {
        x0 = Math.min(x0, node.x + (c[i] as number));
        x1 = Math.max(x1, node.x + (c[i] as number));
        y0 = Math.min(y0, node.y + (c[i + 1] as number));
        y1 = Math.max(y1, node.y + (c[i + 1] as number));
      }
    }
    const pad = (node.stroke ? node.stroke.width / 2 : 0) * scale + 1;
    return [(x0 - cameraX) * scale - pad, (y0 - cameraY) * scale - pad, (x1 - cameraX) * scale + pad, (y1 - cameraY) * scale + pad];
  }

  const visible = scene.nodes
    .map((node) => ({ node, box: bounds(node) }))
    .filter(({ box }) => box[2] > 0 && box[3] > 0 && box[0] < canvas.width && box[1] < canvas.height);
  const items = visible.map(({ node }) => {
    let fill: string | CanvasGradient | null = node.fill === false ? null : node.color;
    if (node.gradient) {
      const gradient = context.createLinearGradient(node.x, 0, node.x + node.w, 0);
      gradient.addColorStop(0, node.gradient[0]);
      gradient.addColorStop(1, node.gradient[1]);
      fill = gradient;
    }
    return { path: buildPath(node), fill, fillRule: node.fillRule ?? 'nonzero', stroke: node.stroke ?? null };
  });

  function draw(skip: number): void {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = input.background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.setTransform(scale, 0, 0, scale, -cameraX * scale, -cameraY * scale);
    context.lineJoin = 'round';
    for (let i = 0; i < items.length; i++) {
      if (i === skip) continue;
      const item = items[i];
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
  }

  draw(-1);
  const reference = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const whole = visible
    .map((entry, index) => ({ ...entry, index }))
    .filter(({ box }) => box[0] >= 0 && box[1] >= 0 && box[2] <= canvas.width && box[3] <= canvas.height);
  const stride = Math.max(1, Math.ceil(whole.length / input.maxObjects));
  const measured: ObjectChange[] = [];
  for (let k = 0; k < whole.length; k += stride) {
    const { node, box, index } = whole[k];
    draw(index);
    const bx0 = Math.floor(box[0] / input.block) * input.block;
    const by0 = Math.floor(box[1] / input.block) * input.block;
    const bx1 = Math.min(canvas.width, Math.ceil(box[2] / input.block) * input.block);
    const by1 = Math.min(canvas.height, Math.ceil(box[3] / input.block) * input.block);
    const region = context.getImageData(bx0, by0, bx1 - bx0, by1 - by0).data;
    let largest = 0;
    for (let y = by0; y < by1; y += input.block) {
      for (let x = bx0; x < bx1; x += input.block) {
        const sums = [0, 0, 0];
        let count = 0;
        for (let py = y; py < Math.min(y + input.block, by1); py++) {
          for (let px = x; px < Math.min(x + input.block, bx1); px++) {
            const r = ((py - by0) * (bx1 - bx0) + (px - bx0)) * 4;
            const f = (py * canvas.width + px) * 4;
            for (let c = 0; c < 3; c++) sums[c] += reference[f + c] - region[r + c];
            count++;
          }
        }
        for (let c = 0; c < 3; c++) largest = Math.max(largest, Math.abs(sums[c]) / count);
      }
    }
    measured.push({ id: node.id, type: node.type, maxBlockDiff: largest, width: box[2] - box[0], height: box[3] - box[1] });
  }
  canvas.remove();
  return { inView: visible.length, whollyInView: whole.length, measured };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const scenes = listArg(args.scenes, [...sceneNames]);
  const maxObjects = Number(args['max-objects'] ?? 1500);
  const server = await startServer();
  const browser = await launchChrome(false);
  try {
    const passport = await collectPassport(browser, server.url, false);
    const out = args.out ?? join(RESULTS_DIR, machineSlug(passport), 'probes', `missing-object-${new Date().toISOString().slice(0, 10)}`);
    mkdirSync(out, { recursive: true });
    const results: unknown[] = [];
    console.log(`Zoomed view (${ZOOMED_VIEW.zoomFactor}×): largest block difference one missing object causes`);
    console.log('scene   in view  measured  min     p1      p5      p50     lowest objects (id type diff)');
    for (const scene of scenes) {
      const { context, page } = await openBenchPage(browser, server.url);
      try {
        const result = await page.evaluate(probeScene, { scene, background: BACKGROUND, block: BLOCK, viewport: VIEWPORT, view: ZOOMED_VIEW, maxObjects });
        const diffs = result.measured.map((entry) => entry.maxBlockDiff);
        const lowest = [...result.measured].sort((a, b) => a.maxBlockDiff - b.maxBlockDiff).slice(0, 5);
        const summary = {
          scene,
          inView: result.inView,
          whollyInView: result.whollyInView,
          measured: result.measured.length,
          min: Math.min(...diffs),
          p1: percentile(diffs, 0.01),
          p5: percentile(diffs, 0.05),
          p50: median(diffs),
          lowest,
        };
        results.push({ ...summary, objects: result.measured });
        const f = (value: number) => value.toFixed(1).padStart(6);
        console.log(
          `${scene.padEnd(7)} ${String(result.whollyInView).padStart(7)}  ${String(result.measured.length).padStart(8)}  ${f(summary.min)}  ${f(summary.p1)}  ${f(summary.p5)}  ${f(summary.p50)}   ${lowest.map((entry) => `${entry.id} ${entry.type} ${entry.maxBlockDiff.toFixed(1)}`).join(', ')}`,
        );
      } finally {
        await context.close();
      }
    }
    writeFileSync(join(out, 'missing-object.json'), JSON.stringify({ passport, view: ZOOMED_VIEW, maxObjects, results }, null, 1) + '\n');
    console.log(`Wrote ${join(out, 'missing-object.json')}`);
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
