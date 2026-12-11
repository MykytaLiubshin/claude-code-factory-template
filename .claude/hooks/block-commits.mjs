// PreToolUse hook. Claude never commits in this repo, on any branch, and never writes git
// internals (.git/hooks, .git/config).
// - Bash|PowerShell: exit 2 on a git command that creates or publishes commits, or on a
//   command that writes into .git/ or changes git config.
// - Edit|Write|MultiEdit|NotebookEdit: exit 2 when the target file is inside a .git directory.
import { gitCommitWriter, gitInternalsWriter, isGitInternalPath, readInput } from './lib.mjs';

const input = readInput();
const tool = input.tool_input ?? {};

if (typeof tool.command === 'string') {
  const sub = gitCommitWriter(tool.command);
  if (sub) {
    process.stderr.write(`Blocked: \`git ${sub}\`. Only the human commits or pushes in this repo; `
      + 'leave the changes uncommitted and report them.\n');
    process.exit(2);
  }
  const reason = gitInternalsWriter(tool.command);
  if (reason) {
    process.stderr.write(`Blocked (${reason}): agents may read git internals but never write `
      + '.git/hooks, .git/config or other files under .git/. Report what needs changing instead.\n');
    process.exit(2);
  }
}

const target = tool.file_path ?? tool.notebook_path;
if (isGitInternalPath(target)) {
  process.stderr.write(`Blocked: ${target} is inside a .git directory. Agents never write git internals.\n`);
  process.exit(2);
}
