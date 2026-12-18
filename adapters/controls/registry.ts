// Deliberately wrong adapters (and one right one under another name) for
// `npm run controls`. They are never participants: adapters/registry.ts does
// not list them, so no benchmark run or table includes them. The page can
// still load them by name (harness/protocol.ts, start).

import type { AdapterModule, Backend } from '../contract.ts';

export interface ControlEntry {
  backends: Backend[];
  load: () => Promise<AdapterModule>;
  /** What the control does wrong, and so which verified operations must fail. */
  expectedFailures: ('load' | 'camera' | 'drag1' | 'drag100' | 'edit')[];
  description: string;
}

export const controls: Record<string, ControlEntry> = {
  'noop-operations': {
    backends: ['canvas2d'],
    load: () => import('./noop-operations.ts'),
    expectedFailures: ['drag1', 'drag100', 'edit'],
    description: 'drag and edit do nothing',
  },
  'partial-drag': {
    backends: ['canvas2d'],
    load: () => import('./partial-drag.ts'),
    expectedFailures: ['drag100'],
    description: 'a drag moves 1 of the selected nodes',
  },
  'late-frame': {
    backends: ['canvas2d'],
    load: () => import('./late-frame.ts'),
    expectedFailures: ['load', 'camera', 'drag1', 'drag100', 'edit'],
    description: 'every change is drawn one frame after the harness fenced it',
  },
  'known-good': {
    backends: ['canvas2d'],
    load: () => import('./known-good.ts'),
    expectedFailures: [],
    description: 'the Canvas 2D reference under another name',
  },
};
