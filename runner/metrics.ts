// The metrics the summary reports, where each one lives in a sample result,
// whether its value depends on the fence kind, and which ones are primary.

import type { Operation, RunResult } from '../harness/results.ts';
import type { Percentiles } from '../harness/stats.ts';
import { median } from '../harness/stats.ts';

/**
 * Values a percentile needs inside one run before it is reported. With fewer,
 * a nearest-rank p95 or p99 is the maximum or next to it (p99 of 60 values is
 * the maximum), so the summary shows the maximum under its own name instead.
 */
export const PERCENTILE_MINIMUM_VALUES = { p50: 1, p95: 20, p99: 100 } as const;

export type PercentileName = keyof typeof PERCENTILE_MINIMUM_VALUES;

/** One sample's value of a metric. `count` and `maximum` are set for percentiles. */
export interface MetricReading {
  value: number;
  count?: number;
  maximum?: number;
}

export interface MetricDefinition {
  key: string;
  label: string;
  unit: 'ms' | '%' | 'bytes';
  /** True when the value includes waiting on a fence, so rows with different fence kinds measure different things. */
  fenceDependent: boolean;
  /** Set for percentiles: the values one run must hold before the percentile is reported. */
  minimumValues?: number;
  /** The motion path a missed-interval share comes from; its length sets that metric's floor. */
  path?: 'camera' | 'drag';
  read: (result: RunResult) => MetricReading | null;
}

function plain(value: number | null | undefined): MetricReading | null {
  return typeof value === 'number' && Number.isFinite(value) ? { value } : null;
}

function percentileMetric(
  key: string,
  label: string,
  fenceDependent: boolean,
  name: PercentileName,
  series: (result: RunResult) => Percentiles | null | undefined,
): MetricDefinition {
  return {
    key,
    label: `${label} ${name}`,
    unit: 'ms',
    fenceDependent,
    minimumValues: PERCENTILE_MINIMUM_VALUES[name],
    read: (result) => {
      const values = series(result);
      const value = values?.[name];
      if (!values || typeof value !== 'number' || !Number.isFinite(value)) return null;
      return { value, count: values.count, maximum: values.max };
    },
  };
}

function pathOf(operation: Operation): 'camera' | 'drag' {
  return operation === 'drag1' || operation === 'drag100' ? 'drag' : 'camera';
}

function operationMetrics(operation: Operation, label: string): MetricDefinition[] {
  const mainThread = (result: RunResult) => result.operations?.[operation]?.mainThreadMs;
  const interval = (result: RunResult) => result.operations?.[operation]?.intervalMs;
  const work = (result: RunResult) => result.operations?.[operation]?.work?.workMs;
  return [
    percentileMetric(`${operation}.mainThread.p50`, `${label} main thread`, false, 'p50', mainThread),
    percentileMetric(`${operation}.mainThread.p95`, `${label} main thread`, false, 'p95', mainThread),
    percentileMetric(`${operation}.mainThread.p99`, `${label} main thread`, false, 'p99', mainThread),
    percentileMetric(`${operation}.interval.p95`, `${label} frame interval`, false, 'p95', interval),
    {
      key: `${operation}.missed`,
      label: `${label} missed rAF intervals`,
      unit: '%',
      fenceDependent: false,
      path: pathOf(operation),
      read: (result) => plain(result.operations?.[operation]?.missedPercent),
    },
    percentileMetric(`${operation}.work.p50`, `${label} work`, true, 'p50', work),
    percentileMetric(`${operation}.work.p95`, `${label} work`, true, 'p95', work),
    percentileMetric(`${operation}.work.p99`, `${label} work`, true, 'p99', work),
  ];
}

/** Median of all idle fences of a sample, after load and at the end together. */
function idleFence(result: RunResult): MetricReading | null {
  const idle = result.fence?.idleMs;
  const all = [...(idle?.afterLoad ?? []), ...(idle?.atEnd ?? [])];
  return all.length ? { value: median(all) } : null;
}

export const metrics: MetricDefinition[] = [
  { key: 'fence.idle', label: 'Idle fence cost', unit: 'ms', fenceDependent: true, read: idleFence },
  { key: 'load.mainThread', label: 'Load main thread', unit: 'ms', fenceDependent: false, read: (r) => plain(r.load?.mainThreadMs) },
  { key: 'load.work', label: 'Load work', unit: 'ms', fenceDependent: true, read: (r) => plain(r.load?.work?.workMs) },
  { key: 'load.presentedProxy', label: 'Load presented proxy', unit: 'ms', fenceDependent: true, read: (r) => plain(r.load?.presentedProxyMs) },
  ...operationMetrics('panZoom', 'Pan+zoom'),
  ...operationMetrics('pan', 'Pan'),
  ...operationMetrics('zoom', 'Zoom'),
  ...operationMetrics('drag1', 'Drag 1'),
  ...operationMetrics('drag100', 'Drag 100'),
  percentileMetric('edit.mainThread.p50', 'Edit main thread', false, 'p50', (r) => r.edits?.mainThreadMs),
  percentileMetric('edit.work.p50', 'Edit work', true, 'p50', (r) => r.edits?.workMs),
  { key: 'memory.jsHeapAfterLoad', label: 'JS heap after load (after GC)', unit: 'bytes', fenceDependent: false, read: (r) => plain(r.memory?.jsHeapAfterLoadBytes) },
  { key: 'memory.jsHeap', label: 'JS heap at end (after GC)', unit: 'bytes', fenceDependent: false, read: (r) => plain(r.memory?.jsHeapBytes) },
  { key: 'memory.gpuEstimate', label: 'WebGPU bytes (estimate)', unit: 'bytes', fenceDependent: false, read: (r) => plain(r.memory?.gpuEstimatedBytes) },
];

/**
 * The metrics whose comparisons can carry a "resolved" mark. Few on purpose:
 * every marked comparison is a chance of a false mark, so the summary marks
 * only these and states how many false marks to expect.
 */
export const PRIMARY_METRICS: readonly string[] = ['load.work', 'panZoom.work.p50', 'drag100.work.p50', 'panZoom.missed'];

export function metricByKey(key: string): MetricDefinition {
  const metric = metrics.find((candidate) => candidate.key === key);
  if (!metric) throw new Error(`Unknown metric ${key}`);
  return metric;
}
