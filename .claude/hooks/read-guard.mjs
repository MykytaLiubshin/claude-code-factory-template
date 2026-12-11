// PreToolUse(Read) hook: refuses reading a big saved tool output whole (savedOutputRead in
// lib.mjs). Exit 2 with the reason; every other Read passes.
import { statSync } from 'node:fs';
import { outOfScope, readInput, savedOutputRead } from './lib.mjs';

const input = readInput();
if (outOfScope(input)) process.exit(0);
const sizeOf = (p) => {
  try {
    return statSync(p).size;
  } catch {
    return null;
  }
};
const reason = savedOutputRead(input.tool_input, sizeOf);
if (reason) {
  process.stderr.write(`Blocked: ${reason}.\n`);
  process.exit(2);
}
