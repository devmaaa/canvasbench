# CanvasBench

A benchmark harness for 2D rendering on the web. Write a small adapter for a
renderer, and CanvasBench draws seeded scenes with it in Google Chrome, checks
that it drew them correctly, and measures scene load, camera motion, dragging
and edits.

It is not tied to any library. It measures whatever implements the adapter
contract: a published library, an editor, or a renderer you are writing. The
adapters in this repository (Canvas 2D, PixiJS, Konva) are the reference row
and worked examples.

> **Experimental.** Measurements and qualification rules still change. Cite
> the exact Git revision with every result, and check the
> [changelog](CHANGELOG.md) for changes that affect comparisons.

## What it does

- **One contract for every renderer.** A renderer takes part through an
  adapter of seven methods ([`adapters/contract.ts`](adapters/contract.ts)).
  The harness does all the timing, so every renderer is measured by the same
  code.
- **Correctness before speed.** A timing counts only if the renderer drew the
  scene. Every state is compared with a plain Canvas 2D reference, and drags
  and edits are checked for moving the right nodes by the right amount.
  Deliberately wrong adapters (`npm run controls`) confirm that the checks
  catch them.
- **Finished work, not only JavaScript time.** Each change is timed until the
  backend reports its work finished: a readback for Canvas 2D, a fence sync
  for WebGL2, `onSubmittedWorkDone` for WebGPU. GPU execution and
  rasterisation are included as far as that signal waits for them.
- **Differences with intervals.** The machine's noise floor is measured first.
  Rows are compared run by run with a confidence interval, and a difference is
  marked only when the interval excludes zero and the estimate exceeds that
  floor. With too few runs nothing is marked.
- **Reproducible.** Scenes come from one seed and are checked by SHA-256.
  Versions are pinned. A result set records the machine, browser, versions and
  every raw sample, and its summary can be rebuilt from those files.

There is no overall score and no winner. A result describes one adapter, one
workload, one machine and one revision. Read the
[methodology](METHODOLOGY.md) before interpreting a number.

## Quick start

Requirements: the Node.js version in `.node-version` and Google Chrome
installed in the usual place. Playwright drives that Chrome; it does not
download a browser. Tested on macOS on Apple Silicon. Linux is expected to work
but has not been tried.

```sh
git clone https://github.com/devmaaa/canvasbench.git
cd canvasbench
npm ci && npm run build     # pinned versions, scenes generated and verified, production build
npm run noise               # this machine's noise floor
npm run bench               # every included adapter, every scene, 10 runs
```

`npm run bench` writes a session to `results/<machine>/<date>/` and prints the
path of its `summary.md`. The full run is 160 samples and takes about an hour
and a half. Close other applications and use mains power: the machine passport
records the power source, but it cannot undo its effect.

## Benchmark your own renderer

A renderer under test is called a **participant**: the renderer plus its
adapter. To add one:

1. Create `adapters/<name>/adapter.ts`. It exports `create(options)` and
   returns an `Adapter`:

   ```ts
   import type { Adapter, AdapterOptions } from '../contract.ts';

   export async function create(options: AdapterOptions): Promise<Adapter> {
     // Append a canvas to options.container, sized options.width × options.height
     // CSS pixels at options.pixelRatio, cleared to options.background.
     return {
       fenceKind: 'webgl2-fence-sync', // or 'webgpu-submitted-work-done', 'canvas2d-readback', 'none'
       load(scene) {},       // build the scene and draw the first frame
       setCamera(camera) {}, // pan and zoom
       select(count) {},     // mark nodes 0..count-1 as selected
       drag(count, dx) {},   // move nodes 0..count-1 to their scene x plus dx
       edit(index, x) {},    // set one node's x
       memory: () => ({}),   // optional renderer-specific byte counts
       dispose() {},
     };
   }
   ```

2. Create `adapters/<name>/info.json` (`ParticipantInfo` in the contract
   file): the exact version, tier and capabilities, and every setting that
   differs from the renderer's defaults, with the reason and a documentation
   link.
3. Add one line to [`adapters/registry.ts`](adapters/registry.ts), and install
   the package with an exact version if it comes from npm:
   `npm install --save-exact <package>@<version>`.
4. Build and verify. Timings mean nothing until this passes on every scene:

   ```sh
   npm run build
   npm run pixels -- --participants=<name>
   ```

5. Measure it next to the reference:

   ```sh
   npm run bench -- --participants=canvas2d,<name>
   ```

A local clone or a fork is enough; nothing has to be sent upstream. A
command-line interface for adapters that live outside this repository is
planned.

Rules for every adapter:

- Use the renderer's defaults, plus only what its own documentation recommends
  for performance. List anything else in `info.json`, including usages you are
  unsure of.
- Draw inside the change call, or in `requestAnimationFrame` callbacks
  scheduled during that call. An adapter that draws from a loop it started
  earlier is fenced before it draws, and fails verification.
- Declare the fence kind that matches the backend. A Canvas 2D adapter can use
  `canvas2d-readback` only if its visible canvases are created with an explicit
  `willReadFrequently: false`. A renderer with no sound completion signal (DOM,
  SVG) declares `none`, and its work times are reported as unavailable.

The methodology explains each rule: see "Work time", "Fences" and "Operation
verification".

## Included adapters

| Name | Renderer | Tier | Backends | Completion signal |
| --- | --- | --- | --- | --- |
| `canvas2d` | Canvas 2D API, no library | renderer | canvas2d | `canvas2d-readback` |
| `pixi` | [PixiJS](https://pixijs.com) 8.23.0 | renderer | webgpu, webgl | `webgpu-submitted-work-done`, `webgl2-fence-sync` |
| `konva` | [Konva](https://konvajs.org) 10.14.0 | scene-library | canvas2d | `canvas2d-readback` |

`canvas2d` is the reference: every pixel comparison and every comparison table
is against it. Each adapter folder has an `info.json` with its settings and
their sources.

Tiers describe what kind of product a participant is, so unlike things are not
read as equals. A **renderer** draws what it is told and leaves the scene to
the application. A **scene-library** keeps a retained graph of objects with
properties and events. An **editor** adds a document model with operations such
as undo.

## Scenes

| Scene | Contents |
| --- | --- |
| `rects` | 10,000 rounded solid rectangles |
| `mixed` | 10,000 objects: solid rectangles, ellipses, cubic paths and horizontal-gradient rectangles, alternating |
| `paths` | 2,500 distinct closed paths of 4–40 commands; some are stroked, stroke-only or even-odd |
| `stress` | 100,000 rounded solid rectangles |

The generated JSON is not committed.
[`scenes/manifest.json`](scenes/manifest.json) holds the SHA-256 of each scene,
and the build refuses to run on different bytes. Text, images and shadows are
not measured yet.

## What is measured

| Operation | What happens |
| --- | --- |
| Load | The adapter builds the whole scene and draws the first frame |
| Pan, zoom, pan + zoom | The camera follows a fixed path |
| Drag 1, drag 100 | The first 1 or 100 nodes follow a fixed path |
| Edit | One node is moved, as a committed change |

For each operation the summary reports:

- **Main-thread time**: JavaScript on the page's main thread. It excludes GPU
  work and, for Canvas 2D, rasterisation.
- **Work time**: the change until the participant's completion signal reports
  the work finished, without idle waiting for the next frame.
- **Frame interval and missed rAF intervals** during free-running motion: a
  scheduling proxy, not frames that failed to reach the display.

It also reports the JS heap after a forced garbage collection (after load and
at the end), an estimate of WebGPU buffer and texture bytes, and the bundle
size of each adapter.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run build` | Generate and verify the scenes, build the production page |
| `npm run noise` | Measure the machine's noise floor; a session copies the newest usable one when it starts |
| `npm run bench` | Run a session: timing samples, pixel check, summary |
| `npm run pixels` | Only the pixel check and operation verification, with their numbers |
| `npm run controls` | Check the verification itself against deliberately wrong adapters |
| `npm run summarize -- <folder>` | Rebuild `summary.json` and `summary.md` from the raw files |
| `npm run typecheck`, `npm test` | Static checks and unit tests |

Options of `npm run bench` (`npm run bench -- --name=value`):

| Option | Default | Meaning |
| --- | --- | --- |
| `--participants` | all | Names, or single backends such as `pixi:webgl` |
| `--scenes` | all | `rects,mixed,paths,stress` |
| `--runs` | 10 | Runs per row. Fewer than 6 support no interval; even numbers keep the order reversal balanced |
| `--duration` | 5000 | ms of each camera path |
| `--drag-duration` | 1000 | ms of each drag path |
| `--edits` | 12 | Single edits per sample |
| `--fenced-frames` | 60 | Fenced frames per motion operation, for work time (0 turns them off) |
| `--operations` | all | `panZoom,pan,zoom,drag1,drag100` |
| `--label` | today's date | Name of the result folder; a folder that already holds files is refused |
| `--out` | `results/<machine>/<label>` | Result folder |
| `--resume` | off | Continue an interrupted session; refused unless the build and options are the same |
| `--aa` | off | A/A control: one `participant:backend` measured under two labels and compared like two participants |
| `--headed` | off | Show the browser window instead of running headless |

The static server listens on port 5310; set `CANVAS_BENCH_PORT` to change it.
The `probe:*` scripts in `package.json` reproduce the evidence behind
individual rules; the methodology describes each one.

## Results

A result folder is one session:

| File | Contents |
| --- | --- |
| `session.json` | The manifest, written before the first sample and never changed: expected samples, options, commit, source and build hashes, and the noise calibration |
| `meta.json` | Machine passport, scene digests, bundle sizes, each participant's `info.json` |
| `samples/` | One JSON file per sample, with every per-frame value |
| `pixels/` | Numbers of the pixel check and operation verification |
| `summary.json`, `summary.md` | The tables, built only from the files above |

In `summary.md`:

- A value is the median across runs ± the median absolute deviation, followed
  by the range across runs.
- Each participant is compared with the reference run by run. A cell shows the
  estimated difference and its confidence interval. **Resolved** means the
  interval excludes zero and the estimate exceeds the noise floor. Everything
  else is "not resolved at this number of runs", which is not evidence that
  the rows are equal.
- Work times of rows with different completion signals include different
  overheads. They are shown as indicative and never marked resolved.
- A row that failed qualification stays in the tables, marked failed, with its
  reasons.
- An incomplete or mixed session gets a diagnostic summary and no comparison.

## Limitations

- One browser: Google Chrome. One machine per result set; results from
  different machines are not comparable.
- Nothing observes the physical display. Work time ends when the completion
  signal reports the work finished.
- Drags and edits are programmatic writes. There is no pointer input, hit
  testing, selection drawing or undo.
- Verification covers a few states of each operation, not every timed frame.
- Text, images, shadows and filters are not measured yet.

The methodology lists these in full under "What these numbers do not cover".

## Repository layout

```
scenes/     seeded generator, scene types, manifest of expected digests
harness/    page side: instrumentation, fences, measurement protocol
adapters/   the contract, the registry, one folder per participant, control adapters
runner/     Node side: build, browser, sessions, verification, statistics, summary
results/    committed raw results, one folder per machine
```

## Contributing

Reproducible bug reports, reviews of the measurement protocol and adapters
maintained by a renderer's own authors are welcome. See the
[contribution guide](CONTRIBUTING.md), the [decision process](GOVERNANCE.md)
and the [code of conduct](CODE_OF_CONDUCT.md). For private disclosures, follow
the [security policy](SECURITY.md).

Disclosure: the maintainer develops Ktav, a canvas engine. Ktav will be added
later as a participant under the same rules as every other.

## Licence

MIT. See [LICENSE](LICENSE).
