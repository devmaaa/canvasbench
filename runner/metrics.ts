// The metrics the summary reports, where each one lives in a sample result,
// and whether its value depends on the fence kind.

import type { RunResult } from '../harness/results.ts';

export interface MetricDefinition {
  key: string;
  label: string;
  unit: 'ms' | '%' | 'bytes';
  /** True when the value includes waiting on a fence, so rows with different fence kinds measure different things. */
  fenceDependent: boolean;
  read: (result: RunResult) => number | null | undefined;
}

function operationMetrics(operation: 'panZoom' | 'pan' | 'zoom' | 'drag1' | 'drag100', label: string): MetricDefinition[] {
  return [
    { key: `${operation}.cpu.p50`, label: `${label} CPU p50`, unit: 'ms', fenceDependent: false, read: (r) => r.operations[operation]?.cpuMs.p50 },
    { key: `${operation}.cpu.p95`, label: `${label} CPU p95`, unit: 'ms', fenceDependent: false, read: (r) => r.operations[operation]?.cpuMs.p95 },
    { key: `${operation}.cpu.p99`, label: `${label} CPU p99`, unit: 'ms', fenceDependent: false, read: (r) => r.operations[operation]?.cpuMs.p99 },
    { key: `${operation}.interval.p95`, label: `${label} frame interval p95`, unit: 'ms', fenceDependent: false, read: (r) => r.operations[operation]?.intervalMs.p95 },
    { key: `${operation}.missed`, label: `${label} missed frames`, unit: '%', fenceDependent: false, read: (r) => r.operations[operation]?.missedPercent },
  ];
}

export const metrics: MetricDefinition[] = [
  { key: 'load.cpu', label: 'Load CPU', unit: 'ms', fenceDependent: false, read: (r) => r.load.cpuMs },
  { key: 'load.gpuComplete', label: 'Load GPU-complete', unit: 'ms', fenceDependent: true, read: (r) => r.load.gpuCompleteMs },
  { key: 'load.presentedProxy', label: 'Load presented proxy', unit: 'ms', fenceDependent: true, read: (r) => r.load.presentedProxyMs },
  ...operationMetrics('panZoom', 'Pan+zoom'),
  ...operationMetrics('pan', 'Pan'),
  ...operationMetrics('zoom', 'Zoom'),
  ...operationMetrics('drag1', 'Drag 1'),
  ...operationMetrics('drag100', 'Drag 100'),
  { key: 'edit.cpu.p50', label: 'Edit CPU p50', unit: 'ms', fenceDependent: false, read: (r) => r.edits.cpuMs.p50 },
  { key: 'edit.presentedProxy.p50', label: 'Edit presented proxy p50', unit: 'ms', fenceDependent: true, read: (r) => r.edits.presentedProxyMs.p50 },
  { key: 'memory.jsHeap', label: 'JS heap after run', unit: 'bytes', fenceDependent: false, read: (r) => r.memory.jsHeapBytes },
  { key: 'memory.gpuEstimate', label: 'WebGPU bytes (estimate)', unit: 'bytes', fenceDependent: false, read: (r) => r.memory.gpuEstimatedBytes },
];

export function metricByKey(key: string): MetricDefinition {
  const metric = metrics.find((candidate) => candidate.key === key);
  if (!metric) throw new Error(`Unknown metric ${key}`);
  return metric;
}
