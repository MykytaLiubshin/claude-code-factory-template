// Shared helpers for the factory hooks.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function readInput() {
  try {
    const raw = readFileSync(0, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

// A hook given `--agents a,b` applies only to tool calls made by those subagents
// (hook input carries agent_type inside a subagent).
export function outOfScope(input, argv = process.argv) {
  const i = argv.indexOf('--agents');
  return i !== -1 && !(argv[i + 1] ?? '').split(',').includes(input.agent_type);
}

export function tail(text, lines = 60) {
  return text.trimEnd().split('\n').slice(-lines).join('\n');
}

// `2>&1`, `>/dev/null`, `> nul` — only when nothing follows but a space, a separator or the
// end: `>nul-x.cjs` and `>&2-x.cjs` are writes to a file.
const SAFE_REDIRECTS = /(\d?>&\d|\d?>\s*\/dev\/null|\d?>\s*nul)(?=\s|$|[;&|)])/gi;

const READ_ONLY_PROGRAMS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'tree', 'pwd', 'echo', 'sort', 'uniq', 'cut',
  'diff', 'file', 'stat', 'which', 'type', 'basename', 'dirname', 'realpath', 'du', 'cd', 'true', 'test',
]);

const GIT_READ_ONLY = new Set([
  'status', 'diff', 'log', 'show', 'ls-files', 'ls-tree', 'grep', 'blame', 'rev-parse', 'merge-base',
  'describe', 'shortlog', 'cat-file', 'rev-list',
]);

const GIT_BRANCH_LIST_FLAGS = new Set(['-a', '-r', '-v', '-vv', '--all', '--remotes', '--list', '--show-current']);

// `2>&1` and the other safe redirects go first, so that a lone `&` (which starts a second,
// background command) splits the command too.
function splitSegments(command) {
  return command.replace(SAFE_REDIRECTS, ' ').split(/&&|\|\||[;|&\n]/).map((s) => s.trim()).filter(Boolean);
}

function words(segment) {
  return segment.replace(/^(\w+=\S*\s+)+/, '').split(/\s+/);
}

function gitSubcommand(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) i += args[i] === '-C' || args[i] === '-c' ? 2 : 1;
  return { sub: args[i], rest: args.slice(i + 1), globals: args.slice(0, i) };
}

// `python -m <tool>` runs that only check: tests, lint, types, and formatters in check mode.
function pythonReadOnly(args) {
  if (args[0] === '--version' || args[0] === '-V') return true;
  if (args[0] !== '-m') return false;
  const [module, ...rest] = args.slice(1);
  if (module === 'pytest' || module === 'mypy') return true;
  if (module === 'flake8') return !rest.some((a) => a.startsWith('--output-file'));
  if (module === 'black') return rest.includes('--check') || rest.includes('--diff');
  if (module === 'isort') return rest.some((a) => ['--check-only', '--check', '-c', '--diff'].includes(a));
  return false;
}

// `node --test [files]` and `node --check <file>`, with only the test runner's own options:
// `--import`, `--require`, `--eval` and the like would run any code.
const NODE_TEST_OPTIONS = /^--test-(name-pattern|skip-pattern|only|concurrency|timeout|reporter)(=|$)/;
function nodeReadOnly(args) {
  if (args[0] !== '--test' && args[0] !== '--check') return false;
  return args.slice(1).every((a) => !a.startsWith('-') || (args[0] === '--test' && NODE_TEST_OPTIONS.test(a)));
}

function segmentReadOnly([program, ...args]) {
  if (READ_ONLY_PROGRAMS.has(program)) return true;
  if (program === 'python' || program === 'python3' || program === 'py') return pythonReadOnly(args);
  if (program === 'find') return !args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint|fprintf|fls)$/.test(a));
  if (program === 'node') return nodeReadOnly(args);
  if (program === 'git') {
    if (args.some((a) => a.startsWith('--output'))) return false;
    const { sub, rest, globals } = gitSubcommand(args);
    // `-c diff.external=…`, `--config-env` and `--exec-path` make a read command run a program;
    // so do grep's `-O` / `--open-files-in-pager`.
    if (globals.some((a) => a === '-c' || a.startsWith('--config-env') || a.startsWith('--exec-path'))) return false;
    if (sub === 'grep' && rest.some((a) => a.startsWith('-O') || a.startsWith('--open-files-in-pager'))) return false;
    if (GIT_READ_ONLY.has(sub)) return true;
    if (sub === 'branch') return rest.every((a) => GIT_BRANCH_LIST_FLAGS.has(a));
    if (sub === 'remote') return rest.length === 0 || (rest.length === 1 && rest[0] === '-v');
    if (sub === 'config') return ['--get', '--list', '-l'].includes(rest[0]);
    return false;
  }
  return false;
}

// The factory tools that only read and print: the review pack and the refactor scan
// (its --index too). Only this repo's copies count, named by absolute path: a relative path
// could point at a worktree's copy, which the change under review may have edited.
const samePath = (p) => {
  const s = p.replace(/\\/g, '/').replace(/^\/([a-z])\//i, '$1:/'); // git-bash /c/… → c:/…
  return process.platform === 'win32' ? s.toLowerCase() : s;
};
const toolPath = (f) => samePath(join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', f));
const NODE_TOOLS = new Set(['review-pack.mjs'].map(toolPath));
const PYTHON_TOOLS = new Set(['refactor_scan.py'].map(toolPath));
// `node <script>` / `python <script>` with the path bare or quoted (a quoted path may hold
// spaces). The path must end there: the shell would join `"<tools>/x"/../y` into another script.
const SCRIPT = /^(node|python3?|py)\s+(?:"([^"]+)"|'([^']+)'|(\S+))(?=\s|$)/;

function readToolSegment(segment) {
  const m = segment.match(SCRIPT);
  if (!m) return false;
  const path = samePath(m[2] ?? m[3] ?? m[4]);
  return m[1] === 'node' ? NODE_TOOLS.has(path) : PYTHON_TOOLS.has(path);
}

// Allowlist check for the read-only agents: every segment of the command must
// be a known non-mutating program, with no output redirection or substitution.
export function isReadOnly(command) {
  if (/\$\(|`|<\(/.test(command)) return { ok: false, reason: 'command or process substitution' };
  if (command.replace(SAFE_REDIRECTS, '').includes('>')) return { ok: false, reason: 'output redirection' };
  for (const segment of splitSegments(command)) {
    // A variable set before a command can change what it runs (NODE_OPTIONS=--import=…).
    if (/^\w+=/.test(segment)) return { ok: false, reason: `\`${segment}\` sets a variable before the command` };
    if (!readToolSegment(segment) && !segmentReadOnly(words(segment))) {
      return { ok: false, reason: `\`${segment}\` is not on the read-only list` };
    }
  }
  return { ok: true };
}

// --- Saved tool output ----------------------------------------------------------------
// Output too big to show is saved under …/tool-results/. Read whole, it stays in context and
// every later turn re-reads it: on an early build an implementer read two 50k-character files whole
// and carried them for 40 turns. Over 20,000 characters, read a part or grep it.
export const SAVED_OUTPUT_LIMIT = 20_000;
export const SAVED_OUTPUT_LINES = 400;

/** Why this Read must not run, or null. `sizeOf(path)` gives the file size or null. */
export function savedOutputRead(toolInput, sizeOf) {
  const path = String(toolInput?.file_path ?? '');
  if (!/[\\/]tool-results[\\/]/i.test(path)) return null;
  const limit = Number(toolInput?.limit);
  if (Number.isFinite(limit) && limit > 0 && limit <= SAVED_OUTPUT_LINES) return null;
  const size = sizeOf(path);
  if (size === null || size <= SAVED_OUTPUT_LIMIT) return null;
  return `${path} is a saved tool output of ${Math.round(size / 1000)}k characters. Read a part of it `
    + `(offset, and a limit of ${SAVED_OUTPUT_LINES} lines or fewer) or search it with Grep`;
}

// Git subcommands that create or publish commits. Claude runs none of them in this repo:
// only the human commits.
const GIT_COMMIT_WRITERS = new Set(['commit', 'merge', 'cherry-pick', 'revert', 'rebase', 'am', 'push']);

// Returns the first commit-writing git subcommand in the command, else null.
export function gitCommitWriter(command) {
  for (const segment of splitSegments(command)) {
    const [program, ...args] = words(segment);
    if (program !== 'git') continue;
    const { sub } = gitSubcommand(args);
    if (GIT_COMMIT_WRITERS.has(sub)) return sub;
  }
  return null;
}

// --- Git internals ------------------------------------------------------------------
// Code in .git/hooks runs later, outside any agent sandbox, and .git/config can set
// core.hooksPath, aliases or credential helpers. Agents may read these, never write them.

// A path that points into a .git directory (either slash style, any depth). `.gitignore`
// and `.github/` don't match: `.git` must be a whole path part.
const GIT_PATH = /(^|[\s"'=(/\\])\.git([/\\]|["'\s)]|$)/i;

export function isGitInternalPath(path) {
  return typeof path === 'string' && /(^|[/\\])\.git([/\\]|$)/i.test(path.trim());
}

// Programs and PowerShell cmdlets (with their aliases) that create, change or delete files.
const FILE_WRITERS = new Set([
  'cp', 'mv', 'ln', 'install', 'touch', 'rm', 'rmdir', 'chmod', 'truncate', 'dd', 'tee', 'unlink',
  'copy', 'move', 'del', 'erase', 'ren', 'rename',
  'set-content', 'add-content', 'out-file', 'new-item', 'copy-item', 'move-item', 'remove-item',
  'rename-item', 'clear-content', 'set-itemproperty', 'sc', 'ac', 'ni', 'cpi', 'mi', 'ri', 'rni', 'clc',
]);
const INTERPRETERS = new Set(['python', 'python3', 'py', 'node', 'perl', 'ruby', 'pwsh', 'powershell']);
const GIT_CONFIG_READS = new Set([
  '--get', '--get-all', '--get-regexp', '--get-urlmatch', '--get-color', '--get-colorbool', '--list', '-l',
]);
const GIT_CONFIG_WRITES = new Set([
  '--add', '--replace-all', '--unset', '--unset-all', '--rename-section', '--remove-section', '-e', '--edit',
]);
const GIT_CONFIG_VALUE_OPTIONS = new Set(['--file', '-f', '--blob', '--type', '--default', '--comment']);

function gitConfigWrites(rest) {
  if (rest.some((a) => GIT_CONFIG_READS.has(a))) return false;
  if (rest.some((a) => GIT_CONFIG_WRITES.has(a))) return true;
  const positional = [];
  for (let i = 0; i < rest.length; i += 1) {
    if (GIT_CONFIG_VALUE_OPTIONS.has(rest[i])) i += 1;
    else if (!rest[i].startsWith('-')) positional.push(rest[i]);
  }
  return positional.length >= 2; // `git config key value` sets; `git config key` reads
}

// Returns a short reason when the command writes into git internals, else null.
export function gitInternalsWriter(command) {
  for (const segment of splitSegments(command)) {
    const plain = segment.replace(SAFE_REDIRECTS, '');
    if (/(>>?|\|\s*tee\b(\s+-a)?)\s*/.test(plain)) {
      const target = plain.split(/>>?/).slice(1).join(' ');
      if (target && GIT_PATH.test(` ${target}`)) return 'redirect into .git/';
    }
    const [program = '', ...args] = words(segment);
    const name = program.toLowerCase().replace(/\.exe$/, '');
    const touchesGit = args.some((a) => GIT_PATH.test(` ${a}`));
    if (touchesGit && FILE_WRITERS.has(name)) return `${program} on a .git/ path`;
    if (touchesGit && name === 'sed' && args.some((a) => /^-[a-z]*i/.test(a) || a.startsWith('--in-place'))) {
      return 'sed -i on a .git/ path';
    }
    if (touchesGit && INTERPRETERS.has(name)) return `${program} code that names a .git/ path`;
    if (name === 'git') {
      const { sub, rest, globals } = gitSubcommand(args);
      if (globals.some((g, i) => globals[i - 1] === '-c' && /^core\.hookspath=/i.test(g))) return 'git -c core.hooksPath';
      if (sub === 'config' && gitConfigWrites(rest)) return 'git config write';
    }
  }
  return null;
}
