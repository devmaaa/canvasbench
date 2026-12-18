import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('./check-contribution.mjs', import.meta.url));

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'canvasbench-policy-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    // Keep platform variables (including macOS developer tool paths), but
    // never let an inherited Git index, hook or identity redirect these tests.
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    XDG_CONFIG_HOME: cwd,
    HOME: cwd,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Claude Martin',
    GIT_AUTHOR_EMAIL: 'claude@example.org',
    GIT_COMMITTER_NAME: 'Project Maintainer',
    GIT_COMMITTER_EMAIL: 'maintainer@example.org',
  };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  function check(expected, args, overrides = {}) {
    const result = spawnSync(process.execPath, [checker, ...args], { cwd, env: { ...env, ...overrides }, encoding: 'utf8' });
    assert.equal(result.status, expected ? 1 : 0, result.stderr);
    if (expected) assert.match(result.stderr, expected);
  }
  function message(text, expected, overrides) {
    writeFileSync(join(cwd, 'message'), text);
    check(expected, ['--message', 'message'], overrides);
  }
  return { git, check, message };
}

test('main accepts human credits and requires a descriptive subject', (t) => {
  const { message } = repository(t);
  message('fix(harness): wait for redraw\n\nCo-authored-by: Sam Example <sam@example.org>');
  message('docs: explain Codex and Claude settings');
  message('build(deps): bump vite from 8.4.2 to 8.4.3');
  message('update', /specific summary/);
  message('fix: final fix (#5)', /specific summary/);
});

test('local check flags agent identities, trailers and generated footers', (t) => {
  const { message } = repository(t);
  const title = 'feat(scenes): add a sparse board';
  message(title, /agent identity/, { GIT_AUTHOR_NAME: 'Codex' });
  message(title, /agent identity/, { GIT_COMMITTER_EMAIL: 'noreply@openai.com' });
  message(title + '\n\nCo-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>', /agent co-author/);
  message(title + '\n\nco-authored-by: ChatGPT <ai@example.org>', /agent co-author/);
  message(title + '\n\n🤖 Generated with [Claude Code](https://claude.com)', /tool footer/);
  message(title + '\nhttps://claude.ai/code/session_123', /private session/);
});

test('PR titles are checked independently from intermediate subjects', (t) => {
  const { git, check } = repository(t);
  git('commit', '--allow-empty', '-qm', 'chore: initialize project');
  const base = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-qm', 'intermediate step');
  const input = { BASE_SHA: base, HEAD_SHA: git('rev-parse', 'HEAD'), PR_TITLE: 'fix(runner): report missing views' };
  check(null, ['--pr'], input);
  check(/PR title/, ['--pr'], { ...input, PR_TITLE: 'wip' });
  check(/specific summary/, ['--main'], { ...input, BASE_SHA: '0'.repeat(40) });
});

test('CI checks every incoming commit even if local checks were skipped', (t) => {
  const { git, check } = repository(t);
  git('commit', '--allow-empty', '-qm', 'chore: initialize project');
  const base = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-qm', 'test: add case', '-m', 'Co-Authored-By: Codex <noreply@openai.com>');
  git('commit', '--allow-empty', '-qm', 'test: verify case');
  check(/agent co-author/, ['--pr'], { BASE_SHA: base, HEAD_SHA: git('rev-parse', 'HEAD'), PR_TITLE: 'test: cover missing views' });
});
