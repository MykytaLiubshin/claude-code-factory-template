// node --test .claude/tools/snapshot.test.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { before, changedFiles, clean, patch, save, store } from './snapshot.mjs'

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'))
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' })
  g('init', '-q')
  g('config', 'user.email', 'test@example.com')
  g('config', 'user.name', 'test')
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src/keep.txt'), 'one\ntwo\n')
  g('add', '-A')
  g('commit', '-qm', 'base')
  return dir
}

test('the patch holds only the edits made after save', () => {
  const dir = repo()
  try {
    // The implementer's change: an edit and a new file.
    writeFileSync(join(dir, 'src/keep.txt'), 'one\ntwo\nthree\n')
    writeFileSync(join(dir, 'src/new.txt'), 'a\nb\nc\n')
    mkdirSync(join(dir, 'factory'))
    writeFileSync(join(dir, 'factory/map.md'), 'ignored')
    assert.deepEqual(changedFiles(dir), ['src/keep.txt', 'src/new.txt'])
    save(dir, 'T-1')
    assert.equal(readFileSync(before(dir, 'T-1', 'src/new.txt'), 'utf8'), 'a\nb\nc\n')

    // The refactorer's edits: change the new file, add one more.
    writeFileSync(join(dir, 'src/new.txt'), 'a\nc\n')
    writeFileSync(join(dir, 'src/extra.txt'), 'x\n')
    const p = patch(dir, 'T-1')
    assert.equal(p.files, 2)
    assert.equal(p.added, 1)
    assert.equal(p.removed, 1)
    assert.match(p.text, /^diff --git a\/src\/extra.txt b\/src\/extra.txt\n/m)
    assert.match(p.text, /^--- \/dev\/null$/m)
    assert.match(p.text, /^--- a\/src\/new.txt\n\+\+\+ b\/src\/new.txt$/m)
    assert.doesNotMatch(p.text, /keep\.txt/) // the implementer's edit is not in it
    assert.doesNotMatch(p.text, /factory-refactor/) // no temp paths leak

    // The patch applies to the saved state: proves it is a real, clean patch.
    writeFileSync(join(dir, 'src/new.txt'), 'a\nb\nc\n')
    rmSync(join(dir, 'src/extra.txt'))
    writeFileSync(join(dir, 'r.patch'), p.text)
    execFileSync('git', ['-C', dir, 'apply', '--check', 'r.patch'])
  } finally {
    clean(dir, 'T-1')
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an edit to a file the change had not touched diffs against its committed version', () => {
  const dir = repo()
  try {
    writeFileSync(join(dir, 'src/new.txt'), 'a\n') // the change: one new file
    save(dir, 'T-3')
    writeFileSync(join(dir, 'src/keep.txt'), 'one\nTWO\n') // the refactorer edits a shared file
    const p = patch(dir, 'T-3')
    assert.equal(p.files, 1)
    assert.match(p.text, /^--- a\/src\/keep.txt\n\+\+\+ b\/src\/keep.txt$/m) // a change, not a new file
    assert.doesNotMatch(p.text, /new file mode/)
    assert.equal(p.added, 1)
    assert.equal(p.removed, 1)
  } finally {
    clean(dir, 'T-3')
    rmSync(dir, { recursive: true, force: true })
  }
})

test('patch without save fails, and clean removes the copies', () => {
  const dir = repo()
  try {
    assert.throws(() => patch(dir, 'T-2'), /run save first/)
    save(dir, 'T-2')
    clean(dir, 'T-2')
    assert.throws(() => patch(dir, 'T-2'), /run save first/)
    assert.ok(store(dir, 'T-2').includes('factory-refactor'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
