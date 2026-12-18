import type { PathCommand } from './types.ts';
import { pathRandom } from './random.ts';

type Point = [number, number];

function lerp(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** A closed polygon whose corners are replaced by cubic curves. `cut` is the fraction of each edge used by a corner. */
function roundedPolygon(points: Point[], cut: number): PathCommand[] {
  const count = points.length;
  const before = points.map((p, i) => lerp(p, points[(i + count - 1) % count], cut));
  const after = points.map((p, i) => lerp(p, points[(i + 1) % count], cut));
  const commands: PathCommand[] = [['M', ...before[0]]];
  for (let i = 0; i < count; i++) {
    const control1 = lerp(before[i], points[i], 2 / 3);
    const control2 = lerp(after[i], points[i], 2 / 3);
    commands.push(['C', ...control1, ...control2, ...after[i]]);
    commands.push(['L', ...before[(i + 1) % count]]);
  }
  commands.push(['Z']);
  return commands;
}

/** An ellipse from four cubic arcs. `reverse` flips the winding direction. */
function oval(cx: number, cy: number, rx: number, ry: number, reverse = false): PathCommand[] {
  const k = 0.5522847498307936;
  const sy = reverse ? -1 : 1;
  return [
    ['M', cx + rx, cy],
    ['C', cx + rx, cy + sy * k * ry, cx + k * rx, cy + sy * ry, cx, cy + sy * ry],
    ['C', cx - k * rx, cy + sy * ry, cx - rx, cy + sy * k * ry, cx - rx, cy],
    ['C', cx - rx, cy - sy * k * ry, cx - k * rx, cy - sy * ry, cx, cy - sy * ry],
    ['C', cx + k * rx, cy - sy * ry, cx + rx, cy - sy * k * ry, cx + rx, cy],
    ['Z'],
  ];
}

/** Two ovals: the inner one is a hole under either fill rule. */
function ring(random: () => number, evenOdd: boolean): PathCommand[] {
  const rx = 0.13 + random() * 0.13;
  const ry = 0.16 + random() * 0.12;
  const innerX = 0.47 + random() * 0.06;
  const innerY = 0.47 + random() * 0.06;
  // Under nonzero the hole needs the opposite winding; under even-odd it
  // deliberately shares the outer winding, to exercise the rule itself.
  return [...oval(0.5, 0.5, 0.5, 0.5), ...oval(innerX, innerY, rx, ry, !evenOdd)];
}

/** Smooth closed outlines: two-sided leaves up to multi-lobed blobs. */
function organic(random: () => number): PathCommand[] {
  const count = 2 + Math.floor(random() * 17);
  const phase = random() * Math.PI * 2;
  const lobes = 2 + Math.floor(random() * 4);
  const amplitude = 0.04 + random() * 0.1;
  const points: Point[] = Array.from({ length: count }, (_, i) => {
    const angle = phase + (i / count) * Math.PI * 2;
    const radius = 0.4 + amplitude * Math.sin(angle * lobes + phase);
    return [0.5 + Math.cos(angle) * radius, 0.5 + Math.sin(angle) * radius];
  });
  if (count === 2) {
    const t = 0.2 + random() * 0.35;
    return [['M', 0, 0.5], ['C', t, 0, 1 - t, 0, 1, 0.5], ['C', 1 - t, 1, t, 1, 0, 0.5], ['Z']];
  }
  // A closed Catmull-Rom spline through the points, written as cubic curves.
  const commands: PathCommand[] = [['M', ...points[0]]];
  for (let i = 0; i < count; i++) {
    const previous = points[(i + count - 1) % count];
    const current = points[i];
    const next = points[(i + 1) % count];
    const afterNext = points[(i + 2) % count];
    commands.push([
      'C',
      current[0] + (next[0] - previous[0]) / 6,
      current[1] + (next[1] - previous[1]) / 6,
      next[0] - (afterNext[0] - current[0]) / 6,
      next[1] - (afterNext[1] - current[1]) / 6,
      ...next,
    ]);
  }
  commands.push(['Z']);
  return commands;
}

/** Rounded stars (star = true) and rounded regular polygons. */
function polygon(random: () => number, star: boolean): PathCommand[] {
  const count = star ? 2 * (4 + Math.floor(random() * 6)) : 3 + Math.floor(random() * 17);
  const phase = random() * Math.PI * 2;
  const inner = 0.35 + random() * 0.3;
  const points: Point[] = Array.from({ length: count }, (_, i) => {
    const angle = phase + (i / count) * Math.PI * 2;
    const radius = 0.5 * (star && i % 2 ? inner : 1);
    return [0.5 + Math.cos(angle) * radius, 0.5 + Math.sin(angle) * radius];
  });
  return roundedPolygon(points, 0.04 + random() * 0.2);
}

/** Parametric L, T, H and U silhouettes, so no font is involved. */
function letter(random: () => number): PathCommand[] {
  const t = 0.18 + random() * 0.23;
  const cross = 0.25 + random() * (0.65 - t);
  const letters: Point[][] = [
    [[0, 0], [t, 0], [t, 1 - t], [1, 1 - t], [1, 1], [0, 1]],
    [[0, 0], [1, 0], [1, t], [(1 + t) / 2, t], [(1 + t) / 2, 1], [(1 - t) / 2, 1], [(1 - t) / 2, t], [0, t]],
    [[0, 0], [t, 0], [t, cross], [1 - t, cross], [1 - t, 0], [1, 0], [1, 1], [1 - t, 1], [1 - t, cross + t], [t, cross + t], [t, 1], [0, 1]],
    [[0, 0], [t, 0], [t, 1 - t], [1 - t, 1 - t], [1 - t, 0], [1, 0], [1, 1], [0, 1]],
  ];
  let points = letters[Math.floor(random() * letters.length)];
  if (random() < 0.5) {
    points = points.map(([x, y]): Point => [y, x]);
  }
  return roundedPolygon(points, 0.03 + random() * 0.16);
}

/** Scales unit-space commands so their bounds fill exactly width × height. */
function fitToBox(commands: PathCommand[], width: number, height: number): PathCommand[] {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [, ...coords] of commands) {
    for (let i = 0; i < coords.length; i += 2) {
      xs.push(coords[i]);
      ys.push(coords[i + 1]);
    }
  }
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const dx = Math.max(...xs) - x0;
  const dy = Math.max(...ys) - y0;
  return commands.map(([op, ...coords]) => {
    const scaled = coords.map((value, i) => {
      const isY = i % 2 === 1;
      const unit = (value - (isY ? y0 : x0)) / (isY ? dy : dx);
      return Number((unit * (isY ? height : width)).toFixed(6));
    });
    return [op, ...scaled] as PathCommand;
  });
}

/** One closed design-like outline of 4–40 commands, scaled into the given box. */
export function pathGeometry(index: number, width: number, height: number, evenOdd = false): PathCommand[] {
  const random = pathRandom(index);
  let commands: PathCommand[];
  if (index % 17 === 0) {
    commands = ring(random, evenOdd);
  } else if (index % 4 === 0) {
    commands = organic(random);
  } else if (index % 4 === 1 || index % 4 === 2) {
    commands = polygon(random, index % 4 === 1);
  } else {
    commands = letter(random);
  }
  return fitToBox(commands, width, height);
}
