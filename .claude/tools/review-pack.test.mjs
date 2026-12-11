// node --test .claude/tools/review-pack.test.mjs (the same file is in both repos)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { buildPack, criteria, LIMITS, parseDiff, parts } from './review-pack.mjs'

function repo(base) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-'))
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' })
  g('init', '-q')
  g('config', 'user.email', 'test@example.com')
  g('config', 'user.name', 'test')
  put(dir, base)
  g('add', '-A')
  g('commit', '-qm', 'base')
  return dir
}
function put(dir, files) {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true })
    writeFileSync(join(dir, f), text)
  }
}
const lines = (n, word) => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join('\n') + '\n'

test('parseDiff: added lines, removed lines and where they sat, status', () => {
  const diff = [
    'diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts',
    '@@ -2 +2 @@', '-old two', '+new two',
    '@@ -5,2 +4,0 @@', '-gone five', '-gone six',
    'diff --git a/n.ts b/n.ts', 'new file mode 100644', '--- /dev/null', '+++ b/n.ts', '@@ -0,0 +1,2 @@', '+x', '+y',
    'diff --git a/d.ts b/d.ts', 'deleted file mode 100644', '--- a/d.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-z',
  ].join('\n')
  const files = parseDiff(diff)
  const a = files.get('a.ts')
  assert.equal(a.status, 'modified')
  assert.deepEqual([...a.added], [2])
  assert.deepEqual(a.removed, [{ after: 1, text: 'old two' }, { after: 4, text: 'gone five' }, { after: 4, text: 'gone six' }])
  assert.equal(files.get('n.ts').status, 'new')
  assert.deepEqual([...files.get('n.ts').added], [1, 2])
  assert.equal(files.get('d.ts').status, 'deleted')
})

test('criteria: the acceptance-criteria section only', () => {
  assert.equal(criteria('# K\n## Goal\nx\n## Acceptance criteria\n- AC1 a\n### Backend\n- AC2 b\n## Out of scope\n- no'), '- AC1 a')
  assert.equal(criteria('# K\n## Acceptance Criteria (numbered)\n- AC1 a\n'), '- AC1 a')
  assert.equal(criteria('# K\nno criteria here'), null)
})

test('the pack: spec criteria, Change Map, every changed file numbered and marked, lock files and factory/ left out', () => {
  const dir = repo({ 'src/a.ts': 'one\ntwo\nthree\nfour\nfive\n', 'src/gone.ts': 'bye\n', 'package-lock.json': '{}\n' })
  try {
    put(dir, {
      'src/a.ts': 'one\nTWO\nthree\nfive\n',
      'src/new.ts': 'export const n = 1\n',
      'package-lock.json': '{"x":1}\n',
      'factory/maps/K.md': 'map\n',
      'spec.md': '# K\n## Acceptance criteria\n- **AC1** Given a, when b, then c.\n## Out of scope\n- x\n',
      'map.md': '# Change Map\nRead src/a.ts first.\n',
    })
    unlinkSync(join(dir, 'src/gone.ts'))
    const pack = buildPack(dir, { spec: join(dir, 'spec.md'), map: join(dir, 'map.md') })
    assert.match(pack, /## Acceptance criteria \(from .*spec\.md\)\n\n- \*\*AC1\*\* Given a, when b, then c\./)
    assert.match(pack, /## Change Map .*\n\n# Change Map\nRead src\/a\.ts first\./)
    assert.match(pack, /- src\/a\.ts \(modified, 4 lines, \+1 -2\)/)
    assert.match(pack, /- src\/gone\.ts \(deleted\)/)
    assert.match(pack, /not in the pack \(lock files, factory\/\): .*package-lock\.json/)
    assert.ok(!pack.includes('## factory/maps/K.md'))
    assert.match(pack, /## src\/a\.ts \(modified\)\n\n {4}1  one\n {4}2\+ TWO\n {4}3  three\n {4}4  five/)
    assert.match(pack, /Removed lines:\n {2}after line 1:\n {4}- two\n {2}after line 3:\n {4}- four/)
    assert.match(pack, /## src\/new\.ts \(new\)\n\n {4}1\+ export const n = 1/)
    assert.match(pack, /## src\/gone\.ts \(deleted\)\n\n\(deleted: git show HEAD:<path> to read it\)/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a big modified file shows only its changed parts; an oversized pack drops the largest files', () => {
  const dir = repo({ 'src/big.ts': lines(600, 'line'), 'src/small.ts': 'a\n' })
  try {
    const big = lines(600, 'line').replace('line 300\n', 'CHANGED 300\n')
    put(dir, { 'src/big.ts': big, 'src/small.ts': 'b\n', 'src/huge.ts': lines(3000, 'new') })
    const pack = buildPack(dir)
    assert.match(pack, /## src\/big\.ts \(modified\) — changed parts only/)
    assert.match(pack, / {2}300\+ CHANGED 300/)
    assert.ok(!pack.includes('  100  line 100'), 'far from the change')
    assert.ok(pack.includes(`  ${300 - LIMITS.context}  line ${300 - LIMITS.context}`), 'context kept')
    const tight = buildPack(dir, { limits: { ...LIMITS, packChars: 5000 } })
    assert.match(tight, /## src\/huge\.ts \(new\)\n\n\(too large for the pack: read this file yourself, 3000 lines\)/)
    assert.match(tight, /## src\/small\.ts \(modified\)\n\n {4}1\+ b/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parts split at line ends, never pass the size, and name the file they continue', () => {
  const text = ['## a.ts (new)', ...Array.from({ length: 50 }, (_, i) => `row ${i} ${'x'.repeat(30)}`)].join('\n')
  const ps = parts(text, 200)
  assert.ok(ps.length > 5 && ps.every((p) => p.length <= 200))
  assert.ok(ps.slice(1).every((p) => p.startsWith('(continued: a.ts (new))\n')))
  assert.equal(ps.map((p) => p.replace(/^\(continued: [^\n]*\)\n/, '')).join('\n'), text)
  assert.ok(parts('y'.repeat(500), 100).every((p) => p.length <= 100))
})

test('the command line prints a part with its count, and refuses a part that is not there', () => {
  const dir = repo({ 'a.ts': 'a\n' })
  try {
    put(dir, { 'a.ts': 'b\n' })
    const tool = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'review-pack.mjs')
    const out = execFileSync(process.execPath, [tool, dir], { encoding: 'utf8' })
    assert.match(out, /^# Review pack — part 1 of 1\n/)
    assert.throws(() => execFileSync(process.execPath, [tool, dir, '--part', '2'], { stdio: 'pipe' }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
