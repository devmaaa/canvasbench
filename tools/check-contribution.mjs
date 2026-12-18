import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
}

const titlePattern = /^(feat|fix|test|perf|refactor|docs|ci|build|chore|revert)(\([a-z0-9][a-z0-9._/-]*\))?!?: (\S.*)$/;
const generic = /^(?:wip|fix(?:es)?|final fix|update[sd]?|some changes|changes|stuff|test|fixed everything)[.!]?$/i;
const assistantName = /^(?:claude(?: code| (?:opus|sonnet|haiku|fable)\b.*)?|chatgpt|openai codex|codex(?: cli| agent| gpt.*| o\d.*)?|github copilot|copilot|gemini(?: cli)?|t3 code)(?:\[bot\])?$/i;
const assistantEmail = /^(?:noreply@(?:anthropic|openai)\.com|(?:\d+\+)?(?:t3code|claude\[bot\]|copilot\[bot\]|chatgpt-codex-connector\[bot\])@users\.noreply\.github\.com)$/i;
const generated = /^\s*(?:🤖\s*)?(?:generated|written|created) (?:with|by|using) \[?(?:claude|chatgpt|openai codex|codex|copilot|gemini)\b/i;
const session = /https?:\/\/(?:claude\.ai\/code\/session_|chatgpt\.com\/codex\/tasks\/)/i;

function isAssistant(identity) {
  const [name, email] = identity.split(/[<>]/);
  return assistantName.test(name.trim()) || assistantEmail.test(email?.trim() ?? '');
}

function fail(where, problem) {
  console.error(where + ' — ' + problem);
  process.exitCode = 1;
}

function checkTitle(where, title) {
  const match = titlePattern.exec(title);
  if (!match || generic.test(match[3].replace(/ \(#\d+\)$/, '').trim())) {
    fail(where, 'Use a specific summary, e.g. fix(harness): wait for the requested frame');
  }
}

function checkCommit(where, author, committer, message, requireTitle) {
  if (requireTitle) checkTitle(where, message.split(/\r?\n/, 1)[0]);
  if (isAssistant(author) || isAssistant(committer)) fail(where, 'Review agent identity in author or committer');
  for (const line of message.split(/\r?\n/)) {
    const match = /^\s*co-authored-by\s*:\s*(.*)/i.exec(line);
    if (match && isAssistant(match[1])) fail(where, 'Review agent co-author trailer');
    if (generated.test(line)) fail(where, 'Remove generated tool footer');
    if (session.test(line)) fail(where, 'Remove private session link');
  }
}

const [mode, arg] = process.argv.slice(2);
if (mode === '--message' && arg) {
  const message = execFileSync('git', ['stripspace', '--strip-comments'], { input: readFileSync(arg), encoding: 'utf8' });
  const onMain = git('branch', '--show-current') === 'main';
  checkCommit('local commit', git('var', 'GIT_AUTHOR_IDENT'), git('var', 'GIT_COMMITTER_IDENT'), message, onMain);
} else if (mode === '--pr' || mode === '--main') {
  const { BASE_SHA: base, HEAD_SHA: head, PR_TITLE: title } = process.env;
  if (![base, head].every((s) => /^[a-f0-9]{40}$/.test(s))) throw new Error('Expected full base and head SHAs');
  if (mode === '--pr') checkTitle('PR title', title || '');
  // The first push of a new branch has an all-zero base.
  const range = /^0+$/.test(base) ? head : base + '..' + head;
  const commits = git('rev-list', range).split('\n').filter(Boolean);
  if (!commits.length) throw new Error('Empty commit range');
  for (const sha of commits) {
    const [author, committer, message] = git('show', '-s', '--format=%an <%ae>%x00%cn <%ce>%x00%B', sha).split('\0');
    checkCommit(sha.slice(0, 10), author, committer, message, mode === '--main');
  }
} else {
  throw new Error('Use --message <file>, --pr or --main');
}
