// Tests for the factory hooks. Run: node --test .claude/hooks/lib.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitCommitWriter, gitInternalsWriter, isGitInternalPath, isReadOnly, savedOutputRead } from './lib.mjs';

const HOOK = fileURLToPath(new URL('./block-commits.mjs', import.meta.url));
const runHook = (payload) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload) }).status;

const BLOCKED = [
  'echo "#!/bin/sh" > .git/hooks/pre-commit',
  'echo x >> .git\\hooks\\post-checkout',
  'printf x | tee .git/hooks/pre-push',
  'printf x | tee -a .git/config',
  'cp evil.sh .git/hooks/pre-commit',
  'mv evil.sh C:\\repo\\.git\\hooks\\pre-commit',
  'ln -s ../../evil.sh .git/hooks/pre-commit',
  'chmod +x .git/hooks/pre-commit',
  'rm .git/config',
  'touch ".git/hooks/post-merge"',
  'sed -i "s/a/b/" .git/config',
  'cd sub && cp x ../.git/hooks/x',
  'cp x /c/repo/.git/worktrees/feature-x/hooks/x',
  'Set-Content -Path .git\\hooks\\pre-commit -Value x',
  'sc .git/config x',
  'Copy-Item evil.ps1 .git/hooks/pre-commit',
  'New-Item -ItemType File .git\\hooks\\x',
  'Remove-Item .git/config',
  'python -c "open(\'.git/hooks/pre-commit\',\'w\').write(\'x\')"',
  'node -e "require(\'fs\').writeFileSync(\'.git/config\',\'x\')"',
  'git config core.hooksPath /tmp/hooks',
  'git -C web config alias.st "!sh evil.sh"',
  'git config --unset user.email',
  'git config --add remote.origin.fetch x',
  'git config --global credential.helper store',
  'git -c core.hooksPath=/tmp/h status',
];

const ALLOWED = [
  'git status',
  'git diff HEAD -- src',
  'git log --oneline -5',
  'git worktree list',
  'git config --get user.name',
  'git config --list',
  'git config user.name',
  'git -C web config --get-regexp alias',
  'cat .git/HEAD',
  'ls .git/hooks',
  'git rev-parse --git-dir',
  'cp .gitignore /tmp/x',
  'echo x > .github/workflows/ci.yml',
  'echo x > notes.git.txt',
  'npx vitest run 2>&1',
];

test('commands that write git internals are caught', () => {
  for (const command of BLOCKED) assert.ok(gitInternalsWriter(command), `should block: ${command}`);
});

test('reads and ordinary work are not caught', () => {
  for (const command of ALLOWED) assert.equal(gitInternalsWriter(command), null, `should allow: ${command}`);
});

test('paths inside .git are recognised in both slash styles', () => {
  for (const p of ['.git/config', '.git\\hooks\\x', 'C:/repo/.git/hooks/pre-commit', 'C:\\repo\\.GIT\\config', '/r/.git']) {
    assert.ok(isGitInternalPath(p), p);
  }
  for (const p of ['.gitignore', '.github/workflows/ci.yml', 'src/git/x.ts', 'notes.git.md', undefined]) {
    assert.equal(isGitInternalPath(p), false, String(p));
  }
});

test('commit writers are still caught', () => {
  assert.equal(gitCommitWriter('git add . && git commit -m x'), 'commit');
  assert.equal(gitCommitWriter('git -C api push origin main'), 'push');
  assert.equal(gitCommitWriter('git status'), null);
});

test('read-only agents still may not write anything', () => {
  assert.equal(isReadOnly('git config core.hooksPath x').ok, false);
  assert.equal(isReadOnly('cat .git/HEAD').ok, true);
});

test('the hook script exits 2 when blocked and 0 when allowed', () => {
  assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'cp x .git/hooks/pre-commit' } }), 2);
  assert.equal(runHook({ tool_name: 'PowerShell', tool_input: { command: 'Set-Content .git\\config x' } }), 2);
  assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }), 2);
  assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'git status' } }), 0);
  assert.equal(runHook({ tool_name: 'Write', tool_input: { file_path: 'C:\\repo\\.git\\hooks\\pre-commit' } }), 2);
  assert.equal(runHook({ tool_name: 'Edit', tool_input: { file_path: '/repo/.git/config' } }), 2);
  assert.equal(runHook({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '.git/x.ipynb' } }), 2);
  assert.equal(runHook({ tool_name: 'Write', tool_input: { file_path: '/repo/.gitignore' } }), 0);
  assert.equal(runHook({ tool_name: 'Edit', tool_input: { file_path: '/repo/src/App.tsx' } }), 0);
});

test('read-only agents: a lone & and a variable before a command are refused', () => {
  assert.equal(isReadOnly('ls & rm -rf app').ok, false);
  assert.equal(isReadOnly('PYTHONSTARTUP=evil.py python -m pytest -q').ok, false);
  assert.equal(isReadOnly('NODE_OPTIONS=--import=data:text/javascript,x node --test x').ok, false);
  assert.equal(isReadOnly('python -m pytest -q tests 2>&1').ok, true);
  assert.equal(isReadOnly('git log --oneline -3 2>&1 | head').ok, true);
});

test('read-only agents: no code through node options, process substitution or git config', () => {
  for (const c of [
    'node --test --import=data:text/javascript,x',
    'node --check --eval x',
    'cat <(rm -rf app)',
    'python -m pytest -q <(rm -rf app)',
    'git -c diff.external=rm diff',
    'git -c core.fsmonitor=evil status',
    'git --exec-path=/tmp/evil log',
    'git grep -Ovim secret',
  ]) assert.equal(isReadOnly(c).ok, false, c);
  for (const c of ['node --test .claude/tools/metrics.test.mjs', 'git -C /wt diff --stat', 'git grep -n Screens']) {
    assert.equal(isReadOnly(c).ok, true, c);
  }
});

test('safe redirects must stand alone: a redirect into a file named nul-… or 2-… is a write', () => {
  for (const c of ['echo x >nul-x.cjs && node --test nul-x.cjs', 'echo x >&2-x.cjs', 'echo x >/dev/null.py']) {
    assert.equal(isReadOnly(c).ok, false, c);
  }
  for (const c of ['python -m pytest -q 2>&1', 'git status >/dev/null', 'git status > nul', 'git log 2>&1 | head']) {
    assert.equal(isReadOnly(c).ok, true, c);
  }
});

// The read-only factory tools, and the saved-output guard.
const TOOLS_NATIVE = fileURLToPath(new URL('../tools/', import.meta.url));
const TOOLS = TOOLS_NATIVE.replace(/\\/g, '/');
const TOOLS_GITBASH = TOOLS.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

test('read-only agents may run the review pack and the refactor scan, by this repo\'s absolute path only', () => {
  for (const cmd of [
    `node "${TOOLS}review-pack.mjs" "/wt" --spec "/r/factory/specs/K.md" --part 2`,
    `python ${TOOLS_NATIVE}refactor_scan.py /r --index app/services`,
    `python3 "${TOOLS_GITBASH}refactor_scan.py" /wt --level 5`,
  ]) assert.equal(isReadOnly(cmd).ok, true, cmd);
  for (const cmd of [
    'node .claude/tools/review-pack.mjs /wt', // relative: could be a worktree's copy
    'python C:/other/api/.claude/tools/refactor_scan.py /r --index',
    `node ${TOOLS}refactor_scan.py /r`, // the right file, the wrong program
    `python ${TOOLS}review-pack.mjs /wt`,
    `node ${TOOLS}snapshot.mjs save /wt K`, // writes copies: not a read-only tool
    `node "${TOOLS}review-pack.mjs" /wt > pack.txt`,
  ]) assert.equal(isReadOnly(cmd).ok, false, cmd);
});

test('a big saved tool output is read in parts, not whole', () => {
  const big = () => 60_000;
  const path = 'C:/Users/x/.claude/projects/p/s/tool-results/b9ee6lmqt.txt';
  assert.match(savedOutputRead({ file_path: path }, big), /saved tool output of 60k characters/);
  assert.match(savedOutputRead({ file_path: path.replace(/\//g, '\\') }, big), /saved tool output/);
  assert.equal(savedOutputRead({ file_path: path, offset: 400, limit: 400 }, big), null);
  assert.equal(savedOutputRead({ file_path: path }, () => 5_000), null);
  assert.equal(savedOutputRead({ file_path: '/repo/app/main.py' }, big), null);
  const hook = fileURLToPath(new URL('./read-guard.mjs', import.meta.url));
  const status = (payload) => spawnSync(process.execPath, [hook], { input: JSON.stringify(payload) }).status;
  assert.equal(status({ tool_name: 'Read', tool_input: { file_path: HOOK } }), 0);
});

test('the tests gate lets an agent stop when its folder is no repo (an agent started from the parent folder)', () => {
  const gate = fileURLToPath(new URL('./tests-gate.mjs', import.meta.url));
  const outside = fileURLToPath(new URL('../../../', import.meta.url)); // the folder above the repo
  const res = spawnSync(process.execPath, [gate], { input: JSON.stringify({ cwd: outside }), encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
});
