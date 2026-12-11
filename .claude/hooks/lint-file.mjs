// PostToolUse(Edit|Write) hook for the implementer: lint the file it just changed, exit 2 on failure.
// JS: `node --check`. Python: flake8 with the repo's .flake8 config, failing only when the
// edit adds errors, so a file with older violations doesn't push the agent into unrelated fixes.
// Paths resolve against the file's own checkout, so an implementer's worktree is linted in place.
import { spawnSync } from 'node:child_process';
import { basename, dirname } from 'node:path';
import { outOfScope, readInput } from './lib.mjs';

const input = readInput();
const file = input.tool_input?.file_path ?? '';

if (!outOfScope(input) && /\.[cm]?js$/.test(file)) {
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status !== 0) {
    process.stderr.write(`Lint failed for ${file}:\n${res.stderr}\n`);
    process.exit(2);
  }
}

if (!outOfScope(input) && /\.py$/.test(file)) {
  const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dirname(file), encoding: 'utf8' }).stdout?.trim()
    || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const flake8Errors = (args, options = {}) => {
    const res = spawnSync('python', ['-m', 'flake8', ...args], {
      cwd: root, encoding: 'utf8', ...options,
    });
    return (res.stdout ?? '').split('\n').filter((line) => /:\d+:\d+: [A-Z]+\d+/.test(line));
  };
  const after = flake8Errors([file]);
  if (after.length) {
    // Ask git for the repo-relative path: string arithmetic breaks on Windows short (8.3) paths.
    const path = spawnSync('git', ['ls-files', '--full-name', '--', basename(file)], {
      cwd: dirname(file), encoding: 'utf8',
    }).stdout?.trim();
    const head = path ? spawnSync('git', ['show', `HEAD:${path}`], { cwd: root, encoding: 'utf8' }) : null;
    const before = head?.status === 0 ? flake8Errors(['--stdin-display-name', path, '-'], { input: head.stdout }) : [];
    if (after.length > before.length) {
      process.stderr.write(`flake8: ${file} now has ${after.length} error(s), ${before.length} before this edit:\n`
        + `${after.join('\n')}\n`);
      process.exit(2);
    }
  }
}
