// Builds one review pack for an uncommitted change, so a reviewer reads the whole change in
// a few calls instead of one file per turn (every turn re-reads all the turns before it).
// Read-only: it prints to stdout and writes nothing. The same file is in both repos.
//
//   node review-pack.mjs <worktree> [--spec <spec.md>] [--map <change-map.md>] [--part N]
//
// The pack holds the spec's acceptance criteria, the Change Map, the changed files with
// their sizes, then each changed file in full with line numbers: changed lines marked `+`,
// removed lines listed after the file. A file over 400 lines shows only its changed parts.
// When the whole pack would pass about 160,000 characters (~40k tokens), the largest files
// drop to their changed parts, then to a "read it yourself" line. It prints in parts of at
// most 25,000 characters (the shell tool shows about 30,000); every part says how many there are.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const LIMITS = {
  fullFileLines: 400, // a bigger file shows only its changed parts
  context: 12, // lines kept around each changed part
  packChars: 160_000, // the whole pack, all parts together
  partChars: 25_000, // one part, as printed
  lineChars: 300, // a longer line is cut
  mapChars: 20_000,
}

const SKIP = [/^factory\//, /(^|\/)(package-lock\.json|poetry\.lock|yarn\.lock|pnpm-lock\.yaml|uv\.lock)$/]

// stderr is kept out of the pack (git's line-ending warnings would land in the reviewer's context).
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'core.quotePath=false', ...a],
  { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] })

/** Per changed file: added line numbers (new side), removed lines, and its status. */
export function parseDiff(text) {
  const files = new Map()
  let cur = null
  let oldPath = null
  let newLine = 0
  let after = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) { cur = null; oldPath = null; continue }
    if (line.startsWith('--- ')) { oldPath = line === '--- /dev/null' ? null : line.slice(6); continue }
    if (line.startsWith('+++ ')) {
      const path = line === '+++ /dev/null' ? oldPath : line.slice(6)
      cur = { path, status: line === '+++ /dev/null' ? 'deleted' : oldPath ? 'modified' : 'new', added: new Set(), removed: [] }
      files.set(path, cur)
      continue
    }
    if (line.startsWith('Binary files ')) {
      const m = / and (?:b\/)?(.+) differ$/.exec(line)
      if (m) files.set(m[1], { path: m[1], status: 'binary', added: new Set(), removed: [] })
      continue
    }
    if (!cur) continue
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (h) {
      newLine = Number(h[1])
      const count = h[2] === undefined ? 1 : Number(h[2])
      after = count === 0 ? newLine : newLine - 1 // removed lines sit after this new-side line
      continue
    }
    if (line.startsWith('+')) cur.added.add(newLine++)
    else if (line.startsWith('-')) cur.removed.push({ after, text: line.slice(1) })
  }
  return files
}

const cut = (s) => (s.length > LIMITS.lineChars ? `${s.slice(0, LIMITS.lineChars)}…` : s)
const numbered = (n, mark, text) => `${String(n).padStart(5)}${mark} ${cut(text)}`

/** The `## Acceptance criteria` section of a spec, or null. */
export function criteria(spec) {
  const m = /^#{2,3}\s*acceptance criteria[^\n]*\n([\s\S]*?)(?=^#{1,3}\s|(?![\s\S]))/im.exec(spec)
  return m ? m[1].trim() : null
}

function isBinary(buf) {
  return buf.subarray(0, 8000).includes(0)
}

/** One file's text for the pack: 'full', 'parts' (changed parts only) or 'skip'. */
function render(file, lines, mode) {
  const out = []
  const removedAfter = new Map()
  for (const r of file.removed) {
    if (!removedAfter.has(r.after)) removedAfter.set(r.after, [])
    removedAfter.get(r.after).push(r.text)
  }
  if (mode === 'skip') return [`(too large for the pack: read this file yourself, ${lines.length} lines)`]
  let keep = null
  if (mode === 'parts') {
    keep = new Set()
    const spots = [...file.added, ...[...removedAfter.keys()].map((a) => Math.max(1, a))]
    for (const s of spots) {
      for (let i = Math.max(1, s - LIMITS.context); i <= Math.min(lines.length, s + LIMITS.context); i++) keep.add(i)
    }
  }
  let gap = false
  for (let i = 1; i <= lines.length; i++) {
    if (keep && !keep.has(i)) { gap = true; continue }
    if (gap) out.push('  ...')
    gap = false
    out.push(numbered(i, file.added.has(i) ? '+' : ' ', lines[i - 1]))
  }
  if (gap) out.push('  ...')
  if (file.removed.length) {
    out.push('', 'Removed lines:')
    for (const [a, texts] of [...removedAfter].sort((x, y) => x[0] - y[0])) {
      out.push(`  after line ${a}:`, ...texts.map((t) => `    - ${cut(t)}`))
    }
  }
  return out
}

/** The whole pack as one string. */
export function buildPack(dir, { spec = null, map = null, limits = LIMITS } = {}) {
  const diff = parseDiff(git(dir, 'diff', 'HEAD', '-U0', '--no-color', '--no-ext-diff', '--no-renames'))
  for (const f of git(dir, 'ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean)) {
    if (!diff.has(f)) diff.set(f, { path: f, status: 'new', added: null, removed: [] })
  }
  const files = []
  const skipped = []
  for (const f of [...diff.values()].sort((a, b) => a.path.localeCompare(b.path))) {
    if (SKIP.some((re) => re.test(f.path))) { skipped.push(f.path); continue }
    const abs = join(dir, f.path)
    if (f.status === 'deleted' || f.status === 'binary' || !existsSync(abs)) { files.push({ ...f, lines: null }); continue }
    const buf = readFileSync(abs)
    if (isBinary(buf)) { files.push({ ...f, status: 'binary', lines: null }); continue }
    const lines = buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
    const added = f.added ?? new Set(lines.map((_, i) => i + 1))
    files.push({ ...f, added, lines })
  }

  const head = [`Worktree: ${dir}`]
  if (spec) {
    const ac = existsSync(spec) ? criteria(readFileSync(spec, 'utf8')) : null
    head.push('', `## Acceptance criteria (from ${spec})`, '', ac ?? '(no "Acceptance criteria" section found: read the spec)')
  }
  if (map) {
    const text = existsSync(map) ? readFileSync(map, 'utf8') : `(no Change Map at ${map})`
    head.push('', `## Change Map (${map}; not part of the change)`, '',
      text.length > limits.mapChars ? `${text.slice(0, limits.mapChars)}\n(Change Map cut: read the rest yourself)` : text.trim())
  }
  head.push('', '## Changed files', '')
  for (const f of files) {
    const size = f.lines ? `${f.lines.length} lines, +${f.added.size}${f.removed.length ? ` -${f.removed.length}` : ''}` : ''
    head.push(`- ${f.path} (${f.status}${size ? `, ${size}` : ''})`)
  }
  if (skipped.length) head.push(`- not in the pack (lock files, factory/): ${skipped.join(', ')}`)

  // Start in full (big files as changed parts), then shrink the largest until the pack fits.
  const mode = new Map(files.filter((f) => f.lines).map((f) => [f.path,
    f.lines.length > limits.fullFileLines && f.status !== 'new' ? 'parts' : 'full']))
  const body = () => files.flatMap((f) => {
    const title = `## ${f.path} (${f.status})`
    if (!f.lines) {
      return ['', title, '', f.status === 'deleted' ? '(deleted: git show HEAD:<path> to read it)' : '(binary: not shown)']
    }
    const m = mode.get(f.path)
    return ['', `${title}${m === 'parts' ? ' — changed parts only' : ''}`, '', ...render(f, f.lines, m)]
  })
  let text = [...head, ...body()].join('\n')
  const bySize = files.filter((f) => f.lines).sort((a, b) => b.lines.length - a.lines.length)
  for (const step of ['parts', 'skip']) {
    for (const f of bySize) {
      if (text.length <= limits.packChars) break
      if (mode.get(f.path) === 'skip' || (step === 'parts' && mode.get(f.path) === 'parts')) continue
      // Changed parts of a new or short file are the whole file: nothing to gain.
      if (step === 'parts' && (f.status === 'new' || f.lines.length <= limits.context * 4)) continue
      mode.set(f.path, step)
      text = [...head, ...body()].join('\n')
    }
  }
  return text
}

/** Split at line ends into parts of at most `size` characters (a longer line is cut). A part
 *  that starts inside a file's section names that file on its first line. */
export function parts(text, size = LIMITS.partChars) {
  const out = []
  let cur = ''
  let heading = null
  for (const raw of text.split('\n')) {
    const line = raw.length >= size / 2 ? `${raw.slice(0, size / 2 - 2)}…` : raw
    if (cur && cur.length + line.length + 1 > size) {
      out.push(cur)
      cur = heading && !line.startsWith('## ') ? `(continued: ${heading})` : ''
    }
    if (line.startsWith('## ')) heading = line.slice(3)
    cur = cur ? `${cur}\n${line}` : line
  }
  if (cur) out.push(cur)
  return out.length ? out : ['']
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2)
  const opt = (name) => {
    const i = argv.indexOf(name)
    return i >= 0 ? argv[i + 1] : null
  }
  const dir = argv[0]
  const part = Number(opt('--part') ?? 1)
  if (!dir || dir.startsWith('-') || !Number.isInteger(part) || part < 1) {
    console.error('usage: node review-pack.mjs <worktree> [--spec <spec.md>] [--map <change-map.md>] [--part N]')
    process.exit(2)
  }
  // Leave room in each part for its header line.
  const all = parts(buildPack(dir, { spec: opt('--spec'), map: opt('--map') }), LIMITS.partChars - 200)
  if (part > all.length) {
    console.error(`the pack has ${all.length} part(s)`)
    process.exit(2)
  }
  const more = part === 1 && all.length > 1 ? ` (read parts 2-${all.length} in one message, side by side)` : ''
  console.log(`# Review pack — part ${part} of ${all.length}${more}\n\n${all[part - 1]}`)
}
