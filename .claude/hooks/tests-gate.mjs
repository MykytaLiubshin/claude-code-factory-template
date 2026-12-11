// Stop / SubagentStop hook: run the test suite and exit 2 (keep working) while
// it fails. With --once, a session already continued by this hook may stop, so
// a red suite the user is working on cannot loop the main conversation.
// Runs where the session or subagent works (an implementer's worktree), not the main checkout.
import { spawnSync } from 'node:child_process';
import { outOfScope, readInput, tail } from './lib.mjs';

const input = readInput();
if (outOfScope(input)) process.exit(0);
const once = process.argv.includes('--once');
const command = process.env.FACTORY_TEST_COMMAND ?? 'python -m pytest -q tests';
const cwd = input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
// An agent started from the parent folder (which holds both repos, and is no repo itself)
// works in its worktree by absolute path and runs its checks there; its own folder has
// nothing to test, and a failing run here would keep it from ever stopping.
const inRepo = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, encoding: 'utf8' });
if (inRepo.stdout?.trim() !== 'true') process.exit(0);

const res = spawnSync(command, { cwd, shell: true, encoding: 'utf8' });
if (res.status === 0) process.exit(0);

const output = tail(`${res.stdout ?? ''}${res.stderr ?? ''}`);
if (once && input.stop_hook_active) {
  process.stdout.write(JSON.stringify({ systemMessage: `\`${command}\` is still failing.` }));
  process.exit(0);
}
process.stderr.write(`\`${command}\` is failing, so the work is not done. Fix it, then finish.\n\n${output}\n`);
process.exit(2);
