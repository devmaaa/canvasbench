# Repository setup

These settings require repository administration on GitHub. Tracking the
[main ruleset](rulesets/main.json) in Git does not activate it.

1. Before the first push, inspect the full history, author and committer
   addresses, licenses, scene provenance and result files. Publish only
   the reviewed main branch. Keep local checkpoints and backups private.
2. Set main as the default branch. Enable only squash merges and set
   the default commit message to the PR title. Review human co-authors in
   the final message. Verify that the owner in [CODEOWNERS](CODEOWNERS)
   has write access.
3. Enable Actions on GitHub-hosted runners with read-only default token
   permissions. Keep fork contributions away from credentials and hardware
   used for official measurements. Review changes to workflows manually.
4. Confirm both jobs run on a test PR. Verify the incoming commit check
   and the title check with a temporary invalid PR title, then correct it.
   In Settings → Rules → Rulesets, import the JSON above as a branch
   ruleset. Verify that the check names match, both are required and
   sourced from GitHub Actions, and the target is main.
5. The initial policy requires a PR, a current branch, resolved conversations
   and passing checks. Approvals start at zero so a sole maintainer can
   merge. Once a second maintainer is available, require one independent
   approval and dismiss stale approvals on new commits.
6. Enable private vulnerability reporting, dependency alerts, secret scanning
   and push protection where available. Confirm that the private report form
   works. Review security fixes separately from routine updates.
7. Check major upgrades individually. When upgrading Node.js, align
   `.node-version` and `@types/node`. For each participant update, sync the
   adapter's `info.json` and README, then run `npm run pixels` and review
   the differences before merging. Keep historical results unchanged.
