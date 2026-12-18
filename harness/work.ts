// Work time: how long a participant's work for one change took, from its start
// until its completion signal (the fence) reports it finished, without the idle
// wait for the next animation frame. METHODOLOGY.md ("Work time") describes the
// two cases and what each fence includes.

import type { FenceKind } from '../adapters/contract.ts';
import { fence } from './fence.ts';
import { beginChange, callbackTime, endChange, nextFrame, observed, pendingTrackedCallbacks, resetCallbacks } from './instrument.ts';
import { percentiles } from './stats.ts';
import type { WorkCase, WorkSample, WorkSeries } from './results.ts';

/**
 * A change whose callbacks keep scheduling further callbacks for this many
 * frames has no end the harness can observe; the sample fails instead.
 */
const MAX_CALLBACK_FRAMES = 10;

export interface TimedWork {
  sample: WorkSample;
  /** performance.now() at the start of the change. */
  begin: number;
}

/**
 * Applies `change`, waits for the adapter callbacks it scheduled (if any), and
 * fences. When the change scheduled callbacks, this resolves inside the
 * animation-frame phase of the frame in which they ran.
 */
export async function measureWork(change: () => void | Promise<void>, kind: FenceKind): Promise<TimedWork> {
  resetCallbacks();
  beginChange();
  const begin = performance.now();
  try {
    await change();
  } finally {
    endChange();
  }
  const changed = performance.now();
  let callbackFrames = 0;
  while (pendingTrackedCallbacks() > 0) {
    if (callbackFrames === MAX_CALLBACK_FRAMES) {
      throw new Error(`Adapter callbacks scheduled by a change kept scheduling more for ${MAX_CALLBACK_FRAMES} frames; the change never finished`);
    }
    // Registered after the tracked callbacks, so it runs after them in the same frame.
    await nextFrame();
    callbackFrames++;
  }
  const fenceBegin = performance.now();
  const fenced = await fence(kind);
  const end = performance.now();

  const mutationMs = changed - begin;
  const workCase: WorkCase = callbackFrames > 0 ? 'callbacks' : 'synchronous';
  // Callbacks that ran during an async change are already inside mutationMs.
  // If every tracked callback was cancelled, nothing ran: count from the fence.
  const firstCallback = observed.trackedCallbackStarts.find((start) => start >= changed) ?? fenceBegin;
  const workMs = workCase === 'callbacks' ? mutationMs + (end - firstCallback) : end - begin;
  return {
    begin,
    sample: {
      case: workCase,
      workMs: fenced ? workMs : null,
      mutationMs,
      callbacksMs: observed.trackedCallbackMs,
      fenceWaitMs: fenced ? end - fenceBegin : null,
      mainThreadMs: mutationMs + callbackTime(),
      elapsedMs: fenced ? end - begin : null,
      callbackFrames,
    },
  };
}

function numbers(values: (number | null)[]): number[] | null {
  return values.every((value) => value !== null) && values.length ? (values as number[]) : null;
}

export function summariseWork(samples: WorkSample[]): WorkSeries {
  const work = numbers(samples.map((sample) => sample.workMs));
  const fenceWait = numbers(samples.map((sample) => sample.fenceWaitMs));
  return {
    workMs: work && percentiles(work),
    fenceWaitMs: fenceWait && percentiles(fenceWait),
    mainThreadMs: percentiles(samples.map((sample) => sample.mainThreadMs)),
    cases: {
      callbacks: samples.filter((sample) => sample.case === 'callbacks').length,
      synchronous: samples.filter((sample) => sample.case === 'synchronous').length,
    },
    samples,
  };
}
