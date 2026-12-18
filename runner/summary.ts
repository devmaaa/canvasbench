// Builds summary.json and summary.md from the raw sample files of one result
// set. It reads only files on disk, so a summary can always be rebuilt.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { allCapabilities, type FenceKind } from '../adapters/contract.ts';
import { REFERENCE_VARIANT } from '../adapters/registry.ts';
import type { WorkCase } from '../harness/results.ts';
import { acrossRuns, type AcrossRuns } from '../harness/stats.ts';
import { metricByKey, metrics, type MetricDefinition } from './metrics.ts';
import { compareRows, type Comparison, type NoiseFloor } from './noise-floor.ts';
import { qualifySample, type Qualification } from './qualify.ts';
import type { PixelRecord } from './screenshots.ts';
import type { SampleRecord } from './sample.ts';
import type { RunMeta } from './meta.ts';

/** Shown instead of a verdict: both values and their difference, with the reason no verdict is given. */
export interface ValuesOnly {
  verdict: 'indicative' | 'values only';
  candidate: number;
  reference: number;
  difference: number;
  reason: string;
}

export type RowComparison = Comparison | ValuesOnly | { verdict: 'not comparable'; reason: string };

export interface RowSummary {
  scene: string;
  variant: string;
  fenceKind: FenceKind | 'unknown';
  samples: number;
  qualifiedSamples: number;
  /** A row counts when every sample qualified and the pixel check passed. */
  qualified: boolean;
  failures: string[];
  /** Pixel-check fidelity notes: differences that do not fail the row. */
  notes: string[];
  /** How the row's changes were finished, over all qualified samples (harness/work.ts). */
  workCases: Record<WorkCase, number>;
  /** One record per pixel-check view. */
  pixels: PixelRecord[];
  /** Highest 1-minute load average seen before or after any sample of this row. */
  maxLoadAverage: number | null;
  /** Samples of this row that ran on battery power or in low-power mode. */
  lowPowerSamples: number;
  values: Record<string, AcrossRuns>;
  /** Against the reference row of the same scene; absent when not comparable. */
  comparisons: Record<string, RowComparison>;
}

export interface Summary {
  generatedAt: string;
  directory: string;
  noiseFloor: NoiseFloor | null;
  noiseFile: string | null;
  /** Samples of the whole set that ran on battery power or in low-power mode, out of `samples`. */
  power: { lowPowerSamples: number; samples: number };
  rows: RowSummary[];
}

function ranOnLowPower(sample: SampleRecord): boolean {
  // Samples written before the power state was recorded per sample have no field.
  return !!sample.power && (sample.power.source === 'battery' || sample.power.lowPowerMode === true);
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

function countWorkCases(samples: SampleRecord[]): Record<WorkCase, number> {
  const counts: Record<WorkCase, number> = { callbacks: 0, synchronous: 0 };
  for (const sample of samples) {
    const result = sample.result!;
    counts[result.load.work.case]++;
    for (const series of [result.edits, ...Object.values(result.operations).map((operation) => operation?.work)]) {
      if (!series) continue;
      counts.callbacks += series.cases.callbacks;
      counts.synchronous += series.cases.synchronous;
    }
  }
  return counts;
}

function compare(metric: MetricDefinition, row: RowSummary, reference: RowSummary | undefined, floor: NoiseFloor | null): RowComparison | null {
  if (!reference || reference === row || metric.unit === 'bytes') return null;
  const candidateValue = row.values[metric.key];
  const referenceValue = reference.values[metric.key];
  if (!candidateValue || !referenceValue) return null;
  if (!row.qualified || !reference.qualified) {
    return { verdict: 'not comparable', reason: 'a row did not qualify' };
  }
  const values = { candidate: candidateValue.median, reference: referenceValue.median, difference: candidateValue.median - referenceValue.median };
  if (metric.unit === '%') {
    return { verdict: 'values only', ...values, reason: 'the noise floor is defined for times, not frame counts' };
  }
  if (metric.fenceDependent && row.fenceKind !== reference.fenceKind) {
    return { verdict: 'indicative', ...values, reason: `completion signals differ: ${row.fenceKind} vs ${reference.fenceKind}` };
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
      const rowPixels = pixels.filter((record) => record.scene === scene && record.variant === variant);
      const failures = [...new Set(qualifications.flatMap((qualification) => qualification.failures))];
      if (group.length === 0) failures.push('No samples');
      if (rowPixels.length === 0) failures.push('No pixel check');
      for (const record of rowPixels) failures.push(...record.qualification.failures.map((failure) => `Pixel check: ${failure}`));
      const loads = group.flatMap((sample) => [sample.loadAverage.before[0], sample.loadAverage.after[0]]).filter((value) => typeof value === 'number');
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
        qualified: group.length > 0 && qualifiedGroup.length === group.length && rowPixels.length > 0 && rowPixels.every((record) => record.qualification.passed),
        failures,
        // Pixel records written before fidelity notes existed have none.
        notes: rowPixels.flatMap((record) => record.qualification.notes ?? []),
        workCases: countWorkCases(qualifiedGroup),
        pixels: rowPixels,
        maxLoadAverage: loads.length ? Math.max(...loads) : null,
        lowPowerSamples: group.filter(ranOnLowPower).length,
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
  return {
    generatedAt: new Date().toISOString(),
    directory,
    noiseFloor: floor,
    noiseFile,
    power: { lowPowerSamples: samples.filter(ranOnLowPower).length, samples: samples.length },
    rows,
  };
}

const FENCE_NOTE =
  'Work and presented-proxy columns wait on each row\'s own completion signal (Fence column). Rows with different fence kinds measure different things there; comparisons across fence kinds are indicative only.';

const MAIN_THREAD_NOTE =
  'Main-thread time excludes GPU execution and, for Canvas 2D, rasterisation; see the work-time table.';

const WORK_NOTE =
  'Work time is how long a change (a motion frame, the load or an edit) kept the participant busy until its completion signal (fence) reported the work finished, without idle waiting for the next frame. ' +
  'If the change scheduled animation-frame callbacks ("callbacks" in the Case column), it is the change itself plus the time from the start of the first of those callbacks to the end of a fence run right after they return. ' +
  'If it scheduled none ("synchronous"), it is the time from the start of the change to the end of a fence run right after it. ' +
  'It ends when the work was finished, not when pixels were on the display. Each signal has its own cost, shown as the idle fence cost (a fence with nothing new to wait for), and work time includes it. ' +
  'canvas2d-readback is a synchronous GPU-to-CPU copy of one pixel; webgpu-submitted-work-done and webgl2-fence-sync are asynchronous notifications with their own delivery delay. ' +
  'The motion columns come from a separate block of fenced frames, not from the free-running frames above.';

function caseCell(row: RowSummary): string {
  const { callbacks, synchronous } = row.workCases;
  if (callbacks && synchronous) return `mixed (${callbacks} callbacks, ${synchronous} synchronous)`;
  if (callbacks) return 'callbacks';
  if (synchronous) return 'synchronous';
  return '—';
}

/** The participant name, with its fidelity notes when it has any. */
function participantCell(row: RowSummary): string {
  return row.notes.length ? `${row.variant} (fidelity note: ${row.notes.join('; ')})` : row.variant;
}

function formatNumber(value: number, unit: MetricDefinition['unit']): string {
  if (unit === 'bytes') return `${(value / 2 ** 20).toFixed(1)} MiB`;
  if (unit === '%') return `${value.toFixed(1)} %`;
  if (Math.abs(value) >= 100) return value.toFixed(0);
  if (Math.abs(value) >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

function cell(row: RowSummary, key: string): string {
  const metric = metricByKey(key);
  const value = row.values[key];
  if (!value) {
    if (metric.fenceDependent && row.fenceKind === 'none') return 'unavailable';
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
  const sign = (value: number) => (value > 0 ? '+' : '');
  if ('candidate' in comparison) {
    const { candidate, reference, difference } = comparison;
    if (comparison.verdict === 'values only') {
      return `${candidate.toFixed(1)} % vs ${reference.toFixed(1)} % (Δ ${sign(difference)}${difference.toFixed(1)} points)`;
    }
    const unit = metricByKey(key).unit;
    return `${formatNumber(candidate, unit)} vs ${formatNumber(reference, unit)} ms (Δ ${sign(difference)}${difference.toFixed(2)}), indicative`;
  }
  return `${comparison.verdict} by ${sign(comparison.differenceMs)}${comparison.differenceMs.toFixed(2)} ms (threshold ${comparison.thresholdMs.toFixed(2)})`;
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
  const headers = ['Participant', 'Fence', ...keys.map((key) => metricByKey(key).label)];
  return table(headers, rows.map((row) => [row.variant + (row.qualified ? '' : ' (failed)'), row.fenceKind, ...keys.map((key) => cell(row, key))]));
}

/** A metric table with the Case column of the work-time definition. */
function workTable(rows: RowSummary[], keys: string[]): string {
  const headers = ['Participant', 'Fence', 'Case', ...keys.map((key) => metricByKey(key).label)];
  return table(headers, rows.map((row) => [row.variant + (row.qualified ? '' : ' (failed)'), row.fenceKind, caseCell(row), ...keys.map((key) => cell(row, key))]));
}

/** With `fences`, a column names the two completion signals each row is compared across. */
function comparisonTable(rows: RowSummary[], keys: string[], fences = false): string {
  const reference = rows.find((row) => row.variant === REFERENCE_VARIANT);
  const others = rows.filter((row) => row.variant !== REFERENCE_VARIANT);
  const fenceCell = (row: RowSummary) => (row.fenceKind === reference?.fenceKind ? `same (${row.fenceKind})` : `${row.fenceKind} vs ${reference?.fenceKind ?? 'unknown'}`);
  const headers = ['Participant', ...(fences ? ['Fences'] : []), ...keys.map((key) => metricByKey(key).label)];
  return table(headers, others.map((row) => [participantCell(row), ...(fences ? [fenceCell(row)] : []), ...keys.map((key) => verdictCell(row, key) || '—')]));
}

export function renderMarkdown(summary: Summary, meta: RunMeta): string {
  const lines: string[] = [];
  const passport = meta.passport;
  lines.push(`# Results: ${meta.machine} — ${meta.label}`);
  lines.push('');
  const passportLowPower = passport.power.source === 'battery' || passport.power.lowPowerMode === true;
  if (summary.power.lowPowerSamples > 0 || passportLowPower) {
    lines.push(
      `> **Warning: not on mains power at full performance.** ${summary.power.lowPowerSamples} of ${summary.power.samples} samples ran on battery power or in low-power mode` +
        `${passportLowPower ? ', and so did the passport check' : ''}. Clock speeds and GPU frequency may differ from a mains-power run; do not compare these numbers with one.`,
    );
    lines.push('');
  }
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
        ['Runs', `${meta.options.runs} per row, motion ${meta.options.durationMs} ms, drag ${meta.options.dragDurationMs} ms, ${meta.options.fencedFrames} fenced frames per operation, ${meta.options.editSamples} edits`],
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
  lines.push('## Participants');
  lines.push('');
  lines.push(
    table(
      ['Participant', 'Version', 'Tier', 'Offers', 'Does not offer', 'Fence'],
      Object.entries(meta.participants).map(([name, info]) => [
        name,
        info.version ?? 'n/a',
        info.tier ?? 'not recorded',
        info.capabilities?.join(', ') ?? 'not recorded',
        info.capabilities ? allCapabilities.filter((capability) => !info.capabilities.includes(capability)).join(', ') || 'none' : 'not recorded',
        [...new Set(summary.rows.filter((row) => row.variant.split(':')[0] === name).map((row) => row.fenceKind))].join(', '),
      ]),
    ),
  );
  lines.push('');
  lines.push('"Offers" lists what the participant provides as a product, whether or not this benchmark measures it yet.');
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
    const pixelCell = (row: RowSummary, format: (diff: NonNullable<PixelRecord['diff']>) => string) =>
      (['initial', 'zoomed'] as const).map((view) => {
        const diff = row.pixels.find((record) => record.view === view)?.diff;
        return diff ? format(diff) : '—';
      }).join(' / ');
    lines.push(
      table(
        ['Participant', 'Status', 'Samples', 'Highest 1-min load', 'Largest block diff (initial / zoomed)', 'Ink ratio (initial / zoomed)', 'Mean pixel diff (initial / zoomed)', 'Reasons', 'Fidelity notes'],
        rows.map((row) => [
          row.variant,
          row.qualified ? 'qualified' : 'FAILED',
          `${row.qualifiedSamples}/${row.samples}`,
          row.maxLoadAverage === null ? '—' : row.maxLoadAverage.toFixed(2),
          pixelCell(row, (diff) => diff.maxBlockDiff.toFixed(1)),
          pixelCell(row, (diff) => diff.inkRatio.toFixed(4)),
          pixelCell(row, (diff) => diff.meanPixelDiff.toFixed(2)),
          row.failures.join('; ') || '',
          row.notes.join('; '),
        ]),
      ),
    );
    lines.push('');
    lines.push('### Load');
    lines.push('');
    lines.push(FENCE_NOTE);
    lines.push('');
    lines.push(metricTable(rows, ['load.mainThread', 'load.work', 'load.presentedProxy']));
    lines.push('');
    lines.push('### Motion: combined pan + zoom');
    lines.push('');
    lines.push(metricTable(rows, ['panZoom.mainThread.p50', 'panZoom.mainThread.p95', 'panZoom.mainThread.p99', 'panZoom.interval.p95', 'panZoom.missed']));
    lines.push('');
    lines.push(MAIN_THREAD_NOTE);
    lines.push('');
    lines.push('### Motion: isolated paths');
    lines.push('');
    lines.push(
      metricTable(rows, ['pan.mainThread.p50', 'pan.mainThread.p95', 'zoom.mainThread.p50', 'zoom.mainThread.p95', 'drag1.mainThread.p50', 'drag100.mainThread.p50', 'drag100.mainThread.p95', 'drag100.interval.p95', 'drag100.missed']),
    );
    lines.push('');
    lines.push(MAIN_THREAD_NOTE);
    lines.push('');
    lines.push('### Work time');
    lines.push('');
    lines.push(WORK_NOTE);
    lines.push('');
    lines.push(workTable(rows, ['fence.idle', 'panZoom.work.p50', 'panZoom.work.p95', 'drag100.work.p50', 'drag100.work.p95', 'load.work', 'edit.work.p50']));
    lines.push('');
    lines.push('### Edits and memory');
    lines.push('');
    lines.push(metricTable(rows, ['edit.mainThread.p50', 'memory.jsHeap', 'memory.gpuEstimate']));
    lines.push('');
    lines.push(`### Compared with ${REFERENCE_VARIANT}`);
    lines.push('');
    lines.push(
      '"lower"/"higher" says which median is lower than the reference; for every metric here lower is better. Values whose difference is inside the threshold are "not distinguishable". ' +
        'Missed frames show both values and the difference, without a verdict.',
    );
    lines.push('');
    lines.push('Main thread and frame pacing:');
    lines.push('');
    lines.push(
      comparisonTable(rows, ['load.mainThread', 'panZoom.mainThread.p50', 'panZoom.interval.p95', 'panZoom.missed', 'drag100.mainThread.p50', 'drag100.interval.p95', 'drag100.missed']),
    );
    lines.push('');
    lines.push(
      'Work time. Where the fence kinds differ (Fences column), both values and the difference are shown and marked indicative, because the completion signals measure different things; no verdict is given.',
    );
    lines.push('');
    lines.push(comparisonTable(rows, ['fence.idle', 'load.work', 'panZoom.work.p50', 'panZoom.work.p95', 'drag100.work.p50', 'edit.work.p50'], true));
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
