// Builds summary.json and summary.md from the raw sample files of one result
// set. It reads only files on disk, so a summary can always be rebuilt.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FenceKind } from '../adapters/contract.ts';
import { REFERENCE_VARIANT } from '../adapters/registry.ts';
import { acrossRuns, type AcrossRuns } from '../harness/stats.ts';
import { metrics, type MetricDefinition } from './metrics.ts';
import { compareRows, type Comparison, type NoiseFloor } from './noise-floor.ts';
import { qualifySample, type Qualification } from './qualify.ts';
import type { PixelRecord } from './screenshots.ts';
import type { SampleRecord } from './sample.ts';
import type { RunMeta } from './meta.ts';

export interface RowSummary {
  scene: string;
  variant: string;
  fenceKind: FenceKind | 'unknown';
  samples: number;
  qualifiedSamples: number;
  /** A row counts when every sample qualified and the pixel check passed. */
  qualified: boolean;
  failures: string[];
  pixel: PixelRecord | null;
  values: Record<string, AcrossRuns>;
  /** Against the reference row of the same scene; absent when not comparable. */
  comparisons: Record<string, Comparison | { verdict: 'not comparable'; reason: string }>;
}

export interface Summary {
  generatedAt: string;
  directory: string;
  noiseFloor: NoiseFloor | null;
  noiseFile: string | null;
  rows: RowSummary[];
}

function readSamples(directory: string): SampleRecord[] {
  const samplesDirectory = join(directory, 'samples');
  if (!existsSync(samplesDirectory)) return [];
  return readdirSync(samplesDirectory)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => JSON.parse(readFileSync(join(samplesDirectory, file), 'utf8')) as SampleRecord);
}

function readPixels(directory: string): PixelRecord[] {
  const file = join(directory, 'pixels', 'pixels.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as PixelRecord[]) : [];
}

function compare(metric: MetricDefinition, row: RowSummary, reference: RowSummary | undefined, floor: NoiseFloor | null): RowSummary['comparisons'][string] | null {
  if (!reference || reference === row || metric.unit !== 'ms') return null;
  const candidateValue = row.values[metric.key];
  const referenceValue = reference.values[metric.key];
  if (!candidateValue || !referenceValue) return null;
  if (!row.qualified || !reference.qualified) {
    return { verdict: 'not comparable', reason: 'a row did not qualify' };
  }
  if (metric.fenceDependent && row.fenceKind !== reference.fenceKind) {
    return { verdict: 'not comparable', reason: `fence kinds differ (${row.fenceKind} vs ${reference.fenceKind})` };
  }
  if (!floor) {
    return { verdict: 'not comparable', reason: 'no noise floor measured on this machine' };
  }
  return compareRows(candidateValue, referenceValue, floor);
}

export function buildSummary(directory: string, meta: RunMeta, floor: NoiseFloor | null, noiseFile: string | null): Summary {
  const samples = readSamples(directory);
  const pixels = readPixels(directory);
  const rows: RowSummary[] = [];
  for (const scene of meta.options.scenes) {
    for (const variant of meta.options.variants) {
      const group = samples.filter((sample) => sample.scene === scene && sample.variant === variant);
      const expectedNodes = meta.scenes[scene]?.nodes ?? -1;
      const qualifications: Qualification[] = group.map((sample) => qualifySample(sample, expectedNodes));
      const qualifiedGroup = group.filter((_, index) => qualifications[index].passed);
      const pixel = pixels.find((record) => record.scene === scene && record.variant === variant) ?? null;
      const failures = [...new Set(qualifications.flatMap((qualification) => qualification.failures))];
      if (group.length === 0) failures.push('No samples');
      if (!pixel) failures.push('No pixel check');
      else failures.push(...pixel.qualification.failures.map((failure) => `Pixel check: ${failure}`));
      const values: Record<string, AcrossRuns> = {};
      for (const metric of metrics) {
        const numbers = qualifiedGroup
          .map((sample) => metric.read(sample.result!))
          .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
        if (numbers.length) values[metric.key] = acrossRuns(numbers);
      }
      rows.push({
        scene,
        variant,
        fenceKind: group.find((sample) => sample.info)?.info?.fenceKind ?? 'unknown',
        samples: group.length,
        qualifiedSamples: qualifiedGroup.length,
        qualified: group.length > 0 && qualifiedGroup.length === group.length && !!pixel?.qualification.passed,
        failures,
        pixel,
        values,
        comparisons: {},
      });
    }
  }
  for (const row of rows) {
    const reference = rows.find((candidate) => candidate.scene === row.scene && candidate.variant === REFERENCE_VARIANT);
    for (const metric of metrics) {
      const comparison = compare(metric, row, reference, floor);
      if (comparison) row.comparisons[metric.key] = comparison;
    }
  }
  return { generatedAt: new Date().toISOString(), directory, noiseFloor: floor, noiseFile, rows };
}

const FENCE_NOTE =
  'GPU-complete and presented-proxy columns wait on each row\'s own fence (Fence column). Rows with different fence kinds measure different things in those columns; the comparison table below refuses to compare them.';

function formatNumber(value: number, unit: MetricDefinition['unit']): string {
  if (unit === 'bytes') return `${(value / 2 ** 20).toFixed(1)} MiB`;
  if (unit === '%') return `${value.toFixed(1)} %`;
  if (Math.abs(value) >= 100) return value.toFixed(0);
  if (Math.abs(value) >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

function cell(row: RowSummary, key: string): string {
  const metric = metrics.find((candidate) => candidate.key === key)!;
  const value = row.values[key];
  if (!value) {
    if (metric.key === 'load.gpuComplete' && row.fenceKind === 'none') return 'unavailable';
    return '—';
  }
  const spread = metric.unit === 'bytes' ? '' : ` ± ${formatNumber(value.mad, metric.unit)}`;
  return `${formatNumber(value.median, metric.unit)}${spread}`;
}

function verdictCell(row: RowSummary, key: string): string {
  const comparison = row.comparisons[key];
  if (!comparison) return '';
  if (comparison.verdict === 'not comparable') return `not comparable: ${comparison.reason}`;
  if (comparison.verdict === 'not distinguishable') return `not distinguishable (|Δ| ≤ ${comparison.thresholdMs.toFixed(2)} ms)`;
  const sign = comparison.differenceMs > 0 ? '+' : '';
  return `${comparison.verdict} by ${sign}${comparison.differenceMs.toFixed(2)} ms (threshold ${comparison.thresholdMs.toFixed(2)})`;
}

function table(headers: string[], lines: string[][]): string {
  const escape = (text: string) => text.replaceAll('|', '\\|');
  return [
    `| ${headers.map(escape).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...lines.map((line) => `| ${line.map(escape).join(' | ')} |`),
  ].join('\n');
}

function metricTable(rows: RowSummary[], keys: string[]): string {
  const headers = ['Participant', 'Fence', ...keys.map((key) => metrics.find((metric) => metric.key === key)!.label)];
  return table(headers, rows.map((row) => [row.variant + (row.qualified ? '' : ' (failed)'), row.fenceKind, ...keys.map((key) => cell(row, key))]));
}

function comparisonTable(rows: RowSummary[], keys: string[]): string {
  const others = rows.filter((row) => row.variant !== REFERENCE_VARIANT);
  const headers = ['Participant', ...keys.map((key) => metrics.find((metric) => metric.key === key)!.label)];
  return table(headers, others.map((row) => [row.variant, ...keys.map((key) => verdictCell(row, key) || '—')]));
}

export function renderMarkdown(summary: Summary, meta: RunMeta): string {
  const lines: string[] = [];
  const passport = meta.passport;
  lines.push(`# Results: ${meta.machine} — ${meta.label}`);
  lines.push('');
  lines.push(`Generated ${summary.generatedAt} from the raw samples in this folder. Medians across runs ± median absolute deviation; per-frame values are first summarised as percentiles inside each run. See METHODOLOGY.md for what each metric includes.`);
  lines.push('');
  lines.push('## Machine');
  lines.push('');
  lines.push(
    table(
      ['Item', 'Value'],
      [
        ['CPU', `${passport.cpu.model}, ${passport.cpu.cores} cores (${passport.cpu.arch})`],
        ['Memory', `${(passport.memory.totalBytes / 2 ** 30).toFixed(0)} GiB`],
        ['OS', `${passport.os.name} ${passport.os.version} (${passport.os.kernel})`],
        ['Browser', `${passport.browser.name} ${passport.browser.version}, ${passport.browser.headless ? 'headless' : 'headed'}`],
        ['WebGPU adapter', passport.page.webgpu.available ? `${passport.page.webgpu.vendor} ${passport.page.webgpu.architecture} ${passport.page.webgpu.description ?? ''}`.trim() : `unavailable ${passport.page.webgpu.error ?? ''}`],
        ['WebGL renderer', passport.page.webgl2.renderer ?? 'unavailable'],
        ['Viewport', `${passport.page.viewport.width}×${passport.page.viewport.height} CSS px at device pixel ratio ${passport.page.devicePixelRatio}`],
        ['Refresh interval', `${passport.page.refreshMs.toFixed(2)} ms`],
        ['Power', `${passport.power.source}, low power mode ${passport.power.lowPowerMode} (${passport.power.detail})`],
        ['Cross-origin isolated', String(passport.page.crossOriginIsolated)],
        ['Runs', `${meta.options.runs} per row, motion ${meta.options.durationMs} ms, drag ${meta.options.dragDurationMs} ms, ${meta.options.editSamples} edits`],
      ],
    ),
  );
  lines.push('');
  lines.push('## Noise floor');
  lines.push('');
  if (summary.noiseFloor) {
    lines.push(
      `From ${summary.noiseFile}: with ${summary.noiseFloor.runs} runs, two medians closer than ${(summary.noiseFloor.relative * 100).toFixed(1)} % (or ${summary.noiseFloor.absoluteMs.toFixed(3)} ms) cannot be told apart on this machine. Each comparison below also uses both rows' own spread; the threshold it had to beat is shown.`,
    );
  } else {
    lines.push('No noise-floor measurement was found for this machine. Run `npm run noise`, then `npm run summarize -- <this folder>`. Without it, no comparison verdicts are given.');
  }
  lines.push('');
  lines.push('## Bundle sizes');
  lines.push('');
  lines.push(
    table(
      ['Participant', 'Version', 'Loaded with the adapter (raw / gzip)', 'Lazily loadable (raw / gzip)'],
      Object.entries(meta.build.adapters).map(([name, size]) => [
        name,
        meta.participants[name]?.version ?? 'n/a',
        `${(size.rawBytes / 1024).toFixed(1)} KiB / ${(size.gzipBytes / 1024).toFixed(1)} KiB`,
        `${(size.lazyRawBytes / 1024).toFixed(1)} KiB / ${(size.lazyGzipBytes / 1024).toFixed(1)} KiB`,
      ]),
    ),
  );
  lines.push('');
  lines.push(`The harness entry itself is ${(meta.build.entry.rawBytes / 1024).toFixed(1)} KiB raw, ${(meta.build.entry.gzipBytes / 1024).toFixed(1)} KiB gzip, on every page.`);

  for (const scene of meta.options.scenes) {
    const rows = summary.rows.filter((row) => row.scene === scene);
    lines.push('');
    lines.push(`## Scene: ${scene} (${meta.scenes[scene]?.nodes ?? '?'} nodes)`);
    lines.push('');
    lines.push('### Qualification');
    lines.push('');
    lines.push(
      table(
        ['Participant', 'Status', 'Samples', 'Largest block diff', 'Blocks > 16', 'Ink ratio', 'Mean pixel diff', 'Reasons'],
        rows.map((row) => [
          row.variant,
          row.qualified ? 'qualified' : 'FAILED',
          `${row.qualifiedSamples}/${row.samples}`,
          row.pixel?.diff ? row.pixel.diff.maxBlockDiff.toFixed(1) : '—',
          row.pixel?.diff ? `${(row.pixel.diff.blocksOver16 * 100).toFixed(3)} %` : '—',
          row.pixel?.diff ? row.pixel.diff.inkRatio.toFixed(4) : '—',
          row.pixel?.diff ? row.pixel.diff.meanPixelDiff.toFixed(2) : '—',
          row.failures.join('; ') || '',
        ]),
      ),
    );
    lines.push('');
    lines.push('### Load');
    lines.push('');
    lines.push(FENCE_NOTE);
    lines.push('');
    lines.push(metricTable(rows, ['load.cpu', 'load.gpuComplete', 'load.presentedProxy']));
    lines.push('');
    lines.push('### Motion: combined pan + zoom');
    lines.push('');
    lines.push(metricTable(rows, ['panZoom.cpu.p50', 'panZoom.cpu.p95', 'panZoom.cpu.p99', 'panZoom.interval.p95', 'panZoom.missed']));
    lines.push('');
    lines.push('### Motion: isolated paths');
    lines.push('');
    lines.push(metricTable(rows, ['pan.cpu.p50', 'pan.cpu.p95', 'zoom.cpu.p50', 'zoom.cpu.p95', 'drag1.cpu.p50', 'drag100.cpu.p50', 'drag100.cpu.p95']));
    lines.push('');
    lines.push('### Edits and memory');
    lines.push('');
    lines.push(FENCE_NOTE);
    lines.push('');
    lines.push(metricTable(rows, ['edit.cpu.p50', 'edit.presentedProxy.p50', 'memory.jsHeap', 'memory.gpuEstimate']));
    lines.push('');
    lines.push(`### Compared with ${REFERENCE_VARIANT}`);
    lines.push('');
    lines.push('"lower"/"higher" says which median is lower than the reference; for every metric here lower is better. Values whose difference is inside the threshold are "not distinguishable".');
    lines.push('');
    lines.push(comparisonTable(rows, ['load.cpu', 'load.presentedProxy', 'panZoom.cpu.p50', 'panZoom.cpu.p95', 'drag100.cpu.p50', 'edit.presentedProxy.p50']));
  }
  lines.push('');
  return lines.join('\n');
}

export function writeSummary(directory: string, meta: RunMeta, floor: NoiseFloor | null, noiseFile: string | null): Summary {
  const summary = buildSummary(directory, meta, floor, noiseFile);
  writeFileSync(join(directory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(join(directory, 'summary.md'), renderMarkdown(summary, meta));
  return summary;
}
