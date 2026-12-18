import { test } from 'node:test';
import { registry } from '../adapters/registry.ts';
import { checkParticipantVersion, readParticipantInfo } from '../runner/meta.ts';

// Catch drift in dependency PRs before anyone starts a browser benchmark.
for (const name of Object.keys(registry)) {
  test(`${name} metadata matches the installed participant`, () => {
    checkParticipantVersion(name, readParticipantInfo(name));
  });
}
