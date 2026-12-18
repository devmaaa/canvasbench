# Methodology

This document states what each number includes, what it excludes, and what it
cannot observe. It describes what the code does. If the two ever disagree, the
code is right and this document has a bug.

## Principles

- **Same work.** Every participant draws the same scene bytes at the same
  viewport, device pixel ratio and camera. A pixel check against a plain
  Canvas 2D reference shows that each participant really drew the scene.
- **Production code.** Every library is the minified production build of an
  exactly pinned version, loaded from a static server. Each adapter is a
  separate chunk, and a page loads only the library it measures; the runner
  checks this for every sample.
- **Library defaults.** Adapters use library defaults, plus only what the
  library's own documentation recommends for performance. Every deviation is
  listed with a reason in `adapters/<name>/info.json`.
- **Raw data kept.** Every per-frame value of every sample is written to disk.
  Summaries are rebuilt from those files only.
- **Known resolution.** Before any comparison, the machine's noise floor is
  measured. Differences inside it are reported as not distinguishable.

## Scenes

The generator (`scenes/generate.ts`) uses xorshift32 random numbers from the
seed `0x4b544156`. It was ported from an internal lab and produces the same
bytes: the digests in `scenes/manifest.json` are the lab's digests for
`rects`, `mixed` and `stress`, and the lab code's output for `paths`. The lab
also generated text, shadow and image scenes from the same random stream. The
generator advances the stream past those draws so that `stress` keeps its bytes.

- `rects`: 10,000 rounded rectangles on a 100-column grid, eight colours.
- `mixed`: the same grid, alternating solid rectangle, ellipse, cubic path and
  horizontal-gradient rectangle (2,500 each), so that batching by type cannot hide
  submission cost.
- `paths`: 2,500 independently seeded closed paths: leaves and blobs, rounded
  stars and polygons, L/T/H/U silhouettes, and 148 two-contour rings. They have
  4–40 commands each, and most are small; a few reach 300 px. 358 use
  even-odd fill; 486 are filled and stroked; 68 are stroke-only. Strokes are
  centred with round joins.
- `stress`: 100,000 rounded rectangles on a 400-column grid.

All nodes start inside the 1440 × 900 page. The camera starts at (0, 0) with zoom 1.
Text, shadows and images are not in this slice: making them equivalent across
engines (fonts, shaping, blur definitions, image decoding) needs its own
investigation.

## Environment

- Google Chrome, driven by playwright-core 1.65.2 with `channel: 'chrome'`,
  headless by default. Flags: `--enable-unsafe-webgpu` (needed on Linux),
  `--enable-precise-memory-info`, and the three flags that stop background
  throttling. The hardware backend is used as the browser chooses; no software
  renderer flag is set.
- Viewport 1440 × 900 CSS px, device pixel ratio 2. Every canvas has a
  2880 × 1800 backing store.
- The page is served by `runner/server.ts` with `Cross-Origin-Opener-Policy:
  same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. The page is
  then cross-origin isolated, and `performance.now()` has 5 µs steps instead of
  100 µs. Each sample records `crossOriginIsolated`; a sample without isolation
  fails qualification.
- Each sample runs in a fresh browser context: no shared page, JS heap, cache or
  storage. All samples of a result set run in one browser process. The GPU
  process and its shader and pipeline caches are therefore shared between
  samples: "cold" means a cold page, not a cold GPU driver.

## The sample protocol

Code: `harness/protocol.ts`. One sample is one participant, one backend, one scene.

**Not timed.** Fetching and parsing the scene JSON, loading the adapter chunk,
creating the renderer (`create`), and measuring the refresh interval (median of
14 rAF intervals). Then the page waits for the fence and garbage is collected
through the DevTools protocol.

**Load.** The timer starts inside an animation frame callback. It covers:

- `load.mainThread`: the `load(scene)` call, plus the time of every
  `requestAnimationFrame` callback the adapter runs before the next frame.
  Adapters that draw in a rAF callback (Canvas 2D, Konva) and adapters that draw
  synchronously (Pixi) are therefore charged the same way.
- `load.complete`: from the start to the end of the fence that follows the
  first frame (see "Completed-frame time" below). Unavailable when the fence
  kind is `none`.
- `load.presentedProxy`: one more animation frame after that. This is a
  proxy: it cannot observe physical scanout, or prove that the compositor
  showed that frame.

**Idle fence cost.** Right after load, and again at the end of the sample,
the harness runs one fence and then nine more with nothing new drawn or
submitted, and records each of the nine. This is what the completion signal
costs on its own. For Canvas 2D it is also the evidence that the canvas was
still rasterised on the GPU (see "Is the canvas still on the GPU?").

**Motion.** Five camera or drag paths. Each is measured twice, in two separate
blocks that start fresh (camera reset, selection set, two frames, fence):

- `panZoom` (5 s): pan by (60 sin φ, 40 cos φ) CSS px and zoom × (1.1 + 0.1 sin φ),
  with φ = 2π t / 5 s.
- `pan` and `zoom` (5 s each): the same two motions alone.
- `drag1` and `drag100` (1 s each): nodes 0, or 0–99, moved by 12 sin φ px from
  their scene position.

The first block runs freely for the path's duration, with no fence between
frames. For every frame, the harness records the synchronous mutation time,
the adapter's rAF callback time until the next frame, their sum (main-thread
time), and the interval between successive rAF timestamps. Inside a run,
these become p50/p95/p99 (nearest-rank: the smallest observed sample with at
least p of the samples at or below it). Missed frames are counted as
`max(0, round(interval / refresh) − 1)` per interval. This is a scheduling
proxy, not compositor frame telemetry.

The second block is 60 fenced frames (`--completed-frames`). Each frame:
start the timer, apply the mutation, wait for the adapter's frame, run the
fence, stop the timer. The path phase advances by frame count, so the 60
frames visit the same path positions as the free-running block, however long
each frame takes. This gives completed-frame time p50/p95/p99 per run. The
fenced frames are never mixed into the main-thread, interval or missed-frame
statistics. The sample files also keep, per fenced frame, the fence time
alone, the main-thread time, and the time from the frame's rAF timestamp to
the end of the fence.

**Edits.** Twelve single committed edits: node 0 moves between two x positions.
Each edit is timed as mutation + adapter rAF callbacks (`edit.mainThread`),
and from the edit call to the end of the fence that follows the next frame
(`edit.completed`). The sample files also keep the old presented proxy (one
frame after the fence). It is not shown in the summary: it is quantised to
about two frame intervals for every participant, so it cannot separate them.

**Memory.** Read after the run: `performance.memory.usedJSHeapSize` (precise
with the flag above), and for WebGPU an estimate of buffer and base-level
texture bytes created and not destroyed. Driver allocations, mip tails,
canvas backing stores, WebGL resources and GPU-process memory are not
observed. WebGL GPU bytes are reported as unavailable, not as zero.

**Instrumentation.** `harness/instrument.ts` is installed before any adapter
code loads. It wraps `requestAnimationFrame` to time callbacks. It wraps
`HTMLCanvasElement.prototype.getContext` to record every WebGL, WebGL2 and 2D
context created on a canvas element, together with the `willReadFrequently`
value the creating call passed (or that it passed none); the options are
passed on unchanged. It records every `GPUDevice` requested through
`GPUAdapter.requestDevice`, tracks WebGPU buffer and texture creation sizes,
and collects WebGPU validation errors and uncaught page errors. Contexts of an
`OffscreenCanvas` are not recorded. It does not wrap per-draw calls, so its
cost does not grow with the number of draw calls.

## Fences

The harness, not the adapter, performs the fence, so every adapter of one kind
is fenced the same way. Each adapter declares its kind, and every result row
records it.

- `webgpu-submitted-work-done`: `GPUQueue.onSubmittedWorkDone()` on every
  device the page created.
- `webgl2-fence-sync`: `fenceSync(SYNC_GPU_COMMANDS_COMPLETE)` and `flush()` on
  every WebGL2 context. The sync is then polled with `clientWaitSync(…, 0, 0)`
  once per task. Tasks are scheduled with a `MessageChannel`, because nested
  `setTimeout(0)` is clamped to 4 ms and would round the result up to that step.
- `canvas2d-readback`: a 1 × 1 `getImageData` on every 2D canvas that is in
  the document, has a non-zero size and was not created with
  `willReadFrequently: true`. The call cannot return before the queued drawing
  of that canvas was rasterised.
- `none`: no sound completion signal (kept for future participants such as DOM
  or SVG). Completed times are reported as unavailable.

### Completed-frame time: what each signal includes

Completed-frame time is the latency until the work for a frame was finished,
as far as the participant's completion signal can tell. It is not the time
until the pixels were on the display: compositing and scanout come later and
are not observed.

| Signal | Includes | Does not include |
| --- | --- | --- |
| `canvas2d-readback` | Rasterisation of every queued draw command in Chrome's GPU process, then a GPU-to-CPU copy of one pixel and the round trip back to the page. It is synchronous: the main thread waits. | Compositing the canvas into the page. |
| `webgpu-submitted-work-done` | GPU execution of everything submitted to the queue, then the delivery of the promise resolution to the page. It is an asynchronous notification with its own delivery delay. | Presenting the canvas texture. |
| `webgl2-fence-sync` | GPU execution of every command before the sync, then polling: one task per poll, so the result is rounded up to the next task. Asynchronous, with its own delivery delay. | Presenting the drawing buffer. |

The idle fence cost (a fence with nothing new to wait for) shows each signal's
own overhead. Measured on the test machine (smoke run, 2 runs): about
0.3–0.4 ms for `canvas2d-readback`, 0.07–0.10 ms for
`webgpu-submitted-work-done`, and 0.9–1.0 ms for `webgl2-fence-sync`.

Because the signals differ, the summary never gives a "lower"/"higher" verdict
on a fence-dependent column across fence kinds. It shows both values and the
difference, labelled as indicative, and names the two kinds. Rows with the same
kind (Konva against the Canvas 2D reference) get normal verdicts.

Completed-frame time includes the wait from the mutation to the adapter's
next animation frame. When all work fits inside one frame, it is therefore
close to one frame interval (16.7 ms here) for every participant, and does not
separate them. Differences show once the work spills past the frame. The time
from the frame's rAF timestamp to the end of the fence is kept in the sample
files (`afterFrameStartMs`) but not shown in the summary yet.

### Canvas 2D: the readback fence

`npm run probe:canvas2d-fence` showed that a readback waits for the
rasterisation of the queued drawing. It draws 10,000 or 100,000 rounded
rectangles per frame for 200 frames on a fresh page, with a readback after
every draw or none, and with `willReadFrequently` false or true. Results on
Chrome 159, macOS 27.2, Apple M4 Pro
(`results/apple-m4-pro-12c-24gb-macos-27/probes/canvas2d-fence-2026-12-18/`):

| Nodes | Canvas | Readback | Draw JS ms (first 10 / last 50 frames) | Readback ms (first 10 / last 50) | Readback with nothing new drawn | GPU readback trace events |
| --- | --- | --- | --- | --- | --- | --- |
| 10,000 | `willReadFrequently: false` | every frame | 1.42 / 1.38 | 6.57 / 7.44 | 0.27 | 401 of 401 |
| 10,000 | `willReadFrequently: false` | never (one at end) | 1.44 / 1.34 | 7.45 at end | — | 1 of 1 |
| 10,000 | `willReadFrequently: true` | every frame | 1.28 / 1.07 | 6.77 / 7.19 | 0.00 | 0 of 401 |
| 100,000 | `willReadFrequently: false` | every frame | 16.97 / 16.62 | 41.0 / 41.4 | 0.29 | 401 of 401 |
| 100,000 | `willReadFrequently: false` | never (one at end) | 21.1 / 21.9 | 41.6 at end | — | 1 of 1 |
| 100,000 | `willReadFrequently: true` | every frame | 41.2 / 41.3 | 17.7 / 17.7 | 0.01 | 0 of 401 |

The "GPU readback trace events" are `RasterDecoderImpl::DoReadbackARGBImagePixelsINTERNAL`.

That probe passed `willReadFrequently: false` explicitly. A canvas created
with plain `getContext('2d')` behaves differently, which the first version of
this fence ran into: Chrome moved the reference canvas to CPU rasterisation
during the sample, and the check below caught it.
`getContextAttributes().willReadFrequently` reports `false` in both cases, so
the instrumentation records what the creating call passed.

#### Is the canvas still on the GPU?

`npm run probe:canvas2d-gpu-path` measures idle readbacks on a 2880 × 1800
canvas: 40 rounds, each drawing 10,000 rounded rectangles, one readback to
finish the drawing, then nine timed idle readbacks, as the harness does.
A Chrome trace counts GPU readback events, and console warnings are kept.
Results (`results/apple-m4-pro-12c-24gb-macos-27/probes/canvas2d-gpu-path-2026-12-18/`):

| Case | Round median of 9 idle readbacks, min / p50 / max | Single readback min / max | GPU readback trace events |
| --- | --- | --- | --- |
| `willReadFrequently: false`, normal browser | 0.165 / 0.195 / 0.275 ms | 0.150 / 0.840 ms | 400 of 400 |
| attribute not passed, normal browser | 0.000 / 0.000 / 0.005 ms | 0.000 / 19.6 ms | 2 of 400, then a console warning |
| `willReadFrequently: true`, normal browser | 0.000 / 0.000 / 0.000 ms | 0.000 / 0.010 ms | 0 of 400 |
| `willReadFrequently: false`, `--disable-accelerated-2d-canvas` | 0.000 / 0.000 / 0.000 ms | 0.000 / 0.010 ms | 0 of 400 |

What this shows:

1. On the GPU path, an idle readback is a round trip to the GPU process and
   costs at least 0.15 ms. On a CPU canvas, it is a memory copy of at most
   0.005 ms as a median of nine (single readbacks up to 0.01 ms).
2. With the attribute not passed, Chrome does two GPU readbacks, logs
   "Multiple readback operations using getImageData are faster with the
   willReadFrequently attribute set to true", and from then on draws that
   canvas on the CPU. The readback fence would therefore change what is
   measured after two fences. With `false` passed explicitly, all 400
   readbacks stayed on the GPU path.

So:

- The harness refuses (the sample fails at start) a fenced canvas whose
  creating call did not pass `willReadFrequently`. The Canvas 2D adapter now
  passes `willReadFrequently: false`, the specified default, explicitly (see
  its `info.json`). Konva already passes it in its own code.
- Every readback-fenced sample fails qualification when the median of its
  nine idle readbacks after load, or at the end, is below 0.05 ms
  (`READBACK_GPU_PATH_MIN_IDLE_MS` in `runner/qualify.ts`). That limit is ten
  times the largest CPU median measured and about a third of the smallest GPU
  median. In the same probe, short harness samples of `canvas2d` and `konva`
  qualified in the normal browser (idle medians 0.21–0.52 ms) and failed with
  "Canvas left the GPU raster path" in a browser started with
  `--disable-accelerated-2d-canvas`.

A sample makes about 350 readbacks with the default options (5 × 60 fenced
frames, 13 for edits, 20 idle, and the fences between blocks); the probe
kept 400 in a row on the GPU path.

#### Which Konva canvases are read

Konva 10.13 creates several 2D contexts. The harness records all of them per
sample (`result.fence.canvas2d`); in the smoke run there were four:

- the layer's scene canvas: in the document, 2880 × 1800, created with
  `willReadFrequently: false` passed explicitly (`SceneContext` in
  `konva/lib/Context.js`). The fence reads this one, and only this one;
- three canvases created with `willReadFrequently: true`, none in the
  document, all 0 × 0 at the end of the sample: the layer's hit canvas, the
  stage's hit buffer (`HitContext`), and, by its creation pattern, the 10 × 10
  probe that `Util.isCanvasFarblingActive` creates and then releases. They are
  never read: Chrome keeps such canvases in CPU memory, so a readback would
  prove nothing, and with `listening: false` nothing is drawn into the hit
  canvases.

A `SceneCanvas` also creates an off-document isolation canvas on demand
(for shapes with opacity); none appeared in these scenes. If it did, its
content would be drawn into the layer canvas, whose readback then waits for it.

Not proven:

- The behaviour on other Chrome versions, on Linux, or with a software GPU.
  Chrome's readback heuristics are internal and have changed before; the
  per-sample check exists for that reason.
- That the readback measures the same thing as the GPU fences. It is
  synchronous, and it adds a GPU-to-CPU copy and a round trip that no normal
  display path pays. That is why fence-dependent columns are only
  indicative across fence kinds.

## Statistics across runs

Each row (participant × backend × scene) has `runs` samples, 7 by default.
Participants are interleaved inside each run, and the order is reversed on
odd runs. Slow drift (thermal, background load) then affects every
participant, rather than whichever ran last. For each metric, the summary
reports the median across runs and the median absolute deviation (MAD,
unscaled). With an even number of runs, the median is the mean of the two
middle values. Every per-run value is kept in `summary.json` and in the
sample files.

## Noise floor

`npm run noise` measures the machine before any comparison and writes
`results/<machine>/noise/<time>.json`:

1. **Timer resolution.** The smallest non-zero step of `performance.now()` in
   the page. It was 5 µs, cross-origin isolated, on the test machine.
2. **Frame intervals.** 300 rAF intervals on a page that draws nothing. In
   headless Chrome these come from Chrome's own 60 Hz frame source, not the
   display.
3. **Run-to-run spread.** A fixed deterministic CPU task: fill 400,000 floats
   from xorshift, sort and sum them, about 25 ms. It runs on 15 fresh pages
   (fresh contexts, like samples), once cold and seven times warm. The command
   reports the median, MAD, minimum and maximum across pages. The checksum must
   match on every page.

From these: let `r` be the larger of the cold and warm MAD/median, and `n` the
number of runs per row. For normally distributed data, `1.4826 × MAD`
estimates the standard deviation. The standard error of a median of `n`
samples is about `1.2533 × sd / √n`. The difference of two independent
medians has √2 times that error. The smallest relative difference that
exceeds two standard errors (about a 95 % two-sided interval) is

    floor = 2 × √2 × 1.2533 × 1.4826 × r / √n

Absolute differences below twice the timer step never count. The committed
measurement on the test machine
(`results/apple-m4-pro-12c-24gb-macos-27/noise/2026-12-18T10-16-17.json`) gave
r = 0.56 %, a floor of 1.12 % at 7 runs. The floor moves between
measurements, so the summary uses the newest noise file and names it.

The summary compares each participant with the Canvas 2D reference, metric by
metric (`runner/noise-floor.ts`, `compareRows`). A difference is reported only
when it exceeds all three of the following. Otherwise the two rows are "not
distinguishable".

- the machine floor times the larger of the two medians;
- twice the timer step;
- two standard errors of the difference, estimated from the two rows' own MADs.

The floor is a lower bound. It is measured with a pure CPU task, and GPU-bound
or frame-quantised metrics can be noisier. The per-row term covers that,
because it uses each row's own spread. With few runs, MAD is a poor estimate
of spread (with 2 runs it is half the difference of the two values), so
verdicts from smoke runs are weak.

## Qualification

A row counts only if every sample qualified and the pixel check passed. A
sample fails on:

- an exception;
- a page error, crash or WebGPU validation error;
- a wrong node count;
- a missing result;
- a page that loaded another participant's adapter chunk;
- a page that was not cross-origin isolated;
- for Pixi, a silent fallback to the other backend;
- for the `canvas2d-readback` fence: no canvas read, or an idle readback
  median below 0.05 ms after load or at the end of the sample ("Canvas left the
  GPU raster path"; see "Is the canvas still on the GPU?").

A failed row stays in every table, marked failed, with its reasons, and it is
never used in a comparison.

Power and load are recorded for every sample, not judged: the power source and
low-power mode are read before each sample's page is opened, and the load
average before and after. The summary starts with a warning when any sample,
or the passport, was on battery power or in low-power mode, and its
qualification table shows the highest 1-minute load average seen per row.

### Pixel check

For each scene, every participant is loaded in a fresh context and shown in
two views:

- **initial**: the scene's initial camera, the whole scene;
- **zoomed**: 4 × the initial zoom, centred on world point (720, 450), the
  middle of the initial view (`ZOOMED_VIEW` in `harness/constants.ts`). It shows
  world x 540–900 and y 337.5–562.5.

For each view, the page waits ten frames, the fence and one more frame, then
takes a screenshot. Each screenshot is compared with the `canvas2d` reference
of the same view (`runner/pixel-diff.ts`):

- the image is divided into 16 × 16 device-pixel blocks, and the mean colour of
  each block is compared. Anti-aliasing differences average out inside a
  block, while a missing or misplaced object shifts the block mean by its whole
  area;
- the ink ratio: the number of pixels clearly different from the background
  (summed channel distance > 30), candidate over reference;
- for information: the mean per-pixel difference, and the share of pixels
  differing by more than 16 and 64.

Measured on the test machine (Chrome 159, M4 Pro), `npm run pixels`
(`results/apple-m4-pro-12c-24gb-macos-27/pixels/2026-12-18/pixels.json`):

| Scene | Participant | Largest block difference (initial / zoomed) | Blocks > 16, zoomed | Ink ratio (initial / zoomed) | Mean pixel difference (initial / zoomed) | Pixels > 16 (initial / zoomed) |
| --- | --- | --- | --- | --- | --- | --- |
| rects | pixi:webgpu | 0.4 / 1.7 | 0 % | 1.0000 / 0.9983 | 0.048 / 0.144 | 0.11 % / 0.32 % |
| rects | pixi:webgl | 1.0 / 1.8 | 0 % | 0.9993 / 0.9986 | 0.569 / 0.185 | 1.31 % / 0.43 % |
| rects | konva | 0.1 / 0.2 | 0 % | 1.0000 / 1.0000 | 0.064 / 0.017 | 0.00 % / 0.00 % |
| mixed | pixi:webgpu | 1.0 / 11.5 | 0 % | 1.0002 / 0.9979 | 0.362 / 0.558 | 0.67 % / 0.78 % |
| mixed | pixi:webgl | 1.9 / 11.4 | 0 % | 1.0000 / 0.9982 | 1.154 / 0.637 | 2.54 % / 1.01 % |
| mixed | konva | 0.1 / 0.2 | 0 % | 1.0000 / 1.0000 | 0.061 / 0.017 | 0.00 % / 0.00 % |
| paths | pixi:webgpu | 4.3 / **19.1** | 0.025 % | 0.9997 / 0.9990 | 0.257 / 0.253 | 0.62 % / 0.45 % |
| paths | pixi:webgl | 4.3 / **19.1** | 0.025 % | 0.9997 / 0.9990 | 0.744 / 0.372 | 1.91 % / 0.79 % |
| paths | konva | 0.2 / 2.2 | 0 % | 1.0000 / 1.0000 | 0.018 / 0.006 | 0.00 % / 0.00 % |
| stress | pixi:webgpu | 1.8 / 1.4 | 0 % | 1.0051 / 0.9991 | 0.810 / 0.287 | 1.93 % / 0.68 % |
| stress | pixi:webgl | 3.8 / 2.5 | 0 % | 1.0025 / 0.9989 | 3.418 / 0.688 | 8.10 % / 1.61 % |
| stress | konva | 0.2 / 0.2 | 0 % | 1.0000 / 1.0000 | 0.164 / 0.049 | 0.00 % / 0.01 % |

The zoomed view shows a real difference that the initial view hid. Pixi
converts curves into line segments when it builds a `Graphics` object's
geometry, not for each frame. At 4 × the facets are visible: ring
outlines become polygons, and the peak of a cubic segment is cut flat. That
moves blocks by 11.5 on `mixed` and up to 19.1 on `paths` (5 blocks over 16),
so both Pixi rows fail the pixel check on `paths`. The Canvas 2D reference and
Konva draw curves at the device resolution of each frame. Whether Pixi's
bezier smoothness setting would close the gap has not been tried.

The first version of the Pixi adapter missed the inner contour's stroke on
stroked rings. On `paths`, that produced a largest block difference of 99.7,
and 0.21 % of blocks over 16, on both Pixi backends. The whole-image measures
in that run looked fine (ink ratio 0.9989, mean pixel difference 0.37 on
WebGPU and 0.85 on WebGL). The
adapter now strokes a separate path (see `adapters/pixi/info.json`).

**Proposed threshold** (`runner/qualify.ts`, the same for both views): no block
may differ by more than 16, and the ink ratio must stay within 0.99–1.01.

- In the initial view, correct rows peak at a block difference of 4.3. In the
  zoomed view, rows without curve flattening peak at 2.5 (Pixi on `stress`) and
  2.2 (Konva on `paths`). The missing stroke above scored 99.7.
- One missing `rects` object covers about 22 × 12 device pixels in the initial
  view. Even when it straddles four blocks, one block holds at least 66 of those
  pixels. Every palette colour differs from the background by at least 134 in
  some channel, so that block mean moves by at least 34.
- In the zoomed view, a `stress` object covers about 20 × 20 device pixels.
  Wherever it falls on the block grid, one block holds at least 10 × 10 of
  them, so one missing object moves that block by at least about 52.
  `runner/qualify.test.ts` checks both cases on synthetic images, and that the
  same object at 1 × stays below the limit.
- Correct rows stay within 0.51 % of the reference ink in both views. The ink
  range catches blank or largely partial frames.

The limit was not changed for the zoomed view: 16 sits between the correct
rows (2.5 at most) and a missing object (52 or more), and the only rows above
it are the visible curve flattening described above. Raising it to about 20
would let Pixi pass `paths` again; that would be a decision to accept faceted
curves at 4 ×, not a measurement correction, so it is left to review.

Detection limits: in the initial view of `stress`, an object is about 5 × 5
device pixels, so one missing object moves its block mean by at most about 14,
below the limit; there, only a loss of more than about 1 % of all objects is
caught, through the ink ratio. The zoomed view catches a single missing
object, but only inside its region, which holds about 7 % of the `stress`
objects. Both views are still images: neither checks motion frames.

## Machine passport

Written into `meta.json` of every result set and every noise file
(`runner/passport.ts`):

- CPU model, core count and architecture;
- total and free memory;
- OS name, version and kernel;
- Node version;
- Chrome version, headless or headed, and the launch flags;
- WebGPU adapter vendor, architecture, device, description and features;
- WebGL unmasked vendor, renderer and version;
- viewport, device pixel ratio, measured refresh interval, and whether the
  page is cross-origin isolated;
- power source and low-power mode;
- load average.

Power comes from `pmset` on macOS and from `/sys/class/power_supply` and
`/sys/firmware/acpi/platform_profile` on Linux. Anything the platform does not
expose is recorded as `unknown`. Each sample also records the power state
(read before its page is opened, outside the timed part), the load average
and free memory before and after, and the page's console warnings and errors. The machine folder name is derived from the
CPU model, core count, memory and OS major version.

## What these numbers do not cover

- **Physical display.** Nothing here observes scanout or compositing.
  Completed-frame time ends when the participant's completion signal says the
  work is done; the load presented proxy is "the fence, then one animation
  frame", which is frame-quantised.
- **Main-thread time is not the cost of a frame.** It covers JavaScript on
  the main thread (mutation and adapter rAF callbacks). It does not cover GPU
  execution, Chrome's rasterisation of Canvas 2D drawing in the GPU process, or
  compositing. For Canvas 2D in particular, it is the time to record drawing
  commands, not to rasterise them. The completed-frame table and the frame
  intervals and missed frames of the free-running block are where that hidden
  cost shows.
- **Completed frames differ in kind.** The three completion signals include
  different overheads (see "Completed-frame time: what each signal includes"),
  so values across fence kinds are indicative. Completed-frame time also
  includes the wait until the adapter's frame, so it is close to one frame
  interval for every participant whose work fits in a frame.
- **Headless frame timing.** In headless mode, Chrome produces frames at its
  own 60 Hz, not at the display's refresh rate. Missed-frame counts are
  relative to that.
- **Shared GPU process.** Samples share one browser process, so shader and
  pipeline caches persist between samples of one result set.
- **Memory scope.** See the sample protocol: JS heap and a WebGPU creation-size
  estimate only.
- **Editing semantics.** Drags and edits are programmatic writes. There is no
  pointer input, hit testing, snapping, selection drawing or undo. Konva's hit
  graph is turned off (see its `info.json`), and no participant keeps one.
- **Culling.** No participant culls off-screen objects; none does by default.
  During pan and zoom a few edge objects leave the view and are still drawn.
- **Text, images, shadows, filters** are not measured in this slice.
- **One machine.** A result set describes one machine, browser version and
  power state. Results from different machines are not comparable.
