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

- `load.cpu`: the `load(scene)` call, plus the time of every
  `requestAnimationFrame` callback the adapter runs before the next frame.
  Adapters that draw in a rAF callback (Canvas 2D, Konva) and adapters that draw
  synchronously (Pixi) are therefore charged the same way.
- `load.gpuComplete`: from the start to the end of the fence that follows the
  first frame. Unavailable when the fence kind is `none`.
- `load.presentedProxy`: one more animation frame after that. This is a
  proxy: it cannot observe physical scanout, or prove that the compositor
  showed that frame.

**Motion.** Five camera or drag paths, each run for a fixed time with a fresh
start (camera reset, selection set, two frames, fence):

- `panZoom` (5 s): pan by (60 sin φ, 40 cos φ) CSS px and zoom × (1.1 + 0.1 sin φ),
  with φ = 2π t / 5 s.
- `pan` and `zoom` (5 s each): the same two motions alone.
- `drag1` and `drag100` (1 s each): nodes 0, or 0–99, moved by 12 sin φ px from
  their scene position.

For every frame, the harness records the synchronous mutation time, the
adapter's rAF callback time until the next frame, their sum (`cpu`), and the
interval between successive rAF timestamps. Inside a run, these become
p50/p95/p99 (nearest-rank: the smallest observed sample with at least p of the
samples at or below it). Missed frames are counted as
`max(0, round(interval / refresh) − 1)` per interval. This is a scheduling
proxy, not compositor frame telemetry.

**Edits.** Twelve single committed edits: node 0 moves between two x positions.
Each edit is timed as mutation + adapter rAF callbacks (`edit.cpu`), and from
the edit call to one frame after the fence that follows the next frame
(`edit.presentedProxy`).

**Memory.** Read after the run: `performance.memory.usedJSHeapSize` (precise
with the flag above), and for WebGPU an estimate of buffer and base-level
texture bytes created and not destroyed. Driver allocations, mip tails,
canvas backing stores, WebGL resources and GPU-process memory are not
observed. WebGL GPU bytes are reported as unavailable, not as zero.

**Instrumentation.** `harness/instrument.ts` is installed before any adapter
code loads. It wraps `requestAnimationFrame` to time callbacks. It records
every GPU device and WebGL/2D context created, so the harness can fence them.
It tracks WebGPU buffer and texture creation sizes, and collects WebGPU
validation errors and uncaught page errors. It does not wrap per-draw calls,
so its cost does not grow with the number of draw calls.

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
- `none`: no sound completion signal. GPU-complete is reported as unavailable,
  and presented-proxy values contain only animation frames.

### Canvas 2D: why the fence kind is `none`

Canvas 2D has no completion fence. The candidate was a 1 × 1 `getImageData`
readback after the frame, since a readback cannot return before the canvas
has been rasterised. `npm run probe:canvas2d-fence` tests that candidate. It
draws 10,000 or 100,000 rounded rectangles per frame for 200 frames on a fresh
page. It runs with a readback after every draw or none, and with
`willReadFrequently` false (the default) or true. It records a Chrome trace
and console messages. The results on Chrome 159, macOS 27.2, Apple M4 Pro
(`results/apple-m4-pro-12c-24gb-macos-27/probes/canvas2d-fence-2026-12-18/`) were:

| Nodes | Canvas | Readback | Draw JS ms (first 10 / last 50 frames) | Readback ms (first 10 / last 50) | Readback with nothing new drawn | GPU readback trace events |
| --- | --- | --- | --- | --- | --- | --- |
| 10,000 | default | every frame | 1.42 / 1.38 | 6.57 / 7.44 | 0.27 | 401 of 401 |
| 10,000 | default | never (one at end) | 1.44 / 1.34 | 7.45 at end | — | 1 of 1 |
| 10,000 | willReadFrequently | every frame | 1.28 / 1.07 | 6.77 / 7.19 | 0.00 | 0 of 401 |
| 100,000 | default | every frame | 16.97 / 16.62 | 41.0 / 41.4 | 0.29 | 401 of 401 |
| 100,000 | default | never (one at end) | 21.1 / 21.9 | 41.6 at end | — | 1 of 1 |
| 100,000 | willReadFrequently | every frame | 41.2 / 41.3 | 17.7 / 17.7 | 0.01 | 0 of 401 |

The "GPU readback trace events" are `RasterDecoderImpl::DoReadbackARGBImagePixelsINTERNAL`.
What this shows:

1. The readback waits for the rasterisation of the queued drawing. It costs
   0.27 ms with nothing new drawn, 7 ms after 10,000 shapes and 41 ms after
   100,000.
2. In this Chrome, repeated readback did not move the default canvas off the
   GPU. All 401 readbacks went through the GPU raster readback path. Readback
   and draw times in the last 50 frames match the first 10, and Chrome logged no
   console intervention. A canvas created with `willReadFrequently: true`
   never uses that path, so the trace tells the two modes apart. The protocol
   would need about 20 fences per sample, far fewer than 400.

Not proven:

- The behaviour on other Chrome versions, on Linux, or with a software GPU.
  Chrome's readback heuristics are internal and have changed before.
- That the readback measures the same thing as the GPU fences. It is
  synchronous, and it adds a GPU-to-CPU copy and a round trip that no normal
  display path pays (0.27 ms here). The other fences are asynchronous waits on
  work already submitted.

So Canvas 2D rows (the `canvas2d` reference and `konva`) report GPU-complete
as unavailable. Their presented proxies contain animation frames only. The
summary never compares a fence-dependent column across fence kinds. A
`canvas2d-readback` fence kind could be added later as its own kind, with a
per-sample trace check that the readbacks stayed on the GPU path.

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

Absolute differences below twice the timer step never count. Two measurements
on the test machine, half an hour apart, gave r = 0.82 % and r = 0.56 %. That is
a floor of 1.62 % and 1.12 % at 7 runs. The floor itself moves, so the summary
uses the newest noise file and names it.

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
- for Pixi, a silent fallback to the other backend.

A failed row stays in every table, marked failed, with its reasons, and it is
never used in a comparison.

### Pixel check

For each scene, every participant is loaded in a fresh context and shown at
the initial camera. The page waits ten frames, the fence and one more frame,
then takes a screenshot. Each screenshot is compared with the `canvas2d`
reference (`runner/pixel-diff.ts`):

- the image is divided into 16 × 16 device-pixel blocks, and the mean colour of
  each block is compared. Anti-aliasing differences average out inside a
  block, while a missing or misplaced object shifts the block mean by its whole
  area;
- the ink ratio: the number of pixels clearly different from the background
  (summed channel distance > 30), candidate over reference;
- for information: the mean per-pixel difference, and the share of pixels
  differing by more than 16 and 64.

Measured on the test machine (Chrome 159, M4 Pro), with the final adapters:

| Scene | Participant | Largest block difference | Blocks > 16 | Ink ratio | Mean pixel difference | Pixels > 16 |
| --- | --- | --- | --- | --- | --- | --- |
| rects | pixi:webgpu | 0.4 | 0 % | 1.0000 | 0.048 | 0.11 % |
| rects | pixi:webgl | 1.0 | 0 % | 0.9993 | 0.569 | 1.31 % |
| rects | konva | 0.1 | 0 % | 1.0000 | 0.064 | 0.00 % |
| mixed | pixi:webgpu | 1.0 | 0 % | 1.0002 | 0.362 | 0.67 % |
| mixed | pixi:webgl | 1.9 | 0 % | 1.0000 | 1.154 | 2.54 % |
| mixed | konva | 0.1 | 0 % | 1.0000 | 0.061 | 0.00 % |
| paths | pixi:webgpu | 4.3 | 0 % | 0.9997 | 0.257 | 0.62 % |
| paths | pixi:webgl | 4.3 | 0 % | 0.9997 | 0.744 | 1.91 % |
| paths | konva | 0.2 | 0 % | 1.0000 | 0.018 | 0.00 % |
| stress | pixi:webgpu | 1.8 | 0 % | 1.0051 | 0.810 | 1.93 % |
| stress | pixi:webgl | 3.8 | 0 % | 1.0025 | 3.418 | 8.10 % |
| stress | konva | 0.2 | 0 % | 1.0000 | 0.164 | 0.00 % |

The first version of the Pixi adapter missed the inner contour's stroke on
stroked rings. On `paths`, that produced a largest block difference of 99.7,
and 0.21 % of blocks over 16, on both Pixi backends. The whole-image measures
in that run looked fine (ink ratio 0.9989, mean pixel difference 0.37 on
WebGPU and 0.85 on WebGL). The
adapter now strokes a separate path (see `adapters/pixi/info.json`).

**Proposed threshold** (`runner/qualify.ts`): no block may differ by more than
16, and the ink ratio must stay within 0.99–1.01.

- Correct rows peak at a block difference of 4.3, which leaves a margin of
  almost 4 to the limit. The defect above scored 99.7.
- One missing `rects` object covers about 22 × 12 device pixels. Even when it
  straddles four blocks, one block holds at least 66 of those pixels. Every
  palette colour differs from the background by at least 134 in some channel,
  so that block mean moves by at least 34. `runner/qualify.test.ts` checks the
  same case on a synthetic image.
- Correct rows stay within 0.51 % of the reference ink. The ink range catches
  blank or largely partial frames.

Detection limits: in `stress`, an object is about 5 × 5 device pixels, so one
missing object moves its block mean by at most about 14, below the limit.
There, only a loss of more than about 1 % of all objects is caught, and only
through the ink ratio.
The check also compares one camera position only.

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
expose is recorded as `unknown`. Each sample also records the load average
and free memory before and after. The machine folder name is derived from the
CPU model, core count, memory and OS major version.

## What these numbers do not cover

- **Physical display.** Nothing here observes scanout. The presented proxy is
  "the fence, then one animation frame". It is frame-quantised, so for edits
  every participant lands near two frame intervals, and differences smaller
  than a frame are invisible in that column.
- **Motion frames are not fenced one by one.** Frame CPU time covers
  JavaScript on the main thread (mutation and adapter rAF callbacks). It does
  not cover GPU execution, Chrome's rasterisation of Canvas 2D drawing in the
  GPU process, or compositing. A GPU or raster cost that does not delay the
  next frame does not show up. One that does shows up only as frame intervals
  and missed frames. For Canvas 2D in particular, frame CPU time is the time
  to record drawing commands, not to rasterise them.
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
