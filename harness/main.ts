// Page entry. The instrumentation import must stay first: it has to be in
// place before any adapter module is evaluated.
import { observed } from './instrument.ts';
import { prepareScreenshot, run, start } from './protocol.ts';
import { animationFrameIntervals, timerResolution, workloadSeries } from './noise.ts';
import { describeGpu } from './passport.ts';

const bench = {
  start,
  run,
  prepareScreenshot,
  noise: { timerResolution, animationFrameIntervals, workloadSeries },
  describeGpu,
  errors: (): string[] => [...observed.errors],
};

export type BenchApi = typeof bench;

declare global {
  var bench: BenchApi;
}

globalThis.bench = bench;
