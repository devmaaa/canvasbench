# How CanvasBench makes decisions

CanvasBench measures browser rendering under published conditions. A result
describes a particular adapter, workload, environment and protocol revision.
There is no overall winner or combined score.

## Responsibility and interests

[@devmaaa](https://github.com/devmaaa) maintains the project and develops
Ktav. The original scene generator came from an internal Ktav performance
lab. The maintainer reviews changes, publishes results and records decisions.
Anyone can propose a scenario, challenge a result or review an adapter.

Contributors and reviewers should disclose relevant employment, sponsorship
or work on a participant. This applies to Ktav under the same rules as every
other participant. An interested reviewer can supply expertise. Identify
that interest when summarizing the review.

## Changing a measurement

1. Open a methodology proposal before changing a workload, threshold, timing
   boundary, comparison rule or adapter eligibility requirement. State the
   question and acceptance criteria. Link prior measurements where relevant.
2. Describe what would falsify the proposal. Include a negative control or
   a reproducible counterexample and consider the effect on each participant.
   Keep changes to rules separate from changes intended to improve one score.
3. Invite reviewers from affected libraries. If the maintainer's own engine
   benefits, seek independent review and record whether it was obtained.
   Label comparisons pending independent review as provisional.
4. Record the decision, alternatives, dissent and rationale in the public
   discussion. Update the methodology and changelog in the same pull request
   as the implementation. Identify incompatible comparisons explicitly.
5. Use the exact revision to identify an experimental protocol. Re-run all
   affected rows before publishing comparisons under changed rules. Keep
   earlier results tied to their original revision.

Routine fixes and documentation edits can go directly through a pull request.
The maintainer makes the final decision and explains disputed decisions in
the discussion. New evidence can reopen a decision.

## Reporting a problem with a result

Use the result report form. Include the revision, row, environment and
evidence. A reproduction from another machine can identify a problem even
when the timings differ. Keep failed rows and unfavorable results visible.
Mark disputed conclusions, link the investigation and publish corrections
alongside the original. Remove private or unsafe data when necessary and
document the redaction without repeating it.

For private reports, see the [security policy](SECURITY.md).
