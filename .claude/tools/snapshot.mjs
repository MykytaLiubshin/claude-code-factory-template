// Keeps the refactorer's own edits apart from the implementer's. Before editing it saves
// a copy of every changed file; afterwards it writes the difference as one patch the
// reviewer can read on its own. It never touches git state: copies go to the OS temp
// folder and the patch is built with `git diff --no-index`.
//
//   node snapshot.mjs save   <worktree> <KEY>          copy every changed file
//   node snapshot.mjs before <worktree> <KEY> <file>   print the saved copy's path
//   node snapshot.mjs patch  <worktree> <KEY> <out>    write the refactor patch
//   node snapshot.mjs clean  <worktree> <KEY>          delete the saved copies
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', maxBuffer: 64 << 20 })

/** Every file the uncommitted change touches: tracked edits plus untracked files. */
export function changedFiles(dir) {
  const tracked = git(dir, 'diff', 'HEAD', '--name-only', '--no-renames').split('\n')
  const untracked = git(dir, 'ls-files', '--others', '--exclude-standard').split('\n')
  return [...new Set([...tracked, ...untracked].filter(Boolean))]
    .filter((f) => !f.startsWith('factory/'))
    .sort()
}

export function store(dir, key) {
  const id = resolve(dir).replace(/[^A-Za-z0-9]+/g, '_').slice(-60)
  return join(tmpdir(), 'factory-refactor', `${key}-${id}`)
}

export function save(dir, key) {
  const root = store(dir, key)
  rmSync(root, { recursive: true, force: true })
  mkdirSync(root, { recursive: true })
  const files = changedFiles(dir)
  for (const f of files) {
    if (!existsSync(join(dir, f))) continue // deleted by the change: nothing to keep
    mkdirSync(dirname(join(root, 'before', f)), { recursive: true })
    cpSync(join(dir, f), join(root, 'before', f))
  }
  writeFileSync(join(root, 'files.json'), JSON.stringify(files))
  return { root, files: files.length }
}

export function before(dir, key, file) {
  const p = join(store(dir, key), 'before', file)
  return existsSync(p) ? p : null
}

/** Unified diff of saved copies vs the files now, with a/ b/ paths relative to the worktree. */
export function patch(dir, key) {
  const root = store(dir, key)
  if (!existsSync(join(root, 'files.json'))) throw new Error(`no snapshot for ${key}: run save first`)
  const saved = JSON.parse(readFileSync(join(root, 'files.json'), 'utf8'))
  const files = [...new Set([...saved, ...changedFiles(dir)])].sort()
  const empty = join(root, 'empty')
  writeFileSync(empty, '')
  let out = ''
  let changed = 0
  const savedSet = new Set(saved)
  for (const f of files) {
    let was = existsSync(join(root, 'before', f)) ? join(root, 'before', f) : empty
    if (!savedSet.has(f)) {
      // Untouched by the change when it was saved (an edit outside the change, allowed from
      // refactor level 7): its committed version is the "before".
      const head = spawnSync('git', ['-C', dir, 'show', `HEAD:${f}`], { maxBuffer: 64 << 20 })
      if (head.status === 0) {
        was = join(root, 'head', f)
        mkdirSync(dirname(was), { recursive: true })
        writeFileSync(was, head.stdout)
      }
    }
    const now = existsSync(join(dir, f)) ? join(dir, f) : empty
    const r = spawnSync('git', ['diff', '--no-index', '--no-color', '-U3', '--', was, now], { encoding: 'utf8' })
    if (r.status === 0 || !r.stdout) continue
    changed++
    // Rewrite the temp paths so the patch reads like a normal git diff of the worktree.
    const body = r.stdout.split('\n').slice(1).join('\n')
      .replace(/^--- .*$/m, was === empty ? '--- /dev/null' : `--- a/${f}`)
      .replace(/^\+\+\+ .*$/m, now === empty ? '+++ /dev/null' : `+++ b/${f}`)
      .replace(/^index [^\n]*\n/m, '')
    const mode = was === empty ? 'new file mode 100644\n' : now === empty ? 'deleted file mode 100644\n' : ''
    out += `diff --git a/${f} b/${f}\n${mode}${body}`
  }
  const lines = out.split('\n')
  return {
    text: out,
    files: changed,
    added: lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length,
    removed: lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length,
  }
}

export function clean(dir, key) {
  rmSync(store(dir, key), { recursive: true, force: true })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cmd, dir, key, extra] = process.argv.slice(2)
  if (!cmd || !dir || !key) {
    console.error('usage: node snapshot.mjs save|before|patch|clean <worktree> <KEY> [file|out]')
    process.exit(2)
  }
  if (cmd === 'save') {
    const r = save(dir, key)
    console.log(`saved ${r.files} changed files to ${r.root}`)
  } else if (cmd === 'before') {
    const p = before(dir, key, extra)
    if (!p) {
      console.error(`no saved copy of ${extra}`)
      process.exit(1)
    }
    console.log(p)
  } else if (cmd === 'patch') {
    const r = patch(dir, key)
    if (extra) {
      mkdirSync(dirname(resolve(dir, extra)), { recursive: true })
      writeFileSync(resolve(dir, extra), r.text)
    }
    console.log(`refactor patch: ${r.files} files, +${r.added}/-${r.removed}${extra ? ` -> ${extra}` : ''}`)
    if (!extra) process.stdout.write(r.text)
  } else if (cmd === 'clean') {
    clean(dir, key)
    console.log('cleaned')
  } else {
    console.error(`unknown command ${cmd}`)
    process.exit(2)
  }
}
