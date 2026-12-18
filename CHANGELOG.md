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

### Project

- Added contribution checks, a documented review process and templates for
  reporting results and proposing methodology changes.
