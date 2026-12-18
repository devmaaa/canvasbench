// Renders a Summary as summary.md. Generated text states estimates, intervals
// and what they allow; it never ranks participants.

import { allCapabilities } from '../adapters/contract.ts';
import type { RunMeta } from './meta.ts';
import { metricByKey, metrics, PRIMARY_METRICS, type MetricDefinition } from './metrics.ts';
import type { PixelRecord } from './screenshots.ts';
import { intervalRank } from './statistics/signed-rank.ts';
import type { MetricComparison, RowSummary, Summary } from './summary.ts';

const FENCE_NOTE =
  'Work and presented-proxy columns wait on each row\'s own completion signal (Fence column). Rows with different fence kinds measure different things there; comparisons across fence kinds are indicative only.';

const MAIN_THREAD_NOTE = 'Main-thread time excludes GPU execution and, for Canvas 2D, rasterisation; see the work-time table.';

const MISSED_NOTE =
  'Missed rAF intervals count gaps between successive requestAnimationFrame timestamps longer than one refresh interval, as a share of all intervals. They are a scheduling proxy, not frames that failed to reach the display.';

const WORK_NOTE =
  'Work time is how long a change (a motion frame, the load or an edit) kept the participant busy until its completion signal (fence) reported the work finished, without idle waiting for the next frame. ' +
  'If the change scheduled animation-frame callbacks ("callbacks" in the Case column), it is the change itself plus the time from the start of the first of those callbacks to the end of a fence run right after they return. ' +
  'If it scheduled none ("synchronous"), it is the time from the start of the change to the end of a fence run right after it. ' +
  'It ends when the work was finished, not when pixels were on the display. Each signal has its own cost, shown as the idle fence cost (a fence with nothing new to wait for), and work time includes it. ' +
  'canvas2d-readback is a synchronous GPU-to-CPU copy of one pixel; webgpu-submitted-work-done and webgl2-fence-sync are asynchronous notifications with their own delivery delay. ' +
  'The motion columns come from a separate block of fenced frames, not from the free-running frames above.';

function samples(count: number): string {
  return count === 1 ? '1 sample' : `${count} samples`;
}

function percent(value: number, digits = 2): string {
  return `${(value * 100).toFixed(digits)} %`;
}

function caseCell(row: RowSummary): string {
  const { callbacks, synchronous } = row.workCases;
  if (callbacks && synchronous) return `mixed (${callbacks} callbacks, ${synchronous} synchronous)`;
  if (callbacks) return 'callbacks';
  if (synchronous) return 'synchronous';
  return '—';
}

/** The participant name, with its fidelity note; several are counted here and listed in the Qualification table. */
function participantCell(row: RowSummary): string {
  if (row.notes.length === 0) return row.variant;
  if (row.notes.length === 1) return `${row.variant} (fidelity note: ${row.notes[0]})`;
  return `${row.variant} (${row.notes.length} fidelity notes, listed under Qualification)`;
}

function formatNumber(value: number, unit: MetricDefinition['unit']): string {
  if (unit === 'bytes') return `${(value / 2 ** 20).toFixed(1)} MiB`;
  if (unit === '%') return `${value.toFixed(1)} %`;
  if (Math.abs(value) >= 100) return value.toFixed(0);
  if (Math.abs(value) >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

function signed(value: number, unit: MetricDefinition['unit']): string {
  const text = unit === '%' ? `${value.toFixed(2)} points` : unit === 'bytes' ? formatNumber(value, unit) : `${value.toFixed(2)} ms`;
  return value > 0 ? `+${text}` : text;
}

function interval(comparison: MetricComparison, unit: MetricDefinition['unit']): string {
  if (!comparison.interval) return '';
  const { low, high } = comparison.interval;
  const plain = (value: number) => (unit === 'bytes' ? formatNumber(value, unit) : `${value > 0 ? '+' : ''}${value.toFixed(2)}`);
  return ` [${plain(low)}, ${plain(high)}]`;
}

function cell(row: RowSummary, key: string): string {
  const metric = metricByKey(key);
  const value = row.values[key];
  if (!value) {
    if (metric.fenceDependent && row.fenceKind === 'none') return 'unavailable';
    return '—';
  }
  if (value.tooFewValues) {
    const { needed, fewest, maximum } = value.tooFewValues;
    return `${fewest} values (needs ${needed}); max ${formatNumber(maximum.median, metric.unit)}`;
  }
  const across = value.across!;
  const range = `(${formatNumber(across.min, metric.unit)}–${formatNumber(across.max, metric.unit)})`;
  if (metric.unit === 'bytes') return `${formatNumber(across.median, metric.unit)} ${range}`;
  return `${formatNumber(across.median, metric.unit)} ± ${formatNumber(across.mad, metric.unit)} ${range}`;
}

function comparisonCell(row: RowSummary, key: string): string {
  const comparison = row.comparisons[key];
  if (!comparison) return '—';
  if (comparison.status === 'not comparable') return `not comparable: ${comparison.reason}`;
  const unit = metricByKey(key).unit;
  const both = `${formatNumber(comparison.candidate!, unit)} vs ${formatNumber(comparison.reference!, unit)}`;
  const delta = `Δ ${signed(comparison.estimate!, unit)}${interval(comparison, unit)}`;
  switch (comparison.status) {
    case 'resolved':
      return `**${delta}, resolved**`;
    case 'not resolved':
      return `${delta}, not resolved at ${comparison.runs.length} runs`;
    case 'too few runs':
      return `${both}, Δ ${signed(comparison.estimate!, unit)}; ${comparison.runs.length} runs support no interval`;
    case 'indicative':
      return `${both}, ${delta}, indicative`;
    case 'interval only':
      return delta;
  }
}

function table(headers: string[], lines: string[][]): string {
  const escape = (text: string) => text.replaceAll('|', '\\|');
  return [
    `| ${headers.map(escape).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...lines.map((line) => `| ${line.map(escape).join(' | ')} |`),
  ].join('\n');
}

function rowName(row: RowSummary): string {
  return row.variant + (row.qualified ? '' : ' (failed)');
}

function metricTable(rows: RowSummary[], keys: string[]): string {
  const headers = ['Participant', 'Fence', ...keys.map((key) => metricByKey(key).label)];
  return table(headers, rows.map((row) => [rowName(row), row.fenceKind, ...keys.map((key) => cell(row, key))]));
}

/** A metric table with the Case column of the work-time definition. */
function workTable(rows: RowSummary[], keys: string[]): string {
  const headers = ['Participant', 'Fence', 'Case', ...keys.map((key) => metricByKey(key).label)];
  return table(headers, rows.map((row) => [rowName(row), row.fenceKind, caseCell(row), ...keys.map((key) => cell(row, key))]));
}

function primaryTable(rows: RowSummary[], reference: string): string {
  const referenceRow = rows.find((row) => row.variant === reference);
  const others = rows.filter((row) => row.variant !== reference);
  const fenceCell = (row: RowSummary) => (row.fenceKind === referenceRow?.fenceKind ? `same (${row.fenceKind})` : `${row.fenceKind} vs ${referenceRow?.fenceKind ?? 'unknown'}`);
  const headers = ['Participant', 'Fences', ...PRIMARY_METRICS.map((key) => metricByKey(key).label)];
  return table(headers, others.map((row) => [participantCell(row), fenceCell(row), ...PRIMARY_METRICS.map((key) => comparisonCell(row, key))]));
}

/** Every other metric: metrics as lines, participants as columns. */
function otherMetricsTable(rows: RowSummary[], reference: string): string {
  const others = rows.filter((row) => row.variant !== reference);
  const keys = metrics.map((metric) => metric.key).filter((key) => !PRIMARY_METRICS.includes(key) && others.some((row) => row.comparisons[key]));
  return table(['Metric', ...others.map((row) => row.variant)], keys.map((key) => [metricByKey(key).label, ...others.map((row) => comparisonCell(row, key))]));
}

function levelSentence(runs: number): string {
  const rank = intervalRank(runs);
  if (!rank) return `With ${runs} runs per row no distribution-free interval of at least 95 % exists (it needs 6 paired runs), so no difference is marked.`;
  return `With ${runs} paired runs the interval's exact confidence level is ${percent(rank.level)}.`;
}

function header(summary: Summary, meta: RunMeta): string[] {
  const lines: string[] = [];
  const { session, calibration } = summary;
  if (!session.complete) {
    lines.push(`> **INCOMPLETE SESSION: diagnostic summary only, no comparison between participants.** ${session.problems.length} problem(s):`);
    for (const problem of session.problems) lines.push(`> - ${problem}`);
    lines.push('');
  }
  if (session.aa) {
    lines.push(`> **A/A control.** The rows ${summary.options.variants.join(' and ')} run the same code; every difference marked here is a false mark.`);
    lines.push('');
  }
  if (calibration.origin === 'recalculation') {
    lines.push(`> **Recalculated** with calibration ${calibration.file} (sha256 ${calibration.sha256?.slice(0, 12)}), not the one stored in the session. The session's own summary is summary.md.`);
    for (const note of calibration.notes) lines.push(`> - ${note}`);
    lines.push('');
  } else if (!calibration.floor) {
    lines.push('> **No calibration: no comparison.** The session found no usable noise calibration for this machine when it started:');
    for (const note of calibration.notes) lines.push(`> - ${note}`);
    lines.push('');
  }
  const passport = meta.passport;
  const passportLowPower = passport.power.source === 'battery' || passport.power.lowPowerMode === true;
  if (summary.power.lowPowerSamples > 0 || passportLowPower) {
    lines.push(
      `> **Warning: not on mains power at full performance.** ${summary.power.lowPowerSamples} of ${summary.power.samples} samples ran on battery power or in low-power mode` +
        `${passportLowPower ? ', and so did the passport check' : ''}. Clock speeds and GPU frequency may differ from a mains-power run; do not compare these numbers with one.`,
    );
    lines.push('');
  }
  const loaded = summary.rows.filter((row) => row.highLoadSamples > 0);
  if (loaded.length) {
    lines.push(
      `> **Warning (heuristic): busy machine.** Some samples started or ended with a 1-minute load average above half the ${passport.cpu.cores} cores: ` +
        `${loaded.map((row) => `${row.scene} ${row.variant} (${samples(row.highLoadSamples)}, highest ${row.maxLoadAverage?.toFixed(2)})`).join('; ')}. ` +
        'This is not a qualification rule; it says where other work may have shared the machine.',
    );
    lines.push('');
  }
  const refresh = summary.rows.filter((row) => row.refreshMismatchSamples > 0);
  if (refresh.length && calibration.floor) {
    lines.push(
      `> **Warning: refresh interval differs from the calibration** (${calibration.floor.refreshMs.toFixed(2)} ms) in ` +
        `${refresh.map((row) => `${row.scene} ${row.variant} (${samples(row.refreshMismatchSamples)})`).join('; ')}.`,
    );
    lines.push('');
  }
  return lines;
}

function statisticsSection(summary: Summary): string[] {
  const lines = ['## How rows are compared', ''];
  const { comparisons, calibration } = summary;
  if (!comparisons.made) {
    lines.push(`No comparison between participants: ${comparisons.reason}.`);
    lines.push('');
    return lines;
  }
  const floor = calibration.floor!;
  lines.push(
    `Each participant is compared with ${summary.session.reference}, run by run: the samples of one run index were taken next to each other in time, so each run gives one difference (participant − reference). ` +
      'A cell shows the Hodges–Lehmann estimate of that difference (Δ, the median of the Walsh averages) and its distribution-free signed-rank confidence interval in brackets. ' +
      levelSentence(summary.options.runs),
  );
  lines.push('');
  lines.push(
    `A difference is marked **resolved** only when its interval excludes zero and the estimate exceeds the machine's noise floor for that metric ` +
      `(times: ${percent(floor.relative)} of the larger median and at least ${floor.absoluteMs.toFixed(3)} ms; missed rAF intervals: the larger of the empty page's ${floor.idleMissedPercent.toFixed(2)} % and two intervals of the path). ` +
      'Everything else is "not resolved at this number of runs": the data do not settle it, which is not evidence that the rows are equal. ' +
      'Only the primary metrics carry a mark, and only between rows with the same completion signal; across completion signals the estimate and interval are shown as indicative.',
  );
  lines.push('');
  lines.push(
    `Calibration: ${calibration.file} (sha256 ${calibration.sha256?.slice(0, 12)}), ${calibration.origin === 'session' ? 'stored in session.json when the session started' : 'named for this recalculation'}.`,
  );
  lines.push('');
  lines.push(
    `**${comparisons.marked} of ${comparisons.markable}** primary comparisons are marked resolved. If no participant differed from the reference at all, ` +
      `at most ${comparisons.expectedFalseMarksAtMost.toFixed(2)} of them would be marked by chance (the sum of 1 − level over those comparisons; the floor lowers it further).`,
  );
  if (comparisons.aa) {
    lines.push('');
    lines.push(
      `A/A check over every metric with a noise floor: **${comparisons.aa.marked} of ${comparisons.aa.judged}** would be marked by the same rule; ` +
        `chance alone gives at most ${comparisons.aa.expectedFalseMarksAtMost.toFixed(2)} on average.`,
    );
  }
  lines.push('');
  return lines;
}

export function renderMarkdown(summary: Summary, meta: RunMeta): string {
  const lines: string[] = [];
  const passport = meta.passport;
  const options = summary.options;
  lines.push(`# Results: ${meta.machine} — ${meta.label}`);
  lines.push('');
  lines.push(...header(summary, meta));
  lines.push(
    `Generated ${summary.generatedAt} from the raw samples in this folder${summary.session.id ? ` (session ${summary.session.id})` : ''}. ` +
      'Tables show the median across runs ± median absolute deviation, and the range (minimum–maximum across runs) in parentheses; per-frame values are first summarised as percentiles inside each run. ' +
      'A p95 needs at least 20 values in every run and a p99 at least 100; with fewer, the cell gives the count and the maximum instead. See METHODOLOGY.md for what each metric includes.',
  );
  lines.push('');
  lines.push(...statisticsSection(summary));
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
        ['Runs', `${options.runs} per row, motion ${options.durationMs} ms, drag ${options.dragDurationMs} ms, ${options.fencedFrames} fenced frames per operation, ${options.editSamples} edits`],
        ['Source', `commit ${summary.session.commit ?? 'unknown'}, source ${summary.session.sourceHash?.slice(0, 12) ?? 'unknown'}, build ${summary.session.buildHash?.slice(0, 12) ?? 'unknown'}`],
      ],
    ),
  );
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

  for (const scene of options.scenes) {
    const rows = summary.rows.filter((row) => row.scene === scene);
    lines.push('');
    lines.push(`## Scene: ${scene} (${meta.scenes[scene]?.nodes ?? '?'} nodes)`);
    lines.push('');
    lines.push('### Qualification');
    lines.push('');
    const pixelCell = (row: RowSummary, format: (diff: NonNullable<PixelRecord['diff']>) => string) =>
      (['initial', 'zoomed'] as const)
        .map((view) => {
          const diff = row.pixels.find((record) => record.view === view)?.diff;
          return diff ? format(diff) : '—';
        })
        .join(' / ');
    lines.push(
      table(
        ['Participant', 'Status', 'Samples', 'Highest 1-min load', 'Largest block diff (initial / zoomed)', 'Ink ratio (initial / zoomed)', 'Mean pixel diff (initial / zoomed)', 'Reasons', 'Fidelity notes'],
        rows.map((row) => [
          row.variant,
          row.qualified ? 'qualified' : 'FAILED',
          `${row.qualifiedSamples} qualified of ${row.samples} present, ${row.expectedSamples} expected`,
          row.maxLoadAverage === null ? '—' : row.maxLoadAverage.toFixed(2),
          pixelCell(row, (diff) => diff.maxBlockDiff.toFixed(1)),
          pixelCell(row, (diff) => diff.inkRatio.toFixed(4)),
          pixelCell(row, (diff) => diff.meanPixelDiff.toFixed(2)),
          row.failures.join('; ') || '',
          row.notes.join('; '),
        ]),
      ),
    );
    if (summary.comparisons.made) {
      lines.push('');
      lines.push(`### Compared with ${summary.session.reference}: primary metrics`);
      lines.push('');
      lines.push(primaryTable(rows, summary.session.reference));
    }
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
    lines.push(`${MAIN_THREAD_NOTE} ${MISSED_NOTE}`);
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
    lines.push(metricTable(rows, ['edit.mainThread.p50', 'memory.jsHeapAfterLoad', 'memory.jsHeap', 'memory.gpuEstimate']));
    if (summary.comparisons.made) {
      lines.push('');
      lines.push(`### Compared with ${summary.session.reference}: other metrics (estimate and interval, never marked)`);
      lines.push('');
      lines.push(otherMetricsTable(rows, summary.session.reference));
    }
  }
  lines.push('');
  return lines.join('\n');
}
