// node --test .claude/tools/factory-build.test.mjs
// Runs .claude/workflows/factory-build.js with fake agents and checks which agent gets
// which findings. No real agent runs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..').replace(/\\/g, '/')
const short = 'api'
const reviewer = 'reviewer'
const securityReviewer = 'security-reviewer'
const PLAN = 'factory/plans/K.md'

const f = (severity, kind, gate, location) => ({ severity, location, scenario: '[G5] x', kind, gate })
const low = (kind, gate, location) => f('low', kind, gate, location)
// A bug, a plain simplify and a simplify that touches a gate; the gate makes it block.
const MIXED = { ready: false, findings: [low('bug', false, 'a:1'), low('simplify', false, 'b:2'), low('simplify', true, 'c:3')] }
const CLEAN_SECURITY = { checked: [], findings: [] }

/** Run the workflow. `answers` gives the fake reviewers' results by label. */
async function run(args, answers = {}) {
  const src = readFileSync(`${repo}/.claude/workflows/factory-build.js`, 'utf8').replace(/^export const meta/m, 'const meta')
  const calls = []
  const agent = async (prompt, o) => {
    calls.push({ label: o.label, type: o.agentType ?? 'default', prompt, model: o.model, effort: o.effort })
    const head = o.label.split(':')[0]
    if (head in answers) return answers[head]
    if (head === 'check-plan') {
      return { approved: true, approvedBy: 'x', root: repo, spec: 'factory/specs/K.md', units: [{ name: 'u', steps: [1], files: ['a'] }] }
    }
    if (head === 'implement') return { branch: 'b', worktree: '/wt', changed: true, tests: 'T0', lint: 'L0' }
    if (head === 'refactor' || head === 'simplify') {
      return { mapPath: '/wt/m.md', patchPath: '', items: 1, oldVsNew: '', sizeBefore: '', sizeAfter: '', checksMatch: true, edits: 1 }
    }
    if (head === 'review') return MIXED
    if (head === 'security' || head === 're-security') return CLEAN_SECURITY
    if (head === 'fix') return { branch: 'b', worktree: '/wt', changed: true, tests: 'T1', lint: 'L1' }
    if (head === 're-review') return { ready: true, findings: [] }
    throw new Error(o.label)
  }
  const pipeline = async (items, ...stages) => Promise.all(items.map(async (it) => {
    let v = it
    for (const st of stages) v = await st(v, it)
    return v
  }))
  const parallel = (thunks) => Promise.all(thunks.map((t) => t()))
  const fn = new Function('args', 'agent', 'phase', 'log', 'pipeline', 'parallel', `return (async () => {${src}\n})()`)
  const out = await fn(args, agent, () => {}, () => {}, pipeline, parallel)
  const by = (label) => calls.find((c) => c.label === label)
  return { out, calls, labels: calls.map((c) => c.label), by }
}

test('mixed findings: bug and gated simplify to the fixer, plain simplify to the refactorer', async () => {
  const { out, labels, by } = await run({ plan: PLAN, autoFix: true })
  assert.deepEqual(labels, ['check-plan', 'implement:u', 'refactor:u', 'review:u', 'security:u', 'fix:u', 'simplify:u', 're-review:u'])
  const fixP = by('fix:u').prompt
  assert.ok(fixP.includes('a:1') && fixP.includes('c:3') && !fixP.includes('b:2'))
  const simP = by('simplify:u').prompt
  assert.ok(simP.includes('Mode: findings') && simP.includes('b:2') && !simP.includes('a:1') && simP.includes('T1'))
  const refP = by('refactor:u').prompt
  assert.ok(refP.includes('Mode: scan') && refP.includes(`tools: ${repo}/.claude/tools`) && refP.includes('T0'))
  assert.equal(out.units[0].fixed, true)
  assert.equal(out.units[0].simplify.edits, 1)
  assert.ok(by('review:u').prompt.includes('kind "simplify"'))
})

test('only a medium simplify finding: no fixer, and the baseline is the implementer\'s', async () => {
  const { labels, by } = await run({ plan: PLAN, autoFix: true },
    { review: { ready: false, findings: [f('medium', 'simplify', false, 'b:2')] } })
  assert.deepEqual(labels, ['check-plan', 'implement:u', 'refactor:u', 'review:u', 'security:u', 'simplify:u', 're-review:u'])
  assert.ok(by('simplify:u').prompt.includes('T0'))
})

test('--no-refactor: everything goes to the fixer', async () => {
  const { labels, by } = await run({ plan: PLAN, autoFix: true, refactor: false })
  assert.deepEqual(labels, ['check-plan', 'implement:u', 'review:u', 'security:u', 'fix:u', 're-review:u'])
  assert.ok(['a:1', 'b:2', 'c:3'].every((l) => by('fix:u').prompt.includes(l)))
})

test('refactor levels: default 5, cap at 8 on Opus high, 7 on Opus medium, 3 low effort', async () => {
  let { out, by, labels } = await run({ plan: PLAN, autoFix: true })
  let r = by('refactor:u')
  assert.ok(r.prompt.includes('Level: 5.') && r.model === undefined && r.effort === undefined)
  assert.deepEqual([out.refactorLevel, out.refactorLevelCapped], [5, false])

  ;({ out, by } = await run({ plan: PLAN, autoFix: true, refactorLevel: 10 }))
  for (const label of ['refactor:u', 'simplify:u']) {
    r = by(label)
    assert.ok(r.prompt.includes('Level: 8.') && r.model === 'opus' && r.effort === 'high', label)
  }
  assert.deepEqual([out.refactorLevel, out.refactorLevelCapped], [8, true])

  ;({ by } = await run({ plan: PLAN, autoFix: true, refactorLevel: 7 }))
  r = by('refactor:u')
  assert.ok(r.model === 'opus' && r.effort === 'medium')
  const imp = by('implement:u')
  assert.ok(imp.prompt.includes(`tools: ${repo}/.claude/tools`) && imp.prompt.includes('plan: ') && imp.type === 'implementer')

  // Below 5, simplify findings go to the fixer.
  ;({ labels, by } = await run({ plan: PLAN, autoFix: true, refactorLevel: 3 }))
  assert.deepEqual(labels, ['check-plan', 'implement:u', 'refactor:u', 'review:u', 'security:u', 'fix:u', 're-review:u'])
  assert.equal(by('refactor:u').effort, 'low')
  assert.ok(by('fix:u').prompt.includes('b:2'))

  ;({ out } = await run({ plan: PLAN, refactorLevel: 'lots' }))
  assert.equal(out.refactorLevel, 5)
  ;({ out } = await run({ plan: PLAN, refactorLevel: 0 }))
  assert.equal(out.refactorLevel, 1)
})

test('agentPrefix names the parent-folder agents', async () => {
  const pre = `${short}-`
  const { out, calls } = await run({ plan: PLAN, autoFix: true, agentPrefix: pre })
  const types = Object.fromEntries(calls.map((c) => [c.label, c.type]))
  assert.equal(types['implement:u'], `${pre}implementer`)
  assert.equal(types['refactor:u'], `${pre}refactorer`)
  assert.equal(types['simplify:u'], `${pre}refactorer`)
  assert.equal(types['fix:u'], `${pre}fixer`)
  assert.equal(types['review:u'], `${pre}${reviewer}`)
  assert.equal(types['security:u'], `${pre}${securityReviewer}`)
  assert.equal(types['check-plan'], 'Explore')
  assert.equal(out.agentPrefix, pre)
})

// Item 2: "ready" no longer skips the fix round.
test('a medium finding starts the fix round even when the reviewer says ready', async () => {
  const { out, labels } = await run({ plan: PLAN, autoFix: true },
    { review: { ready: true, findings: [f('medium', 'bug', false, 'a:1')] } })
  assert.ok(labels.includes('fix:u') && labels.includes('re-review:u'))
  assert.equal(out.units[0].fixed, true)
})

test('a low finding that touches a gate starts the fix round', async () => {
  const { labels } = await run({ plan: PLAN, autoFix: true }, { review: { ready: true, findings: [low('bug', true, 'a:1')] } })
  assert.ok(labels.includes('fix:u'))
})

test('an unknown severity counts as high', async () => {
  const { out, labels } = await run({ plan: PLAN, autoFix: false },
    { review: { ready: true, findings: [f('critical', 'bug', false, 'a:1')] } })
  assert.ok(!labels.includes('fix:u'))
  assert.equal(out.units[0].ready, false)
})

test('only low findings with no gate: no fix round, and the unit is ready', async () => {
  const { out, labels } = await run({ plan: PLAN, autoFix: true },
    { review: { ready: false, findings: [low('bug', false, 'a:1')] } })
  assert.ok(!labels.includes('fix:u') && !labels.includes('re-review:u'))
  assert.equal(out.units[0].ready, false) // the reviewer said not ready, and that still counts
  const ok = await run({ plan: PLAN, autoFix: true }, { review: { ready: true, findings: [low('bug', false, 'a:1')] } })
  assert.equal(ok.out.units[0].ready, true)
})

test('without autoFix a medium finding still makes the unit not ready', async () => {
  const { out, labels } = await run({ plan: PLAN }, { review: { ready: true, findings: [f('medium', 'bug', false, 'a:1')] } })
  assert.ok(!labels.includes('fix:u'))
  assert.equal(out.units[0].ready, false)
})

// Item 3: the security pass.
test('security findings join the review; the same place at the same severity is not repeated', async () => {
  const { out, labels, by } = await run({ plan: PLAN, autoFix: true }, {
    review: { ready: true, findings: [f('high', 'bug', false, 'x:1')] },
    security: {
      checked: ['S2', 'T1'],
      findings: [f('high', 'bug', true, 'x:1'), f('high', 'bug', true, 's:9'), f('medium', 'bug', false, 'x:1')],
    },
    're-security': { checked: ['S2'], findings: [] },
  })
  const fixP = by('fix:u').prompt
  assert.ok(fixP.includes('s:9') && fixP.includes('"source":"security"'))
  assert.equal((fixP.match(/x:1/g) ?? []).length, 1)
  // It found something, so it runs again after the fix round.
  assert.deepEqual(labels.slice(-2), ['re-review:u', 're-security:u'])
  assert.equal(by('security:u').type, securityReviewer)
  assert.ok(by('security:u').prompt.includes('/wt/m.md'))
  assert.deepEqual(out.units[0].security, { checked: ['S2', 'T1'], findings: 3 })
  assert.equal(out.security, true)
})

test('a security finding alone starts the fix round', async () => {
  const { out, labels } = await run({ plan: PLAN, autoFix: true }, {
    review: { ready: true, findings: [] },
    security: { checked: ['S6'], findings: [f('high', 'bug', true, 's:1')] },
    're-security': { checked: ['S6'], findings: [] },
  })
  assert.ok(labels.includes('fix:u') && labels.includes('re-security:u'))
  assert.equal(out.units[0].firstFindings[0].source, 'security')
  assert.equal(out.units[0].ready, true)
})

test('a clean security pass does not run again after the fix round', async () => {
  const { labels } = await run({ plan: PLAN, autoFix: true })
  assert.ok(!labels.includes('re-security:u'))
})

test('security: false skips the pass', async () => {
  const { out, labels } = await run({ plan: PLAN, autoFix: true, security: false })
  assert.ok(!labels.some((l) => l.includes('security')))
  assert.equal(out.units[0].security, 'skipped')
  assert.equal(out.security, false)
})

test('a failed main review still acts on the security findings, but is never ready', async () => {
  const { out, labels } = await run({ plan: PLAN, autoFix: true }, {
    review: null,
    security: { checked: ['S1'], findings: [f('medium', 'bug', false, 's:1')] },
    're-review': null,
    're-security': { checked: ['S1'], findings: [] },
  })
  assert.ok(labels.includes('fix:u'))
  assert.equal(out.units[0].ready, false)
})

// The review pack, the fixer, and the re-check after a fix round.
const FIXED = (patchPath, edits = 1) => ({ branch: 'b', worktree: '/wt', changed: true, tests: 'T1', lint: 'L1', edits, patchPath })
const SIMPLIFIED = (patchPath, edits = 1) => ({ mapPath: '/wt/m.md', patchPath, items: 1, sizeBefore: '', sizeAfter: '', checksMatch: true, edits })

test('both first-round reviewers start from the review pack, with the Change Map', async () => {
  const { by } = await run({ plan: PLAN, autoFix: true })
  for (const label of ['review:u', 'security:u']) {
    const p = by(label).prompt
    assert.ok(p.includes(`node "${repo}/.claude/tools/review-pack.mjs" "/wt" --spec "${repo}/factory/specs/K.md" --map "/wt/m.md"`), label)
  }
  const fix = by('fix:u')
  assert.equal(fix.type, 'fixer')
  assert.ok(fix.prompt.includes('Snapshot key: K-u-fix.') && fix.prompt.includes('Patch: /wt/factory/maps/K-u-fix.patch.'))
})

test('with a patch from every agent that edited, the re-check reads only the patches, on Sonnet', async () => {
  const { out, by } = await run({ plan: PLAN, autoFix: true }, {
    fix: FIXED('/wt/factory/maps/K-u-fix.patch'),
    simplify: SIMPLIFIED('/wt/factory/maps/K-u-simplify.patch'),
    security: { checked: ['S1'], findings: [f('high', 'bug', true, 's:9')] },
    're-security': { checked: ['S1'], findings: [] },
  })
  const re = by('re-review:u')
  assert.equal(re.model, 'sonnet')
  assert.ok(re.prompt.startsWith('Re-check after a fix round'))
  assert.ok(re.prompt.includes('/wt/factory/maps/K-u-fix.patch and /wt/factory/maps/K-u-simplify.patch'))
  assert.ok(re.prompt.includes('a:1') && re.prompt.includes('b:2') && !re.prompt.includes('s:9') && !re.prompt.includes('"source"'))
  assert.ok(!re.prompt.includes('review-pack'))
  const sec = by('re-security:u')
  assert.ok(sec.prompt.includes('s:9') && !sec.prompt.includes('a:1') && sec.prompt.includes('on your checklist'))
  assert.equal(out.units[0].reReview, 'recheck')
})

test('without a patch from an agent that edited, a full second review runs', async () => {
  const { out, by } = await run({ plan: PLAN, autoFix: true }, { fix: FIXED('', 2) })
  const re = by('re-review:u')
  assert.equal(re.model, undefined)
  assert.ok(re.prompt.includes('after a fix round') && re.prompt.includes('review-pack.mjs'))
  assert.equal(out.units[0].reReview, 'full')
})

test('when nobody edited, there is nothing to re-check and the first review stands', async () => {
  const { out, labels } = await run({ plan: PLAN, autoFix: true, refactor: false }, {
    review: { ready: false, findings: [f('medium', 'bug', false, 'a:1')] },
    fix: FIXED('', 0),
  })
  assert.ok(labels.includes('fix:u') && !labels.includes('re-review:u'))
  assert.equal(out.units[0].reReview, 'skipped')
  assert.equal(out.units[0].fixed, false)
  assert.equal(out.units[0].ready, false)
  assert.equal(out.units[0].findings[0].location, 'a:1')
})
