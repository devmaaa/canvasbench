// Page entry. The instrumentation import must stay first: it has to be in
// place before any adapter module is evaluated.
import { observed, readMemory } from './instrument.ts';
import { runBlocks, runLoad, start } from './protocol.ts';
import { apply, freeze, release } from './verify.ts';
import { animationFrameIntervals, timerResolution, workloadSeries } from './noise.ts';
import { describeGpu } from './passport.ts';

const bench = {
  start,
  runLoad,
  runBlocks,
  readMemory,
  verify: { apply, freeze, release },
  noise: { timerResolution, animationFrameIntervals, workloadSeries },
  describeGpu,
  errors: (): string[] => [...observed.errors],
};

export type BenchApi = typeof bench;

declare global {
  var bench: BenchApi;
}

globalThis.bench = bench;
