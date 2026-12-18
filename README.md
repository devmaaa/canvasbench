# CanvasBench

**Experimental.** Measurements and qualification rules are evolving.
Cite the exact Git revision when sharing results. See the
[changelog](CHANGELOG.md) for changes that affect comparisons.

An open benchmark for 2D canvas rendering on the web. It draws the same seeded
scenes with several rendering libraries in Google Chrome and measures scene load,
camera motion, dragging and single edits. Raw samples are kept for every number.

Each result set records the machine, browser, library versions and scene
digests. A pixel check compares two static views with a plain Canvas 2D
reference, and operation verification checks that drags and edits really move
the nodes, at a few positions each, in screenshots outside the timers. It
cannot verify every timed frame. A difference is marked
in the comparison tables only when a paired confidence interval excludes zero
and the estimate exceeds the machine's noise floor; with few runs nothing is
marked. Read the [methodology](METHODOLOGY.md) before interpreting them.

Disclosure: the maintainer develops Ktav, a canvas engine. Ktav will be added
later as a participant under the same rules as everyone else.

## Contributing

We welcome reproducible bug reports, independent reviews of the measurement
protocol and corrections from library authors. See the
[contribution guide](CONTRIBUTING.md), [decision process](GOVERNANCE.md)
and [code of conduct](CODE_OF_CONDUCT.md). For private disclosures, follow
the [security policy](SECURITY.md).

## Participants

| Name | Library | Tier | Offers | Backends | Completion fence | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `canvas2d` | none (Canvas 2D API) | renderer | paths, text, shadows, images | canvas2d | `canvas2d-readback` | The reference row of every table. |
| `pixi` | [PixiJS](https://pixijs.com) 8.23.0 | renderer | paths, text, images, hit testing | webgpu, webgl | `webgpu-submitted-work-done`, `webgl2-fence-sync` | Fails the sample if Pixi falls back to the other backend. |
| `konva` | [Konva](https://konvajs.org) 10.14.0 | scene-library | paths, text, shadows, images, hit testing | canvas2d | `canvas2d-readback` | Shows what a scene library adds on top of Canvas 2D. |

Tiers: a **renderer** draws what it is told and leaves the scene to the
application; a **scene-library** keeps a retained graph of objects with
properties and events; an **editor** adds a document model with editing
operations such as undo. Konva is a scene library: it keeps shapes, events,
hit testing and a transform tool, but no document model or undo. "Offers"
lists what each participant provides as a product (of paths, text, shadows,
images, hit testing, undo), whether or not this benchmark measures it yet.

Each adapter folder has an `info.json` that lists the tier and capabilities,
every setting that differs from the library defaults, why, and the
documentation it follows. It also lists the usages the author was unsure of.

## Scenes

| Scene | Contents |
| --- | --- |
| `rects` | 10,000 rounded solid rectangles |
| `mixed` | 10,000 objects: solid rectangles, ellipses, cubic paths and horizontal-gradient rectangles, alternating |
| `paths` | 2,500 distinct closed paths of 4–40 commands; some are stroked, stroke-only or even-odd |
| `stress` | 100,000 rounded solid rectangles |

All scenes are generated from one seed. The generated JSON is not committed;
[`scenes/manifest.json`](scenes/manifest.json) holds the SHA-256 of each scene,
and the build refuses to run on different bytes.

## Running it

Use the Node.js version in `.node-version` and Google Chrome installed in the
usual place. Playwright drives that Chrome; it does not download a browser.
The code is tested on macOS on Apple Silicon. It is written to run on Linux too,
but that has not been tried yet.

```sh
npm ci && npm run build     # install pinned versions, generate and verify scenes, production build
npm run noise               # measure this machine's noise floor (once per machine and session)
npm run bench               # all participants, all scenes, 10 runs
```

`npm run bench` writes a new session to `results/<machine>/<date>/` (or
`<date>-2`, `-3`, … when that folder is taken). A full run is 160 samples
(4 rows × 4 scenes × 10 runs) of about 25 seconds each (much longer for Konva
on `stress`, whose fenced frames take over 100 ms each), so expect roughly an
hour and a half. The default rose from 7 to 10 runs, about 40 % more time,
because 6 paired runs are the fewest that support any 95 % interval and 10
give the comparison room to resolve real differences (see METHODOLOGY.md,
"Statistics across runs"). Close other applications first, and run on mains power: the
passport records the power source, but it cannot undo its effect.

Useful options (`npm run bench -- --name=value`):

| Option | Default | Meaning |
| --- | --- | --- |
| `--participants` | all | `canvas2d,pixi,konva`, or single backends such as `pixi:webgl` |
| `--scenes` | all | `rects,mixed,paths,stress` |
| `--runs` | 10 | runs per row; even numbers keep the order reversal balanced |
| `--duration` | 5000 | ms of each camera path |
| `--drag-duration` | 1000 | ms of each drag path |
| `--edits` | 12 | single edits per sample |
| `--fenced-frames` | 60 | fenced frames per motion operation, in a block of their own, for work time (0 turns them off) |
| `--operations` | all | `panZoom,pan,zoom,drag1,drag100` |
| `--label` | today's date | name of the result folder; a named folder that already holds files is refused |
| `--out` | `results/<machine>/<label>` | result folder |
| `--resume` | off | continue the interrupted session in `--label` or `--out`; refused unless the build and options are the same |
| `--aa` | off | A/A control: one `participant:backend` measured under two row labels (`+a`, `+b`), compared like two participants |
| `--headed` | off | show the browser window instead of running headless |

The static server listens on port 5310; set `CANVAS_BENCH_PORT` to change it.

Other commands:

- `npm run pixels`: only the pixel check (initial and 4× zoomed view) and operation verification (drag and edit states), for all participants and scenes, with the numbers. Writes to `.cache/pixels/` (git-ignored); `--out=<dir>` names another folder.
- `npm run controls`: a correctness run of the verification itself. Deliberately wrong adapters in `adapters/controls/` (drag and edit doing nothing, a partial drag, a change drawn one frame late) must fail for the expected reason, and the reference under another name must pass; it exits non-zero otherwise. Builds first when the build is missing or older than the sources.
- `npm run summarize -- <result folder>`: rebuild `summary.json` and `summary.md` from the raw files, judged with the calibration stored in the session. With `--calibration=<noise file>` it writes `summary.calibration-<name>.json` and `.md` instead, which name that calibration; the session's own summary is left as it is.
- `npm run probe:canvas2d-fence`: does a 1×1 readback wait for Canvas 2D rasterisation (see METHODOLOGY.md).
- `npm run probe:canvas2d-gpu-path`: does the idle readback tell a GPU-rasterised canvas from a CPU one; the evidence behind the per-sample check.
- `npm run probe:missing-object`: how much one missing object changes the zoomed pixel-check view; the evidence behind its missing-object limit.
- `npm run typecheck` and `npm test`.

## Reading the results

A result folder holds:

- `session.json`: the session manifest, written once before the first sample and never changed: the exact set of samples and pixel-check states the session produces, its options, the commit, hashes of the source files and of the built files, and the noise calibration it is judged with, copied whole. Every sample file carries the session's id, the manifest's hash and the build hash.
- `meta.json`: the machine passport, options, scene digests, bundle sizes and the participants' `info.json` files.
- `samples/`: one JSON file per sample, with every per-frame value.
- `pixels/`: the screenshots of the pixel check and of operation verification, and their numbers.
- `summary.json` and `summary.md`: the tables, built only from the files above.

In `summary.md`, each value is the median across runs ± the median absolute
deviation, followed by the range (minimum–maximum across runs): data with two
modes can hide inside a small MAD but not inside the range. Frame values are
first summarised as p50/p95/p99 inside each run; the table shows the median of
those across runs. A p95 is shown only when every run had at least 20 values,
a p99 only with at least 100; otherwise the cell gives the count and the
maximum.

- **Main thread** columns are JavaScript time on the page's main thread: the
  mutation plus the adapter's animation-frame callbacks. They exclude GPU work
  and, for Canvas 2D, rasterisation, which Chrome does later in its GPU process.
  Frame interval and missed rAF intervals show when that hidden work delays
  frames. A missed rAF interval is a gap between successive
  `requestAnimationFrame` timestamps longer than one refresh interval; it is a
  scheduling proxy, not a frame that failed to reach the display.
- **Work** columns are how long the participant was busy with one change (a
  frame of motion, the load or an edit) until its completion signal (its
  "fence") reported the work finished: a 1×1 readback for Canvas 2D,
  `onSubmittedWorkDone` for WebGPU, a fence sync for WebGL2. Idle waiting for
  the next animation frame is left out, so work that fits in one frame is not
  rounded up to a frame interval. There are two cases, named in the Case
  column. If the change scheduled `requestAnimationFrame` callbacks
  ("callbacks": Canvas 2D, Konva), work time is the change itself plus the time
  from the start of the first of those callbacks to the end of a fence run as
  soon as they return. If it scheduled none ("synchronous": Pixi, which renders
  inside the call), it is the time from the start of the change to the end of
  a fence run right after it. Work time includes GPU execution and Canvas 2D
  rasterisation as far as the fence waits for them, and the fence's own cost;
  it does not include compositing or display. The idle fence cost column shows
  what each signal costs on its own. The motion values come from a separate
  block of fenced frames.

The summary checks first that the folder holds exactly the session's samples
and pixel records, from this session and this build. If anything is missing,
extra, duplicated or from elsewhere, it lists each problem by file name at the
top, marks the summary incomplete and makes no comparison. It also makes none
when the session had no usable calibration.

The comparison tables pair each participant with the Canvas 2D reference run
by run and show Δ, the Hodges–Lehmann estimate of the difference
(participant − reference), with its distribution-free confidence interval,
whose exact level is stated (95.1 % at 10 runs). A difference is marked
**resolved** only when the interval excludes zero and the estimate exceeds the
machine's noise floor; everything else is "not resolved at this number of
runs". Only four primary metrics carry a mark (load work, pan+zoom work p50,
drag 100 work p50, pan+zoom missed rAF intervals), and the summary states how
many marks chance alone would produce. Work columns of rows with different
fence kinds show the estimate and interval marked indicative, never resolved.
All other metrics have their estimate and interval in a separate table and in
`summary.json`, never marked. With fewer than 6 runs no interval exists and
nothing is marked. A row that failed qualification stays in the tables, marked
failed, with its reasons. A row with a pixel-check fidelity note (a difference too
small to be a missing object, but larger than the usual limit) qualifies; the
note and its number are shown next to the participant. If any sample ran on
battery power or in low-power mode, the summary starts with a warning. It also
warns, as a heuristic rather than a rule, when a sample started or ended with a
1-minute load average above half the number of cores, and names the rows.

## Adding a participant

1. Create `adapters/<name>/adapter.ts`. It exports `create(options)` that
   returns an `Adapter` as described in [`adapters/contract.ts`](adapters/contract.ts).
2. Create `adapters/<name>/info.json` (`ParticipantInfo` in the same file).
   Give the exact version, the tier and capabilities, and list every deviation
   from the library defaults with a reason and a documentation link. Declare
   the fence kind that matches the backend. A Canvas 2D participant can use
   `canvas2d-readback` only if its visible canvases are created with an
   explicit `willReadFrequently: false`; see METHODOLOGY.md.
3. Add one line to [`adapters/registry.ts`](adapters/registry.ts).
4. Add the library with an exact version: `npm install --save-exact <package>@<version>`.
5. Run `npm run build`, then `npm run pixels -- --participants=<name>`. The
   participant must pass the pixel check and operation verification on every
   scene, in every state, before its timings mean anything. A fidelity note does
   not fail it, but it is published next to every timing of that participant.
6. Work time needs the adapter to do its drawing inside the change call, or in
   `requestAnimationFrame` callbacks it schedules during that call. An adapter
   that draws from a loop it started earlier would be fenced before it drew,
   and fails verification; see METHODOLOGY.md ("Work time", "Operation
   verification").

The rule for every adapter: use the library defaults, plus only what that
library's own documentation recommends for performance. If a usage is not
clearly idiomatic, say so in `info.json`.

## Layout

```
scenes/     seeded generator, scene types, manifest of expected digests
harness/    page side: instrumentation, fences, measurement protocol, statistics
adapters/   one folder per participant, plus the contract and the registry
runner/     Node side: build, static server, browser, passport, noise floor, pixel check, summary
results/    committed raw results, one folder per machine
```

## Licence

MIT. See [LICENSE](LICENSE).
