# CanvasBench changelog

## Unreleased

CanvasBench is experimental. Cite the exact Git revision for each result.

### Measurement

- Added seeded rectangle, mixed, path and stress scenes, with Canvas 2D,
  PixiJS and Konva adapters.
- Added per-backend completion signals and separate free-running and
  synchronized motion samples. Work time excludes the first idle wait for
  callbacks scheduled by a change. Earlier completed-frame timings include
  that wait and cannot be compared directly with work time.
- Added 4× visual checks and fidelity notes. Earlier qualification decisions
  can differ for the same image. Keep the thresholds with the results.

- Operations are verified, not only the loaded scene. Each participant is
  taken through drag and edit states outside every timer; each state is
  compared with the reference and, independently of the reference, checked
  for the moved nodes being drawn where the operation puts them and nothing
  else changing. `npm run controls` runs deliberately wrong adapters that
  this check must fail. Rows qualified before this change were not checked
  this way.
- Every timed sample ends with a screenshot of the timed page, and a lost
  WebGL context, WebGPU device or 2D context fails the sample. Each block
  now starts from the scene as loaded.
- JS heap is read after a forced garbage collection, after load and at the
  end. Earlier heap values were read without one and are not comparable.
- A result folder is one session with a manifest (`session.json`): the
  expected samples, source and build hashes and the noise calibration it is
  judged with. Incomplete or mixed sessions get a diagnostic summary with no
  comparison.
- The lower/higher verdicts are removed. Rows are compared run by run with
  a Hodges–Lehmann estimate and an exact signed-rank interval; a difference
  is marked resolved only on a primary metric, when the interval excludes
  zero and the estimate exceeds the machine's noise floor. Fewer than 6 runs
  support no interval. The default is 10 runs per row. Earlier summaries
  cannot be compared with these.
- Added an A/A mode (`--aa`) that measures one participant under two labels.
- p95 needs 20 values in a run and p99 needs 100; "missed frames" is now
  "missed rAF intervals".

### Project

- Rewrote the README around the purpose of the tool: measuring any 2D
  renderer through an adapter. The included adapters are the reference row
  and worked examples. No measurement rule changed.
- Added contribution checks, a documented review process and templates for
  reporting results and proposing methodology changes.
