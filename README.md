# canvas-bench

An open benchmark for 2D canvas rendering on the web. It draws the same seeded
scenes with several rendering libraries in Google Chrome and measures scene load,
camera motion, dragging and single edits. Raw samples are kept for every number.

The goal is measurements that explain something, not a ranking. Every result
set records the exact machine, browser, library versions and scene bytes. Each
participant must pass a pixel check against a plain Canvas 2D reference, so no
participant gets ahead by drawing less. The tables say which differences this
machine can and cannot resolve. [METHODOLOGY.md](METHODOLOGY.md) describes what
each number includes and what it cannot observe.

Disclosure: the maintainer develops Ktav, a canvas engine. Ktav will be added
later as a participant under the same rules as everyone else.

## Participants

| Name | Library | Backends | Notes |
| --- | --- | --- | --- |
| `canvas2d` | none (Canvas 2D API) | canvas2d | The reference row of every table. |
| `pixi` | [PixiJS](https://pixijs.com) 8.23.0 | webgpu, webgl | Fails the sample if Pixi falls back to the other backend. |
| `konva` | [Konva](https://konvajs.org) 10.13.0 | canvas2d | Shows what a scene library adds on top of Canvas 2D. |

Each adapter folder has an `info.json` that lists every setting that differs
from the library defaults, why, and the documentation it follows. It also lists
the usages the author was unsure of.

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

You need Node 24.18 (see `.node-version`) and Google Chrome installed in the
usual place. Playwright drives that Chrome; it does not download a browser.
The code is tested on macOS on Apple Silicon. It is written to run on Linux too,
but that has not been tried yet.

```sh
npm ci && npm run build     # install pinned versions, generate and verify scenes, production build
npm run noise               # measure this machine's noise floor (once per machine and session)
npm run bench               # all participants, all scenes, 7 runs
```

`npm run bench` writes to `results/<machine>/<date>/`. A full run is 112
samples of about 20 seconds each, so expect roughly 45 minutes. Close other applications first, and run on mains power: the
passport records the power source, but it cannot undo its effect.

Useful options (`npm run bench -- --name=value`):

| Option | Default | Meaning |
| --- | --- | --- |
| `--participants` | all | `canvas2d,pixi,konva`, or single backends such as `pixi:webgl` |
| `--scenes` | all | `rects,mixed,paths,stress` |
| `--runs` | 7 | runs per row |
| `--duration` | 5000 | ms of each camera path |
| `--drag-duration` | 1000 | ms of each drag path |
| `--edits` | 12 | single edits per sample |
| `--operations` | all | `panZoom,pan,zoom,drag1,drag100` |
| `--label` | today's date | name of the result folder |
| `--out` | `results/<machine>/<label>` | result folder |
| `--headed` | off | show the browser window instead of running headless |

The static server listens on port 5310; set `CANVAS_BENCH_PORT` to change it.

Other commands:

- `npm run pixels`: only the pixel check, for all participants and scenes, with the difference numbers.
- `npm run summarize -- <result folder>`: rebuild `summary.json` and `summary.md` from the raw files.
- `npm run probe:canvas2d-fence`: the experiment behind the Canvas 2D fence decision (see METHODOLOGY.md).
- `npm run typecheck` and `npm test`.

## Reading the results

A result folder holds:

- `meta.json`: the machine passport, options, scene digests, bundle sizes and the participants' `info.json` files.
- `samples/`: one JSON file per sample, with every per-frame value.
- `pixels/`: the screenshots used by the pixel check and their difference numbers.
- `summary.json` and `summary.md`: the tables, built only from the files above.

In `summary.md`, each value is the median across runs ± the median absolute
deviation. Frame values are first summarised as p50/p95/p99 inside each run;
the table shows the median of those across runs. "Fence" is the signal used to
decide that GPU work had finished. Columns that wait on a fence only compare
rows with the same fence kind. The comparison table states, for each
participant, whether its median is lower or higher than the Canvas 2D
reference. A difference smaller than the noise threshold is reported as "not
distinguishable". A row that failed qualification stays in the tables, marked
failed, with its reasons.

## Adding a participant

1. Create `adapters/<name>/adapter.ts`. It exports `create(options)` that
   returns an `Adapter` as described in [`adapters/contract.ts`](adapters/contract.ts).
2. Create `adapters/<name>/info.json` (`ParticipantInfo` in the same file).
   Give the exact version, and list every deviation from the library defaults
   with a reason and a documentation link.
3. Add one line to [`adapters/registry.ts`](adapters/registry.ts).
4. Add the library with an exact version: `npm install --save-exact <package>@<version>`.
5. Run `npm run build`, then `npm run pixels -- --participants=<name>`. The
   participant must pass the pixel check on every scene before its timings mean anything.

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
