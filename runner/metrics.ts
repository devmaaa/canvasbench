// The metrics the summary reports, where each one lives in a sample result,
// and whether its value depends on the fence kind.

import type { Operation, RunResult } from '../harness/results.ts';
import { median } from '../harness/stats.ts';

export interface MetricDefinition {
  key: string;
  label: string;
  unit: 'ms' | '%' | 'bytes';
  /** True when the value includes waiting on a fence, so rows with different fence kinds measure different things. */
  fenceDependent: boolean;
  read: (result: RunResult) => number | null | undefined;
}

function operationMetrics(operation: Operation, label: string): MetricDefinition[] {
  return [
    { key: `${operation}.mainThread.p50`, label: `${label} main thread p50`, unit: 'ms', fenceDependent: false, read: (r) => r.operations[operation]?.mainThreadMs.p50 },
    { key: `${operation}.mainThread.p95`, label: `${label} main thread p95`, unit: 'ms', fenceDependent: false, read: (r) => r.operations[operation]?.mainThreadMs.p95 },
    { key: `${operation}.mainThread.p99`, label: `${label} main thread p99`, unit: 'ms', fenceDependent: false, read: (r) => r.operations[operation]?.mainThreadMs.p99 },
    { key: `${operation}.interval.p95`, label: `${label} frame interval p95`, unit: 'ms', fenceDependent: false, read: (r) => r.operations[operation]?.intervalMs.p95 },
    { key: `${operation}.missed`, label: `${label} missed frames`, unit: '%', fenceDependent: false, read: (r) => r.operations[operation]?.missedPercent },
    { key: `${operation}.work.p50`, label: `${label} work p50`, unit: 'ms', fenceDependent: true, read: (r) => r.operations[operation]?.work?.workMs?.p50 },
    { key: `${operation}.work.p95`, label: `${label} work p95`, unit: 'ms', fenceDependent: true, read: (r) => r.operations[operation]?.work?.workMs?.p95 },
    { key: `${operation}.work.p99`, label: `${label} work p99`, unit: 'ms', fenceDependent: true, read: (r) => r.operations[operation]?.work?.workMs?.p99 },
  ];
}

/** Median of all idle fences of a sample, after load and at the end together. */
function idleFence(result: RunResult): number | null {
  const all = [...result.fence.idleMs.afterLoad, ...result.fence.idleMs.atEnd];
  return all.length ? median(all) : null;
}

export const metrics: MetricDefinition[] = [
  { key: 'fence.idle', label: 'Idle fence cost', unit: 'ms', fenceDependent: true, read: idleFence },
  { key: 'load.mainThread', label: 'Load main thread', unit: 'ms', fenceDependent: false, read: (r) => r.load.mainThreadMs },
  { key: 'load.work', label: 'Load work', unit: 'ms', fenceDependent: true, read: (r) => r.load.work.workMs },
  { key: 'load.presentedProxy', label: 'Load presented proxy', unit: 'ms', fenceDependent: true, read: (r) => r.load.presentedProxyMs },
  ...operationMetrics('panZoom', 'Pan+zoom'),
  ...operationMetrics('pan', 'Pan'),
  ...operationMetrics('zoom', 'Zoom'),
  ...operationMetrics('drag1', 'Drag 1'),
  ...operationMetrics('drag100', 'Drag 100'),
  { key: 'edit.mainThread.p50', label: 'Edit main thread p50', unit: 'ms', fenceDependent: false, read: (r) => r.edits.mainThreadMs.p50 },
  { key: 'edit.work.p50', label: 'Edit work p50', unit: 'ms', fenceDependent: true, read: (r) => r.edits.workMs?.p50 },
  { key: 'memory.jsHeap', label: 'JS heap after run', unit: 'bytes', fenceDependent: false, read: (r) => r.memory.jsHeapBytes },
  { key: 'memory.gpuEstimate', label: 'WebGPU bytes (estimate)', unit: 'bytes', fenceDependent: false, read: (r) => r.memory.gpuEstimatedBytes },
];

export function metricByKey(key: string): MetricDefinition {
  const metric = metrics.find((candidate) => candidate.key === key);
  if (!metric) throw new Error(`Unknown metric ${key}`);
  return metric;
}
