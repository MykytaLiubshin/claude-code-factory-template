// PreToolUse(Bash) hook for the read-only agents (reviewer, planner, explore,
// test-runner): exit 2 on any command that is not on the read-only allowlist in lib.mjs.
import { isReadOnly, outOfScope, readInput } from './lib.mjs';

const input = readInput();
if (outOfScope(input)) process.exit(0);
const verdict = isReadOnly(input.tool_input?.command ?? '');
if (!verdict.ok) {
  process.stderr.write(`Blocked (${verdict.reason}): this agent is read-only. `
    + 'Use Read/Grep/Glob, or report what needs changing instead of changing it.\n');
  process.exit(2);
}
