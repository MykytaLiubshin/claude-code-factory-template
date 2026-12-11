// node --test .claude/tools/metrics.test.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { changeSize, findAgentTranscript, label, readJsonl, record, recordQa, report, stageOf, stageTokens, unlabelled } from './metrics.mjs'

const report_ = report

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'metrics-'))
  // A worktree with an uncommitted change: one edited file, one new code file, one new test.
  const wt = join(root, 'wt')
  mkdirSync(join(wt, 'src', '__tests__'), { recursive: true })
  const g = (...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8' })
  g('init', '-q')
  g('config', 'user.email', 'test@example.com')
  g('config', 'user.name', 'test')
  writeFileSync(join(wt, 'src', 'a.ts'), 'one\n')
  g('add', '-A')
  g('commit', '-qm', 'base')
  writeFileSync(join(wt, 'src', 'a.ts'), 'one\ntwo\n')
  writeFileSync(join(wt, 'src', 'b.ts'), 'x\ny\nz\n')
  writeFileSync(join(wt, 'src', '__tests__', 'b.test.ts'), 't\n')
  mkdirSync(join(wt, 'factory', 'maps'), { recursive: true })
  writeFileSync(join(wt, 'factory', 'maps', 'm.md'), 'ignored\n')

  // A workflow output and its transcripts: an implementer, a refactorer and two reviews.
  const f = (severity, kind) => ({ severity, location: 'src/b.ts:1', scenario: '[G1] x', kind, gate: false })
  const output = join(root, 'out.json')
  writeFileSync(output, JSON.stringify({
    summary: 'factory-build',
    result: {
      plan: 'factory/plans/K-1.md', refactor: true, refactorLevel: 7, autoFix: true,
      units: [{
        unit: 'u', branch: 'factory/K-1-u', worktree: wt, ready: true, fixed: true,
        refactor: { items: 4, edits: 2, checksMatch: true, patchPath: 'p.patch' }, simplify: null,
        firstFindings: [f('high', 'bug'), { ...f('low', 'simplify'), source: 'security' }], findings: [f('low', 'bug')],
      }],
    },
  }))
  const tr = join(root, 'tr')
  mkdirSync(tr)
  const agents = [['a1', 'implement:u'], ['a2', 'refactor:u'], ['a3', 'review:u'], ['a4', 're-review:u'], ['a5', 'security:u']]
  writeFileSync(join(tr, 'journal.jsonl'), agents.map(([id, l]) => JSON.stringify({ type: 'started', agentId: id, label: l })).join('\n'))
  agents.forEach(([id], i) => {
    const msg = (mid, t) => JSON.stringify({
      timestamp: `2026-11-27T10:${String(i * 10 + t).padStart(2, '0')}:00Z`,
      message: { id: mid, usage: { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 50000 } },
    })
    // The same message on two lines counts once.
    writeFileSync(join(tr, `agent-${id}.jsonl`), [msg(`${id}-m1`, 0), msg(`${id}-m1`, 0), msg(`${id}-m2`, 5)].join('\n'))
  })
  return { root, wt, output, tr }
}

test('stage names come from labels', () => {
  assert.equal(stageOf('review:fe-L5'), 'review')
  assert.equal(stageOf('re-review:u'), 're-review')
  assert.equal(stageOf('check-plan'), 'check')
  assert.equal(stageOf('simplify:x'), 'simplify')
  assert.equal(stageOf('security:u'), 'security')
  assert.equal(stageOf('re-security:u'), 're-security')
})

test('size, tokens and findings are recorded, labelled and reported', () => {
  const { root, wt, output, tr } = fixture()
  const repo = join(root, 'repo')
  try {
    assert.deepEqual(changeSize(wt), { files: 3, code: 4, tests: 1, i18n: 0, docs: 0, sql: 0 })

    const t = stageTokens(tr)
    assert.equal(t.byStage.review.tokens, 2 * 1110) // two messages, cache reads left out
    assert.equal(t.byStage.review.cacheRead, 2 * 50000)
    assert.equal(t.byStage.security.tokens, 2 * 1110)
    assert.equal(t.total, 5 * 2 * 1110)
    assert.equal(t.minutes, 45)
    assert.deepEqual(Object.keys(stageTokens(tr, 'review').byStage).sort(), ['re-review', 'review'])

    const run = record({ output, transcripts: tr, repo, now: new Date('2026-11-27T12:00:00Z') })
    assert.equal(run.id, '202611271200-K-1')
    assert.equal(run.refactorLevel, 7)
    assert.deepEqual(run.units[0].findings, { first: { high: 1, low: 1 }, final: { low: 1 } })
    assert.equal(run.units[0].refactor.edits, 2)

    const rows = readJsonl(join(repo, 'factory', 'metrics', 'findings.jsonl'))
    assert.deepEqual(rows.map((r) => r.id), ['202611271200-K-1/u/first1', '202611271200-K-1/u/first2', '202611271200-K-1/u/final1'])
    assert.deepEqual(rows.map((r) => r.source), ['review', 'security', 'review'])
    assert.equal(unlabelled(repo).length, 3)

    label(repo, '202611271200-K-1/u/first1', 'accepted', 'real hole')
    label(repo, '202611271200-K-1/u/first2', 'dismissed')
    assert.throws(() => label(repo, 'nope', 'accepted'), /no finding/)
    assert.throws(() => label(repo, '202611271200-K-1/u/final1', 'maybe'), /accepted or dismissed/)
    assert.equal(unlabelled(repo).length, 1)

    const text = report(repo)
    assert.match(text, /\| 2026-11-27 \| factory\/plans\/K-1.md \| 7 \| u \| 4 \/ 1 \| 2 \| 1\/0\/1 → 0\/0\/1 \| yes \|/)
    assert.match(text, /- All: 50% \(1\/2\)/)
    assert.match(text, /- high: 100% \(1\/1\)/)
    assert.match(text, /- from review: 100% \(1\/1\)/)
    assert.match(text, /- from security: 0% \(0\/1\)/)
    assert.match(text, /\| 2k \/ 2k \/ 2k \/ 2k \/ 2k \| 11k \|/)
    assert.equal(readFileSync(join(repo, 'factory', 'metrics', 'report.md'), 'utf8'), text)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('older findings without an id can be labelled by line', () => {
  const root = mkdtempSync(join(tmpdir(), 'metrics-old-'))
  try {
    mkdirSync(join(root, 'factory', 'metrics'), { recursive: true })
    writeFileSync(join(root, 'factory', 'metrics', 'findings.jsonl'),
      '{"severity":"high","location":"a:1","label":null}\n{"severity":"low","location":"b:2","label":null}\n')
    assert.deepEqual(unlabelled(root).map((f) => f.id), ['L1', 'L2'])
    label(root, 'L2', 'dismissed')
    assert.deepEqual(unlabelled(root).map((f) => f.id), ['L1'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('record-qa counts a browser-QA agent run from its transcript, and the report shows it', () => {
  const root = mkdtempSync(join(tmpdir(), 'metrics-qa-'))
  try {
    const msg = (id, t, content, usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000 }) =>
      JSON.stringify({ type: 'assistant', timestamp: `2026-11-30T10:${t}:00Z`, message: { id, usage, content } })
    const tool = (name, input) => ({ type: 'tool_use', id: `t${Math.random()}`, name, input })
    const report = [
      '| criterion | where | result | evidence |', '|---|---|---|---|',
      '| AC1 | api | PASS | roles line |', '| AC2 | browser | **FAIL** | toast |', '| AC3 | browser | NOT RUN | no viewer |',
      '', '- **Q1** [G4] high: …', '- **Q2** [G9] low: …', 'Q1 again in a sentence does not count twice.',
    ].join('\n')
    const lines = [
      JSON.stringify({ type: 'user', timestamp: '2026-11-30T10:00:00Z', message: { content: 'Browser QA for PROJ-999. Spec: …' } }),
      msg('m1', '01', [tool('Bash', { command: 'node C:/r/.claude/tools/qa-api.mjs preflight' })]),
      msg('m1', '01', [tool('Bash', { command: 'node C:/r/.claude/tools/qa-api.mjs preflight' })]), // same message, second line
      msg('m2', '05', [tool('mcp__Claude_Browser__browser_batch', { actions: [{ name: 'computer', input: { action: 'left_click' } }, { name: 'computer', input: { action: 'screenshot' } }] })]),
      msg('m3', '07', [tool('mcp__Claude_Browser__javascript_tool', { text: '__qaRead()' }), tool('mcp__Claude_Browser__computer', { action: 'zoom' })]),
      msg('m4', '12', [{ type: 'text', text: report }]),
    ]
    const transcript = join(root, 'agent-abc123.jsonl')
    writeFileSync(transcript, lines.join('\n'))
    const repo = join(root, 'repo')
    const q = recordQa({ transcript, repo })
    assert.equal(q.key, 'PROJ-999')
    assert.equal(q.turns, 4)
    assert.equal(q.minutes, 12)
    assert.deepEqual([q.browserCalls, q.screenshots, q.qaApiCalls, q.qaReadCalls], [3, 2, 2, 1])
    assert.deepEqual(q.tokens, { input: 40, output: 20, cacheWrite: 400, cacheRead: 8000, reread: 8000, other: 460 })
    assert.deepEqual(q.criteria, { pass: 1, fail: 1, notRun: 1 })
    assert.equal(q.findings, 2)
    assert.equal(findAgentTranscript('abc123', root), transcript)
    assert.throws(() => findAgentTranscript('nope', root), /no transcript/)
    const text = report_(repo)
    assert.match(text, /## Browser QA/)
    assert.match(text, /\| 2026-11-30 \| PROJ-999 \| own agent \| 4 \| 2 \| 8k \| 0k \| 1 \/ 1 \/ 1 \| 2 \| 12 \|/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('record-qa reads a report handed back through a tool call, and numbered or heading findings', () => {
  const root = mkdtempSync(join(tmpdir(), 'metrics-qa2-'))
  try {
    const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 1, cache_read_input_tokens: 1 }
    const handback = ['| criterion | result |', '|---|---|', '| AC1 | PASS |', '| AC2 | PASS |', '', '1. **Q1** medium …', '### Q2 low …'].join('\n')
    const lines = [
      JSON.stringify({ type: 'user', timestamp: '2026-11-30T11:00:00Z', message: { content: 'Browser QA for PROJ-7.' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-11-30T11:02:00Z', message: { id: 'a', usage, content: [{ type: 'text', text: 'Handing back now.' }, { type: 'tool_use', id: 'h', name: 'SubagentHandback', input: { message: handback } }] } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-11-30T11:03:00Z', message: { id: 'b', usage, content: [{ type: 'text', text: 'Done.' }] } }),
    ]
    const transcript = join(root, 'agent-x.jsonl')
    writeFileSync(transcript, lines.join('\n'))
    const q = recordQa({ transcript, repo: join(root, 'repo') })
    assert.deepEqual(q.criteria, { pass: 2, fail: 0, notRun: 0 })
    assert.equal(q.findings, 2)
    assert.equal(q.key, 'PROJ-7')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
