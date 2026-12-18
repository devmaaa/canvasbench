# Methodology

This document states what each number includes, what it excludes, and what it
cannot observe. It describes what the code does. If the two ever disagree, the
code is right and this document has a bug.

CanvasBench measures any 2D renderer that implements the adapter contract
(`adapters/contract.ts`). A **participant** is a renderer together with its
adapter, and the rules below are the same for every participant. Where this
document names Canvas 2D, PixiJS or Konva, it reports what was observed with
the adapters included in this repository, as evidence for a rule.

## Principles

- **Same work.** Every participant draws the same scene bytes at the same
  viewport, device pixel ratio and camera. A pixel check against a plain
  Canvas 2D reference shows that each participant really drew the scene.
- **Production code.** Every renderer is the minified production build of an
  exactly pinned version, loaded from a static server. Each adapter is a
  separate chunk, and a page loads only the renderer it measures; the runner
  checks this for every sample.
- **Renderer defaults.** Adapters use the renderer's defaults, plus only what
  its own documentation recommends for performance. Every deviation is
  listed with a reason in `adapters/<name>/info.json`.
- **Raw data kept.** Every per-frame value of every sample is written to disk.
  Summaries are rebuilt from those files only.
- **Known resolution.** Before any comparison, the machine's noise floor is
  measured. A difference is marked only when a paired confidence interval
  excludes zero and the estimate exceeds that floor.
- **Complete sessions.** A result folder is one session, described by a
  manifest written before the first sample. Participants are compared only
  when the folder holds exactly that session.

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

- Google Chrome, driven by the version of `playwright-core` pinned in
  `package.json` with `channel: 'chrome'`,
  headless by default. Flags: `--enable-precise-memory-info` and the three
  flags that stop background throttling; on Linux only, also
  `--enable-unsafe-webgpu`, which WebGPU still needs there. On macOS and
  Windows WebGPU is on by default, so participants run in the browser users
  get. The passport records the flags actually passed. The hardware backend
  is used as the browser chooses; no software renderer flag is set.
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

Code: `harness/protocol.ts`, driven in phases by `runner/sample.ts`. One sample
is one participant, one backend, one scene.

**Not timed.** Fetching and parsing the scene JSON, loading the adapter chunk,
creating the renderer (`create`), and measuring the refresh interval (median of
14 rAF intervals). Then the page waits for the fence and garbage is collected
through the DevTools protocol.

**Load.** The timer starts inside an animation frame callback. Load is
measured as a change like any other (see "Work time" below):

- `load.mainThread`: the `load(scene)` call, plus the time of every
  `requestAnimationFrame` callback the adapter runs before the fence.
  Adapters that draw in a rAF callback (Canvas 2D, Konva) and adapters that draw
  synchronously (Pixi) are therefore charged the same way.
- `load.work`: load work time. Unavailable when the fence kind is `none`.
- `load.presentedProxy`: from the start of `load` to one animation frame after
  the end of its fence. This is a proxy: it cannot observe physical scanout, or
  prove that the compositor showed that frame. It is shown in the Load table
  only.

**Idle fence cost.** Right after load, and again at the end of the sample,
the harness runs one fence and then nine more with nothing new drawn or
submitted, and records each of the nine. This is what the completion signal
costs on its own. For Canvas 2D it is also the evidence that the canvas was
still rasterised on the GPU (see "Is the canvas still on the GPU?").

**Motion.** Five camera or drag paths. Each is measured twice, in two separate
blocks that start fresh (camera reset, selection set, two frames, fence). After
each drag block, outside the timers, the dragged nodes are put back at their
scene positions (`drag(count, 0)`, settled like a timed change), so every block
starts from the scene as loaded and leaves it that way. Before this, nodes
0–99 stayed displaced by the last drag offset (about 11.3 px with 60 fenced
frames), and later blocks measured a slightly different scene:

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
least p of the samples at or below it). Missed rAF intervals are counted as
`max(0, round(interval / refresh) − 1)` per interval, and reported as a share
of all intervals. This is a scheduling proxy, not compositor frame telemetry:
it counts gaps between `requestAnimationFrame` timestamps, not frames that
failed to reach the display.

The second block is 60 fenced frames (`--fenced-frames`), each measured as one
change for work time (see "Work time" below), one after another. The path
phase advances by frame count, so the 60 frames visit the same path positions
as the free-running block, however long each frame takes. This gives work time
p50/p95/p99 per run. The fenced frames are never mixed into the main-thread,
interval or missed-interval statistics. The sample files keep every fenced frame:
its case, work time, mutation, tracked callbacks, fence wait, main-thread time,
frames waited, and the frame-quantised elapsed time (start of the change to the
end of the fence, idle waiting included), which no table shows.

**Edits.** Twelve single committed edits: node 0 moves between two x positions.
Each edit is measured as a change, like a fenced motion frame: main-thread time
(`edit.mainThread`, mutation plus adapter rAF callbacks) and work time
(`edit.work`). The earlier edit presented proxy (one frame after the fence) is
no longer recorded: it was quantised to about two frame intervals for every
participant. After the edits, outside the timers, node 0 is put back at its
scene x.

**End state.** A sample therefore ends with the scene as loaded: the initial
camera, every node at its scene position, nothing selected. From the last
restore on, the adapter's animation-frame callbacks are held back (see
"Operation verification"); the idle fences at the end run, the heap is read,
and the runner takes one screenshot of the timed page. It is compared with the
reference participant's drawing of the loaded scene at the initial camera,
with the initial-view pixel limits. A wrong final image fails the sample
("End of sample, initial view: …"). This shows that the page that was timed
drew the scene, which the separate pixel-check page cannot show.

**Memory.** The page runs in two phases: load (with the idle fences after it),
then every motion block and the edits. After each phase the runner forces a
garbage collection through the DevTools protocol
(`HeapProfiler.collectGarbage`) and reads `performance.memory.usedJSHeapSize`
(precise with the flag above): `memory.jsHeapAfterLoadBytes` after load and
`memory.jsHeapBytes` at the end of the sample. Before this, the end value was
read without a collection and included whatever garbage the blocks had left: in
a 2-run smoke run, Pixi WebGL on `rects` read 47.8 and 53.2 MiB and Konva on
`stress` 89.2 and 69.9 MiB. With the collection, every row of the same smoke
run repeated within 0.2 MiB. The collection after load runs between load and
the first block, outside every timer; the blocks therefore start with a
collected heap. For WebGPU the sample also records an estimate of buffer and
base-level texture bytes created and not destroyed. Driver allocations, mip
tails, canvas backing stores, WebGL resources and GPU-process memory are not
observed. WebGL GPU bytes are reported as unavailable, not as zero.

**Instrumentation.** `harness/instrument.ts` is installed before any adapter
code loads. It wraps `requestAnimationFrame` to time callbacks, and
`cancelAnimationFrame`, to know which callbacks a measured change scheduled
and which of those are still pending (see "Work time"). It wraps
`HTMLCanvasElement.prototype.getContext` to record every WebGL, WebGL2 and 2D
context created on a canvas element, together with the `willReadFrequently`
value the creating call passed (or that it passed none); the options are
passed on unchanged. It records every `GPUDevice` requested through
`GPUAdapter.requestDevice`, tracks WebGPU buffer and texture creation sizes,
and collects WebGPU validation errors and uncaught page errors. Contexts of an
`OffscreenCanvas` are not recorded. It does not wrap per-draw calls, so its
cost does not grow with the number of draw calls.

It also watches for lost contexts, because a lost WebGL context or WebGPU
device draws nothing and its fence returns at once: fast, empty frames. It
listens for `webglcontextlost` on every canvas with a WebGL context and
`contextlost` on every canvas with a 2D context, and waits on the `lost`
promise of every `GPUDevice`. The listeners do not call `preventDefault`, so
the browser handles a loss exactly as without them. A loss fails the sample
("Context lost: …"). One exception: a WebGL context that the page itself asked
to lose through `WEBGL_lose_context.loseContext()` (the wrapper on
`getExtension` notes which). PixiJS does this on purpose with the probe context
of its WebGL support check (`isWebGLSupported`), on every page that starts its
WebGL renderer; failing on it would fail every Pixi WebGL sample. Such losses
are counted, not judged; every sample records the count
(`result.deliberateContextLosses`). If a participant lost its drawing context that way,
its drawing would be missing, and the end-of-sample screenshot and the pixel
check would catch that instead.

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
  or SVG). Work times are reported as unavailable.

### Work time

Work time is how long the participant's work for one change (a fenced motion
frame, the load, or an edit) took, from its start until its completion signal
reported it finished, without idle waiting for the next animation frame. Code:
`harness/work.ts`.

**Which callbacks belong to the change.** The rAF wrapper marks a callback as
*tracked* when it is scheduled while the change call runs, or by a tracked
callback while it runs. A callback that an adapter re-schedules every frame
from before the change is not tracked. PixiJS has one: its event system adds a
listener to `Ticker.system`, which then requests a frame every frame (about
0.01 ms each in the smoke run), although the adapter stops the application
ticker. Counting every pending callback would have put Pixi in the callbacks
case for every change, and the wait would never have ended.

**The two cases.** Let the change call run from `t0` to `t1` (awaited if it
returns a promise).

- *callbacks*: the change left tracked callbacks pending. The harness requests
  an animation frame after the change, so its own callback runs after the
  tracked ones in the same frame. When no tracked callback is pending any more,
  it runs the fence right there, inside that frame's animation-frame phase. Let
  `c0` be the start of the first tracked callback and `f` the end of the
  fence. Work time = `(t1 − t0) + (f − c0)`. The idle gap from `t1` to `c0` is
  left out. If a tracked callback schedules another, the harness waits for
  that frame too, and the gap between those frames is counted: the adapter
  chose to spread its work over frames. After 10 frames with tracked callbacks
  still pending, the sample fails. Neither Canvas 2D nor Konva chains
  callbacks; both are in this case for every change.
- *synchronous*: the change left no tracked callback pending. The harness runs
  the fence right after the change, without waiting for a frame. Work time =
  `f − t0`. Pixi (`app.render()` inside every change) is in this case for every
  change.

Each sample keeps, per change: the case, the work time, the parts
(`mutationMs`, `callbacksMs` for tracked callbacks, `fenceWaitMs` for the fence
call alone), main-thread time, the number of frames waited, and the elapsed
time from `t0` to `f` with idle waiting included. The parts do not add up to
the work time exactly: work time also contains untracked callbacks and browser
work between the first tracked callback and the fence.

**Consecutive changes never overlap.** Each change starts after the previous
fence completed. After a change in the callbacks case, the next one starts at
once, still inside that frame. After a synchronous change, the harness first
waits for the next animation frame. Otherwise synchronous changes would run
back to back in one task without the browser ever presenting a frame, and a
WebGPU participant would draw each change into the same, never-presented
canvas texture. This keeps one presented frame per change in both cases.

**When Pixi has submitted its work.** In PixiJS 8.23.0, `app.render()` runs
the renderer's `prerender`, `renderStart`, `render`, `renderEnd` and
`postrender` runners synchronously (`rendering/renderers/shared/system/AbstractRenderer.mjs`).
On WebGPU, `GpuEncoderSystem.postrender` ends the render pass and calls
`device.queue.submit` (`rendering/renderers/gpu/GpuEncoderSystem.mjs`), so all
of the frame's commands are submitted before `render()` returns, and
`onSubmittedWorkDone` right after it covers them. With `antialias: true` the
multisample resolve into the canvas texture is part of that render pass
(`resolveTarget` in `GpuRenderTargetAdaptor.mjs`). On WebGL, Pixi issues GL
calls during `render()` and never calls `flush()`; the commands sit in the
context's command buffer until a flush. The fence calls `fenceSync` and then
`flush()`, so it covers them. What it cannot cover on WebGL is the resolve of
the multisampled default framebuffer (Pixi passes `antialias: true` to
`getContext` when it renders without its own back buffer, the default), which Chrome does when it hands the drawing buffer to the
compositor, after the change; that is the same in both cases and for every
WebGL participant. Nothing in Pixi's render path waits for the end of the task
or the frame (the only `requestAnimationFrame` callers in the library are
`Ticker` and the resize plugin).

**Where the definition is limited.**

- The harness cannot see draw calls, only callbacks. An adapter that draws
  synchronously inside the change *and* schedules a callback is in the
  callbacks case. GPU work it submitted during the change can then run during
  the idle gap that work time leaves out, so work time can understate it by up
  to that overlap. No current participant does both.
- An adapter that draws only from a loop it started earlier (a running ticker
  that renders whatever changed) schedules nothing during the change, is put in
  the synchronous case and is fenced before it drew. Its work time would be
  wrong. No current participant does this; the adapter contract now says so.
  Such an adapter now fails qualification instead of producing wrong numbers
  silently: operation verification and the end-of-sample screenshot both see
  the frame the fence finished, not a later one (the `late-frame` control,
  see "Operation verification"). Measuring such adapters correctly is still
  open.
- In the callbacks case the fence runs inside the animation-frame phase,
  before Chrome paints and composites that frame. For Canvas 2D the readback
  forces rasterisation of what the callbacks drew, so that rasterisation is
  inside work time. Compositing is not, in any case.
- `c0` is the start of the first tracked callback, so untracked callbacks that
  run before it in the same frame (Pixi's system ticker, which has no tracked
  callbacks anyway) are not counted.
- The idle fence cost is not subtracted. It is shown next to work time.

**Sanity checks in the smoke run** (2 runs, 1 s paths, battery power, so the
headless frame source ran at 30 Hz: every sample measured a refresh interval of
33.33 ms):

- On `stress`, Canvas 2D drag frames (zoom 1, the whole scene on screen) had a
  work time of 58.2–58.5 ms: main thread 17.0–17.2 ms plus a fence wait of
  41.2–41.6 ms, the rasterisation time `probe:canvas2d-fence` measured (41.0–41.6
  ms). Pan+zoom frames read 48.1–48.3 ms with a 30.5–31.1 ms fence wait: at zoom
  1.0–1.2 part of the scene is off screen and is not rasterised.
- On `rects`, pan+zoom work p50 differed by participant: Canvas 2D 10.6 ms,
  Pixi WebGL 6.6–7.4 ms, Pixi WebGPU 7.7–8.7 ms, Konva 18.7–18.8 ms. The
  frame-quantised elapsed time was one frame interval for all callbacks-case
  rows.
- No change of any sample had a work time below its main-thread time (0 of
  5,008).

### Work time: what each signal includes

Work time ends when the participant's completion signal says the work was
finished. It is not the time until the pixels were on the display:
compositing and scanout come later and are not observed.

| Signal | Includes | Does not include |
| --- | --- | --- |
| `canvas2d-readback` | Rasterisation of every queued draw command in Chrome's GPU process, then a GPU-to-CPU copy of one pixel and the round trip back to the page. It is synchronous: the main thread waits. | Compositing the canvas into the page. |
| `webgpu-submitted-work-done` | GPU execution of everything submitted to the queue, then the delivery of the promise resolution to the page. It is an asynchronous notification with its own delivery delay. | Presenting the canvas texture. |
| `webgl2-fence-sync` | GPU execution of every command before the sync, then polling: one task per poll, so the result is rounded up to the next task. Asynchronous, with its own delivery delay. | Presenting the drawing buffer, and the resolve of a multisampled default framebuffer, which Chrome does at that point. |

The idle fence cost (a fence with nothing new to wait for) shows each signal's
own overhead. Measured on the test machine (smoke run, 2 runs): about
0.3–0.4 ms for `canvas2d-readback`, 0.07–0.10 ms for
`webgpu-submitted-work-done`, and 0.7–1.0 ms for `webgl2-fence-sync`.

Because the signals differ, the summary never marks a difference on a
fence-dependent column across fence kinds as resolved. It shows both values,
the estimate and its interval, labelled as indicative, and names the two
kinds. Rows with the same kind (Konva against the Canvas 2D reference) are
judged by the normal rule (see "Statistics across runs").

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

## Result sessions

A result folder is one session (code: `runner/session/`). Before the first
sample, `npm run bench` writes `session.json`, the session manifest, and never
changes it afterwards. It holds:

- a schema version, an id and the start time;
- the options, the scene digests, the rows (in A/A mode, the two labels and
  the participant they both measure) and the reference row;
- the exact set of samples the session will produce (scene × row × run, with
  file names) and of pixel-check records (scene × state × row);
- the commit, a SHA-256 of every source file that can affect measurement
  (`harness/`, `adapters/`, `scenes/`, `runner/` without tests, and the root
  files that pin versions), and of every built file in `dist/` except
  `build-info.json`, with the per-file hashes;
- the noise calibration the session is judged with, copied whole (see "Noise
  floor"), or none with the reasons.

The manifest is a separate file rather than part of `meta.json` because
`meta.json` is rewritten when the run finishes; the manifest is created with
exclusive creation and its hash goes into every sample. Each sample file is
created once and stamped with the session id, the manifest's hash, the build
hash measured right before the sample, and an id of its own. The run stops if
`dist/` changes during a session.

A new session never writes into a folder that holds files: a named folder
(`--label`, `--out`) is refused, and the default folder of the day gets a
suffix (`-2`, `-3`, …). `--resume` continues an interrupted session in a named
folder only when the build hash, options, rows and scene digests are the same;
it keeps the samples already written and the calibration in the manifest.

The summary reads only the manifest's set. It reports by file name every
sample that is missing, extra, unreadable, of an unknown schema, written under
another file name, a copy of another sample (same sample id), from another
session or build, or written before the manifest last changed, and every
missing, extra or duplicated pixel record. If there is any such problem, or
no manifest at all (folders written before sessions existed), the summary
still shows the tables of what is there, marked incomplete at the top, and
makes no comparison between participants.

## Statistics across runs

Each row (participant × backend × scene) has `runs` samples, 10 by default.
Participants are interleaved inside each run, and the order is reversed on
odd runs. Slow drift (thermal, background load) then affects every
participant, rather than whichever ran last. For each metric, the per-metric
tables report the median across runs, the median absolute deviation (MAD,
unscaled) and the range (minimum–maximum across runs): a MAD can hide data
with two modes, a range cannot. With an even number of runs, the median is the
mean of the two middle values. Every per-run value is kept in `summary.json`
and in the sample files.

**Percentiles of small samples.** A nearest-rank p95 of 12 values and a p99 of
60 values are the maximum. The summary therefore reports a p95 only when every
run of the row had at least 20 values, and a p99 only with at least 100. Below
that the cell gives the smallest count and the median of the per-run maxima,
named as the maximum. With the defaults, a 5 s camera path at 60 Hz (about
300 free-running frames) supports all three; a 1 s drag path (about 60
frames) and the 60 fenced frames support p50 and p95 but not p99. The sample
files keep every percentile as the page computed it.

**Paired differences.** The samples of one run index were taken next to each
other in time, so each run gives one difference, candidate − reference, for
each metric (`runner/statistics/`). Runs missing from either row are left out.
For these differences the summary reports:

- the Hodges–Lehmann estimate: the median of the Walsh averages
  (d_i + d_j) / 2, i ≤ j;
- the distribution-free confidence interval that goes with the Wilcoxon
  signed-rank statistic: [W(k), W(M + 1 − k)] of the M = n(n + 1)/2 sorted
  Walsh averages, at the smallest exact level 1 − 2 P(W⁺ ≤ k − 1) that is at
  least 95 %. The null distribution of W⁺ is computed exactly for the actual
  number of pairs (the number of subsets of {1, …, n} with each sum), with no
  normal approximation. The level reached is stated in the summary:

| Pairs | 1–5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Exact level | no interval | 96.88 % | 95.31 % | 96.09 % | 96.09 % | 95.12 % | 95.80 % | 95.75 % |

With fewer than 6 pairs, even the widest interval (from the smallest to the
largest Walsh average) has a level below 95 %. The summary then shows both
medians and the estimate, says that the number of runs supports no interval,
and marks nothing.

**What the interval assumes.** The signed-rank interval assumes that the
paired differences are independent and symmetric around their centre. Under
"no difference", the two samples of a run are two draws from one
distribution, so their difference is symmetric whatever that distribution is:
two modes, rare outliers or skew. Two things can break this:

- *Position in the run.* The reference runs first on even runs and last on
  odd runs. If position itself changes a value by p, the differences are
  centred on +p on even runs and −p on odd runs. A seeded simulation
  (`runner/statistics/paired.test.ts`) shows that this makes the interval
  more conservative, not less: with p equal to the run-to-run spread, the
  interval excluded zero in 1.8 % of 20,000 cases at 10 runs (stated 4.9 %),
  and in none at p three times the spread. It costs power, and with an odd
  number of runs the estimate is biased by about p/n because one position
  occurs once more. Even run counts avoid that bias.
- *Ties.* The exact level holds for continuous data. Missed rAF intervals are
  counts, often 0 against 0. Ties and zero differences widen the interval: in
  the simulation, discrete counts were marked in 2.4–2.6 % of cases against a
  stated 4.7–4.9 %.

**The rule.** A difference is marked **resolved** only when its interval
excludes zero *and* the estimate is larger than the machine's noise floor for
that metric (next section). Everything else is "not resolved at this number
of runs", which is not evidence that the two rows are equal. Only four
primary metrics can carry a mark:

- load work (`load.work`);
- pan+zoom work p50 (`panZoom.work.p50`);
- drag 100 work p50 (`drag100.work.p50`);
- pan+zoom missed rAF intervals (`panZoom.missed`).

Every comparison is a chance of a false mark, so few metrics carry one. The
comparison tables of `summary.md` show only these. Every other metric gets its
estimate and interval in a separate table and in `summary.json`, never
marked. Across different fence kinds, fence-dependent metrics show both
values, the estimate and the interval, labelled indicative, never resolved.
The summary states how many primary comparisons could carry a mark, how many
do, and how many false marks chance alone would give at most if nothing
differed: the sum of 1 − level over those comparisons.

Seeded simulation of two rows drawn from the same distribution (mean 10,
50,000 cases each; floor 1.83 % as on the test machine):

| Data | Runs | Stated (1 − level) | Marked, interval alone | Marked, interval and floor |
| --- | --- | --- | --- | --- |
| normal, sd 1 % | 3 / 5 | no interval | 0 % | 0 % |
| normal, sd 1 % | 7 / 10 | 4.69 % / 4.88 % | 4.72 % / 4.87 % | 0.08 % / 0.01 % |
| normal, sd 5 % | 7 / 10 | 4.69 % / 4.88 % | 4.69 % / 4.78 % | 4.65 % / 4.76 % |
| two modes 10 % apart, sd 1 % | 7 / 10 | 4.69 % / 4.88 % | 4.60 % / 4.97 % | 4.01 % / 4.45 % |
| rare outlier (10 % of runs +30 %) | 7 / 10 | 4.69 % / 4.88 % | 4.77 % / 4.93 % | 1.46 % / 1.25 % |

A real shift of one floor was marked in about half the cases at sd 1 %, and a
shift of two floors in more than 99.9 %, at both 7 and 10 runs. The previous
rule (difference of medians against a MAD-based threshold) gave 50 % false
verdicts on the two-mode data at any number of runs, and issued verdicts from
a single run.

**A/A control.** `npm run bench -- --aa=konva:canvas2d` measures one
participant under two row labels (`konva:canvas2d+a` and `+b`), interleaved
and reversed like two participants, and compares them through the whole
pipeline. The pixel check runs once and its records serve both labels. The
summary of an A/A session also applies the rule to every metric that has a
floor and reports how many would be marked, next to the number chance alone
would give.

## Noise floor

`npm run noise` measures the machine and writes
`results/<machine>/noise/<time>.json`:

1. **Timer resolution.** The smallest non-zero step of `performance.now()` in
   the page. It was 5 µs, cross-origin isolated, on the test machine.
2. **Frame intervals.** 300 rAF intervals on a page that draws nothing. In
   headless Chrome these come from Chrome's own frame source, not the
   display.
3. **Run-to-run spread.** A fixed deterministic CPU task: fill 400,000 floats
   from xorshift, sort and sum them, about 25 ms. It runs on 15 fresh pages
   (fresh contexts, like samples), once cold and seven times warm. The command
   reports the median, MAD, minimum and maximum across pages. The checksum must
   match on every page.

The noise floor is the smallest difference the summary treats as practically
meaningful on this machine. It is not a significance test, and it does not
shrink with more runs; the interval of the previous section decides whether a
difference is resolved at all. Let `r` be the larger of the cold and warm
MAD/median. `1.4826 × r` estimates the relative standard deviation of one
fresh-page run of a fixed task, and the floor is two of those:

    relative floor = 2 × 1.4826 × r

For a time metric, the floor is that share of the larger of the two medians,
and at least twice the timer step. For missed rAF intervals, it is the larger
of the empty page's share of missed intervals and two intervals of the path
(two refresh intervals over the path's duration: 0.67 % on a 5 s camera path
at 60 Hz). Memory metrics have no floor and are never marked. The committed
measurement on mains power
(`results/apple-m4-pro-12c-24gb-macos-27/noise/2026-12-18T11-41-32.json`) gave
r = 0.62 %, a floor of 1.83 %.

The floor is a lower bound. It is measured with a pure CPU task, and GPU-bound
or frame-quantised metrics can be noisier; their own spread widens their
interval, which is what keeps them from being marked.

**Which calibration judges a session.** When a session starts, it takes the
newest noise file of its machine that fits: page cross-origin isolated, the
same power source and browser version as the session's passport, and a
refresh interval within 5 % of the session's. It copies that file whole into
`session.json`, and notes the newer files it passed over and why. A summary
uses only that stored calibration, so adding a noise file never changes an
existing summary. Without a usable calibration the session still runs, and
its summary says at the top that it makes no comparison. A summary also warns
when samples measured a refresh interval more than 5 % away from the
calibration's. `npm run summarize -- <folder> --calibration=<noise file>`
judges a session with another calibration; the result is written to
`summary.calibration-<name>.md` and `.json`, which name the calibration and
list where it does not fit the session.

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
  GPU raster path"; see "Is the canvas still on the GPU?");
- a lost WebGL context, WebGPU device or 2D context ("Context lost: …"; see
  "Instrumentation" for the one exception);
- a final screenshot of the timed page that does not show the scene as loaded
  ("End of sample, initial view: …"; see "End state").

A row also fails when any state of its operation verification fails (see
"Operation verification").

A failed row stays in every table, marked failed, with its reasons, and it is
never used in a comparison. A row with a pixel-check fidelity note (see "Pixel
check") qualifies; the note is shown in its qualification table and next to
the participant in every comparison table.

Power and load are recorded for every sample, not judged: the power source and
low-power mode are read before each sample's page is opened, and the load
average before and after. The summary starts with a warning when any sample,
or the passport, was on battery power or in low-power mode, and its
qualification table shows the highest 1-minute load average seen per row. As a
heuristic, not a qualification rule, the summary also warns at the top when a
sample started or ended with a 1-minute load average above half the number of
cores, and names those rows. A row also fails when any of its expected samples
is missing.

### Pixel check

For each scene, every participant is loaded in a fresh context. The page
first shows the scene in two views, then goes through the operation states
(see "Operation verification"); the pixel check proper is the two views:

- **initial**: the scene's initial camera, the whole scene;
- **zoomed**: 4 × the initial zoom, centred on world point (720, 450), the
  middle of the initial view (`ZOOMED_VIEW` in `harness/constants.ts`). It shows
  world x 540–900 and y 337.5–562.5.

Each view is one change (the load, then a camera change), settled like a
timed change and screenshotted as described under "Operation verification".
Until 2026-12-18 each view had its own page and waited ten frames, the fence
and one more frame; the numbers below did not change with the new procedure
(the same run repeated every value of the table to the digit). Each
screenshot is compared with the `canvas2d` reference of the same view
(`runner/pixel-diff.ts`):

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
geometry, not for each frame, with a tolerance in the path's own units that
does not depend on zoom (see `adapters/pixi/info.json`). At 4 × the segments
are visible: ring outlines become polygons, and the peak of a cubic segment is
cut flat. That moves blocks by 11.4–11.5 on `mixed` and up to 19.1 on `paths`
(0.025 % of blocks over 16). The Canvas 2D reference and Konva draw curves at
the device resolution of each frame. Pixi has a setting for this
(`bezierSmoothness`, default 0.5); the adapter keeps the default, as it keeps
every default the documentation does not recommend changing for performance.

The first version of the Pixi adapter missed the inner contour's stroke on
stroked rings. On `paths`, that produced a largest block difference of 99.7,
and 0.21 % of blocks over 16, on both Pixi backends. The whole-image measures
in that run looked fine (ink ratio 0.9989, mean pixel difference 0.37 on
WebGPU and 0.85 on WebGL). The
adapter now strokes a separate path (see `adapters/pixi/info.json`).

**Limits** (`runner/qualify.ts`). Both views fail a row when the ink ratio
leaves 0.99–1.01. For the block difference:

- **initial view**: a single limit. A block difference above 16 fails the row.
- **zoomed view**: two levels. A block difference above 24, the missing-object
  limit, fails the row. A block difference above 16 but not above 24 is a
  **fidelity note**: the row qualifies, and the note, with its number and view
  ("zoomed view (4×): largest block difference 19.1, above 16, within the
  missing-object limit 24"), is shown in the qualification table and next to
  the participant in the comparison tables. The generated text gives only the
  numbers; the cause, where known, is in the adapter's `info.json`.

Why 16 for the initial view:

- Correct rows peak at a block difference of 4.3. The missing stroke above
  scored 99.7.
- One missing `rects` object covers about 22 × 12 device pixels in the initial
  view. Even when it straddles four blocks, one block holds at least 66 of those
  pixels. Every palette colour differs from the background by at least 134 in
  some channel, so that block mean moves by at least 34.
- Correct rows stay within 0.51 % of the reference ink in both views. The ink
  range catches blank or largely partial frames.

Why 24 for the zoomed view, from `npm run probe:missing-object`
(`results/apple-m4-pro-12c-24gb-macos-27/probes/missing-object-2026-12-18/`).
The probe draws the zoomed view as the Canvas 2D adapter does, then once more
for every object that lies wholly inside the view (every 5th on `stress`),
leaving out that one object, and records the largest block difference that
causes:

| Scene | Objects wholly in view | Measured | Smallest | 1st percentile | 5th percentile | Median |
| --- | --- | --- | --- | --- | --- | --- |
| rects | 650 | 650 | 134.0 | 134.0 | 134.0 | 160.0 |
| mixed | 643 | 643 | 127.8 | 134.0 | 134.0 | 171.5 |
| paths | 142 | 142 | 0.0 (31.1 excluding 3) | 0.0 | 63.0 | 156.0 |
| stress | 6,528 | 1,306 | 59.3 | 67.3 | 79.8 | 123.8 |

On `paths`, three objects (1122, 1169, 1173) change no pixel at all when left
out: each lies on top of the larger object 1119, which is drawn earlier in the
same colour. No pixel check can see such an object, and none needs to. The
next smallest is 31.1, object 1369: a stroke-only outline 0.67 world px wide
(about 5 device pixels at 4 ×), then 46.0. On the other side, the largest
block difference of a row that draws every object is 19.1 (Pixi on `paths`).
24 sits between the two, about 5 above 19.1 and 7 below 31.1. A limit of 32
would have let a missing outline like object 1369 pass.

`runner/qualify.test.ts` checks the two levels, that a `stress` object at 4 ×
fails wherever it falls on the block grid, and that the same object at 1 ×
stays below the initial-view limit.

The gap between 19.1 and 31.1 is narrow. A participant whose curves deviate
more, or a scene with thinner outlines, could close it; the probe has to be
rerun when the scenes change.

Detection limits: in the initial view of `stress`, an object is about 5 × 5
device pixels, so one missing object moves its block mean by at most about 14,
below the limit; there, only a loss of more than about 1 % of all objects is
caught, through the ink ratio. The zoomed view catches a single missing
object, but only inside its region, which holds about 7 % of the `stress`
objects. A missing object that is drawn over a same-coloured area is invisible
in both views. Both views are still images of the loaded scene; the operations
are checked separately, below.

### Operation verification

The pixel check alone did not show that a participant performs the operations
that are timed. An audit replaced Konva's `drag` and `edit` with empty methods:
the row qualified, and its drag frames were reported as faster than the
reference. Operation verification closes that hole. Code:
`runner/verification.ts` (the states), `runner/motion-check.ts` (the check
that does not need the reference), `runner/screenshots.ts` (the run),
`harness/verify.ts` (the page side).

**States.** On the same page as the two views, outside every timer, the
participant goes through these changes, with a screenshot after each:

- `drag1` and `drag100`: `select(count)` and a camera on nodes 0..count-1
  (`drag… base`), then `drag(count, dx)` with dx = +12, −6 and 0 world px:
  the largest offset of the timed path, one on the other side, and the return;
- `edit`: `select(0)` and a camera on node 0 (`edit base`), then
  `edit(0, x + 2)` and `edit(0, x + 1)`, the two positions the timed edits
  alternate between, and `edit(0, x)`, the restore.

The camera of a base state shows the moved nodes at every offset of that
operation, at the largest whole multiple of the initial zoom up to 4 × at which
they fit with a 4 world px margin: 4 × for one node, 3 × for the first 100
`stress` nodes, 1 × for the first rows of `rects`, `mixed` and `paths`. A
whole multiple makes every offset a whole number of device pixels. At 3 × the
smallest moved object (a `stress` rectangle) is 16.4 × 14.4 device pixels,
about one block. States at a magnified camera use the zoomed-view limits,
the others the initial-view limits.

**Settling.** Each change is settled by the rule the timed protocol uses
(`measureWork`: the change, the animation-frame callbacks it scheduled, the
fence), starting in a new frame as a timed change does. Then the page holds
back every adapter animation-frame callback until the screenshot is taken
(`freezeCallbacks` in `harness/instrument.ts`); the harness's own frames
still run. This matters: taking a screenshot makes the browser produce
frames, and an adapter callback that ran in those frames could draw a change
the harness had already fenced. The `late-frame` control below draws every
change one frame after the fence. With callbacks held back, it fails every
operation; in an experiment with them running during the screenshot, it
passed every motion check on `rects` and `stress`.

**Comparison with the reference.** Every state is compared with the reference
participant's screenshot of the same state, with the block difference and ink
ratio limits of the pixel check.

**Motion check.** Every state that moves nodes is also compared with the
participant's own previous state. This does not depend on the reference, so it
verifies the reference too. From the scene data, each node has a box: its
shape, the control points of its curves, half its stroke width, and a 2 device
px anti-aliasing margin, at its position in that state. Then:

- *Translation.* For each moved node, take every pixel inside its new box
  where no other node's box reaches, before and after, and where the
  previous image differs from itself shifted by the movement (the move must
  change that pixel: a uniform interior proves nothing). There, the new image
  must equal the previous image shifted by the movement. A node fails when more
  than 5 % of those pixels differ by more than 24 in some channel. At least a
  quarter of the moved nodes must have 16 or more such pixels, or the state
  cannot be verified and fails.
- *Nothing else.* Pixels outside every moved node's box, before and after,
  must not change by more than 24.
- *Return.* The state at offset 0 (and the edit restore) must equal its base
  state: no pixel may differ by more than 24.

A participant that does not move the nodes, moves only some of them, moves
them by another amount, or still shows the previous state fails, with a
reason that names the operation and the state, for example "drag100 +12: 99 of
100 moved nodes are not drawn where the operation puts them".

Why these tolerances. Measured on the test machine (`npm run pixels`, every
participant and scene, 9 motion states each):

| | Correct participants | Wrong controls |
| --- | --- | --- |
| Pixels changed outside the moved nodes (largest channel difference) | 0 in every state (largest 0) | up to 3.3 million (late-frame) |
| Worst node: share of its checked pixels wrong | 0.4 % (Pixi WebGPU, `mixed` drag100); 0 % for every Canvas 2D-based row | 46–100 % |
| Return to the base state | identical (largest difference 0) | up to 3.3 million pixels |
| Moved nodes checkable | 55 % (`paths` drag100) to 100 % | 0–100 % |
| Fewest checked pixels of a checked node | 40 (`stress` drag1) | — |

A correct participant draws a node moved by whole device pixels identically,
so the per-pixel threshold of 24 is not tuned to any participant: it only
tolerates small driver noise that did not occur. The 5 % per-node limit is 12
times the worst correct value and 9 times below the best-hidden wrong one.
The 25 % checkable share sits below the 55 % of `paths`, where large paths
cover many small ones; the check of a scene with more overlap would need it
revisited.

**Controls.** `npm run controls` runs the verification on `rects` and `stress`
for four adapters in `adapters/controls/`, which are never participants:

- `noop-operations`: `drag` and `edit` do nothing;
- `partial-drag`: a drag moves 1 of the selected nodes;
- `late-frame`: draws from an animation-frame loop started in `create`, so
  every change appears one frame after the harness fenced it (the hole that
  `adapters/contract.ts` documents for such adapters);
- `known-good`: the Canvas 2D reference under another name.

It exits non-zero unless `noop-operations` fails `drag1`, `drag100` and `edit`
on the motion check, `partial-drag` fails `drag100` only, `late-frame` fails
every operation (load and camera on the comparison with the reference, drag
and edit on the motion check), and `known-good` passes everything. It also
runs one very short sample of each control (not a timing) and requires the
end-of-sample check to fail `late-frame` only: `noop-operations` and
`partial-drag` end with the scene as loaded, so only verification catches them.

**Limits of the verification.** It checks horizontal moves of nodes 0..99 and
of node 0, at three offsets each, on the canvas that is composited, not every
timed frame. It holds back animation-frame callbacks only: an adapter that
drew from a timer or a message after the fence would not be held back. A node
drawn under others is checked only where nothing else reaches; on `paths`
45 % of the first 100 nodes have no such pixels.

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

- **Physical display.** Nothing here observes scanout or compositing. Work
  time ends when the participant's completion signal says the work is done;
  the load presented proxy is "the fence, then one animation frame", which is
  frame-quantised.
- **Main-thread time is not the cost of a frame.** It covers JavaScript on
  the main thread (mutation and adapter rAF callbacks). It does not cover GPU
  execution, Chrome's rasterisation of Canvas 2D drawing in the GPU process, or
  compositing. For Canvas 2D in particular, it is the time to record drawing
  commands, not to rasterise them. The work-time table and the frame
  intervals and missed rAF intervals of the free-running block are where that hidden
  cost shows.
- **Work times differ in kind.** The three completion signals include
  different overheads (see "Work time: what each signal includes"), so values
  across fence kinds are indicative. Work time also depends on the adapter
  doing its drawing inside the change or in callbacks the change scheduled
  (see "Where the definition is limited").
- **Headless frame timing.** In headless mode, Chrome produces frames at its
  own rate, not at the display's refresh rate: 60 Hz on mains power, and
  30 Hz on battery power on the test machine (refresh interval 33.33 ms in
  every sample of a battery smoke run). Missed rAF intervals are relative to
  the measured interval.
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
