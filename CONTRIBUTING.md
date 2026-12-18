# Contributing to CanvasBench

CanvasBench is an experimental benchmark. We welcome corrections, reproducible failures and adapters maintained by library authors. If you work on a participant or have another relevant interest, tell us in the PR. The maintainer develops Ktav. The same requirements apply to every participant.

## Submitting a change

Use a branch or fork. Keep each pull request focused on one change. Give the PR an English title that can stand on its own in the changelog. We squash each PR into one commit on main. Use this format for direct commits on main too. Intermediate subjects on feature branches can be informal.

- `fix(harness): wait for the frame containing the edit`
- `test(runner): reject incomplete sample sets`
- `feat(scenes): add a sparse viewport workload`
- `docs(methodology): explain readback overhead`

Use `type(scope): description` or `type: description`. Types are feat, fix, test, perf, refactor, docs, ci, build, chore and revert. Give the observable change in the description. Explain the reason, evidence and limitations in the PR.

## Authorship

You are responsible for understanding, reviewing and testing your contribution. AI assistance is allowed. Use your own Git identity and retain real human co-authors with their consent. Keep assistant identities, generated promotional footers and private session URLs out of commit metadata. Never impersonate a contributor or remove genuine credits. Document material use of generated test data or measurement logic in the PR so reviewers can verify it.

The automated check catches common assistant names and trailers. It can miss variants or flag a real name. If that happens, ask for a policy correction. Keep your identity accurate. Routine dependency automation is welcome under its actual identity.

Optional local check, after reviewing the hook and checking for an existing hooks path:

```sh
git config --get core.hooksPath
git config --local core.hooksPath .githooks
```

If you already use hooks, integrate the check into your existing setup. The hook checks attribution on ordinary local commits and subjects on main. CI checks the PR title and incoming commit metadata, then checks the resulting main history on push. The post-merge check can flag a mistake after publication. Review the final squash text before merging.

## Verification

Use the Node version from .node-version. Run `npm ci`, `npm run typecheck`, `npm test` and `npm run build`. For rendering changes, include relevant pixel checks and explain any differences. For a bug fix, include a regression test or a minimal reproduction. Report skipped checks.

### Measurement changes

1. State the question and expected observable behavior. Identify affected scenes, metrics and adapters.
2. Describe possible bias and supply a control that would detect it. Include a deliberately incorrect adapter when changing qualification.
3. Document the method, thresholds and compatibility with previous results. Change rules for all affected participants together. Separate method changes from performance claims.
4. For a published comparison, provide the exact revision, environment, calibration, settings and full raw results including failures. Use controlled hardware. Shared CI runners check correctness only.
5. Disclose deviations from library defaults. Link upstream guidance. Review results for private paths, credentials and identifying data before publishing.

## Maintainer checklist

Check the scope and evidence. For methodology decisions, record the rationale in a public issue or PR and seek independent review, especially when your own participant benefits. Inspect the final squash message and preserve human credit. Keep failing or unsupported cases visible. Mark superseded results and explain corrections.
