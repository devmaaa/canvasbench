# Security policy

During the experimental phase, security fixes target the latest revision
of main. Include the affected commit and runtime versions in any report.

## Reporting a vulnerability

Use **Security → Report a vulnerability** on the GitHub repository when
available. If private reporting is unavailable, ask
[@devmaaa](https://github.com/devmaaa) for a private contact channel in a
public issue. Omit the vulnerability details until that channel is available.

In the private report include a minimal reproduction, expected behavior,
observed impact and any suggested fix. Redact credentials, personal information,
local paths and private documents from traces or sample data. The maintainer
will coordinate verification, remediation and disclosure with the reporter.

## Running community contributions

Adapters and build scripts execute code. Review changes before running them
on a machine with credentials or private data. Use isolated test environments
for contributions from unknown sources. Inspect result files before sharing
them. They can include machine details, console output and paths.

Report ordinary measurement errors with the result report form.
