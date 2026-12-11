// Factory metrics. Records every factory-build run, keeps reviewer findings for labelling,
// and writes a report. Files live in <repo>/factory/metrics/:
//   runs.jsonl      one line per run: size, refactor result, findings, tokens and minutes per stage
//   findings.jsonl  one line per reviewer finding, with an id and a label a human sets
//   qa.jsonl        one line per browser-QA run (only if you add a browser-QA agent)
//   report.md       written by `report`
//
//   node metrics.mjs record --output <workflow output file> [--transcripts <dir>] [--only <label text>] [--repo <dir>]
//   node metrics.mjs record-qa --agent <agent id> | --transcript <agent jsonl> [--key <JIRA-KEY>] [--repo <dir>]
//   node metrics.mjs unlabelled [--repo <dir>]
//   node metrics.mjs label <id> accepted|dismissed [note...] [--repo <dir>]
//   node metrics.mjs report [--repo <dir>]
//
// The workflow output file and transcript folder are named in the Workflow tool's result
// and its completion notice. Tokens leave out cache reads (each turn re-reads its context,
// which would swamp the numbers); they are kept separately as `cacheRead`. Browser QA is
// the exception: there the re-reads are most of the cost, so qa.jsonl shows both.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const STAGES = ['check', 'implement', 'refactor', 'review', 'security', 'fix', 'simplify', 're-review', 're-security']

export function readJsonl(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
}

const metricsDir = (repo) => join(repo, 'factory', 'metrics')

/** "review:fe-L5" -> "review"; "check-plan" -> "check". */
export function stageOf(label = '') {
  const head = label.split(':')[0]
  return STAGES.find((s) => head === s || head.startsWith(`${s}-`)) ?? head
}

/** Tokens and minutes per stage, from a workflow's transcript folder. `only` keeps the
 *  agents whose label contains it (for a run that built several repos at once). */
export function stageTokens(dir, only = null) {
  const journal = readJsonl(join(dir, 'journal.jsonl'))
  const byStage = {}
  let first = Infinity
  let last = 0
  for (const s of journal.filter((l) => l.type === 'started' && (!only || String(l.label).includes(only)))) {
    const file = join(dir, `agent-${s.agentId}.jsonl`)
    if (!existsSync(file)) continue
    const st = (byStage[stageOf(s.label)] ??= { agents: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, tokens: 0 })
    st.agents++
    const seen = new Set()
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      let m
      try { m = JSON.parse(line) } catch { continue }
      const t = Date.parse(m.timestamp ?? '')
      if (t) { first = Math.min(first, t); last = Math.max(last, t) }
      const u = m.message?.usage
      if (!u || seen.has(m.message.id)) continue // one API message can span several lines
      seen.add(m.message.id)
      st.input += u.input_tokens ?? 0
      st.output += u.output_tokens ?? 0
      st.cacheWrite += u.cache_creation_input_tokens ?? 0
      st.cacheRead += u.cache_read_input_tokens ?? 0
    }
    st.tokens = st.input + st.output + st.cacheWrite
  }
  const total = Object.values(byStage).reduce((n, s) => n + s.tokens, 0)
  return { byStage, total, minutes: last > first ? Math.round((last - first) / 60000) : null }
}

const KIND = (p) => (/(^|\/)(__tests__|tests)\/|\.test\.|(^|\/)test_/.test(p) ? 'tests'
  : /translations|(^|\/)i18n\//.test(p) ? 'i18n'
    : p.endsWith('.md') ? 'docs' : p.endsWith('.sql') ? 'sql' : 'code')

/** Lines the uncommitted change adds, by kind (factory/ left out). */
export function changeSize(worktree) {
  if (!worktree || !existsSync(worktree)) return null
  const git = (...a) => execFileSync('git', ['-C', worktree, ...a], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const size = { files: 0, code: 0, tests: 0, i18n: 0, docs: 0, sql: 0 }
  const add = (p, n) => {
    if (p.startsWith('factory/')) return
    size.files++
    size[KIND(p)] += n
  }
  for (const line of git('diff', 'HEAD', '--numstat').split('\n').filter(Boolean)) {
    const [a, , p] = line.split('\t')
    add(p, Number(a) || 0)
  }
  for (const p of git('ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean)) {
    const text = readFileSync(join(worktree, p), 'utf8')
    add(p, text.split('\n').length - (text.endsWith('\n') ? 1 : 0)) // no line for the last newline
  }
  return size
}

const count = (findings = []) => findings.reduce((c, f) => {
  const k = String(f.severity ?? 'unknown').toLowerCase()
  c[k] = (c[k] ?? 0) + 1
  return c
}, {})

const refactorOf = (r) => (r && typeof r === 'object'
  ? { items: r.items ?? null, edits: r.edits ?? null, checksMatch: r.checksMatch ?? null, patch: r.patchPath ?? '' }
  : r ? { status: String(r) } : null)

/** Record one factory-build run. Returns the run line. */
export function record({ output, transcripts = null, repo = process.cwd(), now = new Date(), only = null }) {
  const raw = JSON.parse(readFileSync(output, 'utf8'))
  const res = raw.result ?? raw
  if (!Array.isArray(res.units)) throw new Error(`${output} has no units: not a factory-build result`)
  const date = now.toISOString()
  const slug = String(res.plan ?? 'plan').split('/').pop().replace(/\.md$/, '')
  const id = `${date.slice(0, 16).replace(/[-:T]/g, '')}-${slug}`
  const run = {
    id, date, plan: res.plan ?? null, refactorLevel: res.refactorLevel ?? null,
    refactor: res.refactor ?? null, autoFix: res.autoFix ?? null,
    units: res.units.map((u) => ({
      unit: u.unit, branch: u.branch ?? null, ready: u.ready ?? null, fixed: u.fixed ?? null,
      size: changeSize(u.worktree),
      refactor: refactorOf(u.refactor), simplify: refactorOf(u.simplify),
      findings: { first: count(u.firstFindings ?? u.findings), final: count(u.findings) },
    })),
    tokens: transcripts ? stageTokens(transcripts, only) : null,
  }
  const dir = metricsDir(repo)
  mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, 'runs.jsonl'), `${JSON.stringify(run)}\n`)
  const rows = []
  for (const u of res.units) {
    const rounds = u.firstFindings ? [['first', u.firstFindings], ['final', u.findings]] : [['first', u.findings]]
    for (const [round, list] of rounds) {
      ;(list ?? []).forEach((f, i) => rows.push({
        id: `${id}/${u.unit}/${round}${i + 1}`, date, run: id, plan: res.plan ?? null, unit: u.unit,
        branch: u.branch ?? null, round, source: f.source ?? 'review', severity: f.severity ?? null, kind: f.kind ?? null,
        gate: f.gate ?? null, location: f.location ?? null, scenario: f.scenario ?? null, label: null,
      }))
    }
  }
  if (rows.length) appendFileSync(join(dir, 'findings.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
  return run
}

/** Findings without an id get `L<line>` so older rows can be labelled too. */
function findingsWithIds(repo) {
  return readJsonl(join(metricsDir(repo), 'findings.jsonl')).map((f, i) => ({ ...f, id: f.id ?? `L${i + 1}` }))
}

export function unlabelled(repo = process.cwd()) {
  return findingsWithIds(repo).filter((f) => !f.label)
}

export function label(repo, id, value, note = '') {
  if (!['accepted', 'dismissed'].includes(value)) throw new Error('label must be accepted or dismissed')
  const file = join(metricsDir(repo), 'findings.jsonl')
  const rows = readJsonl(file)
  const i = rows.findIndex((f, n) => (f.id ?? `L${n + 1}`) === id)
  if (i < 0) throw new Error(`no finding ${id}`)
  rows[i] = { ...rows[i], label: value, ...(note ? { note } : {}) }
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
  return rows[i]
}

/** A browser-QA agent run, from its transcript (agent-<id>.jsonl): turns, minutes, tool use,
 *  tokens, and the criteria and findings counted from its final report. */
export function qaRun(transcript, { key = null, now = new Date() } = {}) {
  const rows = readJsonl(transcript)
  const seen = new Set()
  const t = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }
  const n = { browserCalls: 0, screenshots: 0, qaApiCalls: 0, qaReadCalls: 0 }
  let first = Infinity
  let last = 0
  let firstPrompt = null
  let finalText = ''
  let handback = false
  const shot = (input) => ['screenshot', 'zoom'].includes(input?.action)
  for (const m of rows) {
    const ts = Date.parse(m.timestamp ?? '')
    if (ts) { first = Math.min(first, ts); last = Math.max(last, ts) }
    const content = m.message?.content
    if (m.type === 'user' && firstPrompt === null) {
      firstPrompt = typeof content === 'string' ? content : (content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join(' ')
    }
    if (m.type !== 'assistant') continue
    const u = m.message?.usage
    if (u && !seen.has(m.message.id)) {
      seen.add(m.message.id)
      t.input += u.input_tokens ?? 0
      t.output += u.output_tokens ?? 0
      t.cacheWrite += u.cache_creation_input_tokens ?? 0
      t.cacheRead += u.cache_read_input_tokens ?? 0
    }
    const text = (Array.isArray(content) ? content : []).filter((c) => c.type === 'text').map((c) => c.text).join('\n')
    if (text.trim() && !handback) finalText = text
    for (const c of Array.isArray(content) ? content : []) {
      if (c.type !== 'tool_use') continue
      // A subagent may hand its report back through a tool call; that report wins.
      if (typeof c.input?.message === 'string' && c.input.message.trim()) {
        finalText = c.input.message
        handback = true
      }
      if (c.name.startsWith('mcp__Claude_Browser__')) n.browserCalls++
      if (c.name.endsWith('__computer') && shot(c.input)) n.screenshots++
      if (c.name.endsWith('__browser_batch')) n.screenshots += (c.input?.actions ?? []).filter((a) => shot(a.input)).length
      if (c.name.endsWith('__javascript_tool') && String(c.input?.text ?? '').includes('__qaRead')) n.qaReadCalls++
      if ((c.name === 'Bash' || c.name === 'PowerShell') && String(c.input?.command ?? '').includes('qa-api.mjs')) n.qaApiCalls++
    }
  }
  // One status per table row of the final report's criteria table.
  const criteria = { pass: 0, fail: 0, notRun: 0 }
  for (const line of finalText.split('\n').filter((l) => l.trim().startsWith('|'))) {
    const cell = line.split('|').map((c) => c.replace(/\*/g, '').trim()).find((c) => ['PASS', 'FAIL', 'NOT RUN'].includes(c))
    if (cell) criteria[{ PASS: 'pass', FAIL: 'fail', 'NOT RUN': 'notRun' }[cell]]++
  }
  // A finding is a line that starts with its id: "- **Q1** …", "1. Q2 …", "### Q3 …", "| Q4 |".
  const findings = new Set([...finalText.matchAll(/^\s*(?:[-*]\s+|\d+\.\s+|#+\s+|\|\s*)?(?:\*\*)?\[?Q(\d+)\b/gm)].map((x) => x[1])).size
  const ticket = key ?? firstPrompt?.match(/\b([A-Z][A-Z0-9]+-\d+)\b/)?.[1] ?? null
  const date = (Number.isFinite(first) ? new Date(first) : now).toISOString()
  return {
    id: `${date.slice(0, 16).replace(/[-:T]/g, '')}-qa-${ticket ?? 'unknown'}`, date, key: ticket,
    turns: seen.size, minutes: Number.isFinite(first) ? Math.round((last - first) / 60000) : null, ...n,
    tokens: { ...t, reread: t.cacheRead, other: t.input + t.output + t.cacheWrite },
    criteria, findings,
  }
}

/** The transcript of a subagent, found by its id under ~/.claude/projects. */
export function findAgentTranscript(agentId, projects = join(homedir(), '.claude', 'projects')) {
  const want = `agent-${agentId}.jsonl`
  const walk = (dir, depth) => {
    if (depth > 6 || !existsSync(dir)) return null
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isFile() && e.name === want) return p
      if (e.isDirectory()) {
        const hit = walk(p, depth + 1)
        if (hit) return hit
      }
    }
    return null
  }
  const hit = walk(projects, 0)
  if (!hit) throw new Error(`no transcript ${want} under ${projects}`)
  return hit
}

/** Record one browser-QA run in factory/metrics/qa.jsonl. Returns the row. */
export function recordQa({ transcript, repo = process.cwd(), key = null, now = new Date() }) {
  const row = qaRun(transcript, { key, now })
  mkdirSync(metricsDir(repo), { recursive: true })
  appendFileSync(join(metricsDir(repo), 'qa.jsonl'), `${JSON.stringify(row)}\n`)
  return row
}

const k = (n) => (n == null ? '—' : `${Math.round(n / 1000)}k`)
const sev = (c = {}) => ['high', 'medium', 'low'].map((s) => c[s] ?? 0).join('/')
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}% (${a}/${b})` : '—')

/** Write factory/metrics/report.md and return its text. */
export function report(repo = process.cwd()) {
  const runs = readJsonl(join(metricsDir(repo), 'runs.jsonl'))
  const findings = findingsWithIds(repo)
  const out = ['# Factory metrics', '', `Runs: ${runs.length} · findings: ${findings.length} `
    + `(labelled ${findings.filter((f) => f.label).length})`, '', '## Runs', '',
  '| Date | Plan | Level | Unit | Code / tests added | Refactor edits | Findings first → final (high/med/low) | Ready | Tokens: implement / refactor / review / security / fix | Total | Minutes |',
  '|---|---|---|---|---|---|---|---|---|---|---|']
  for (const r of runs) {
    const st = r.tokens?.byStage ?? {}
    const fix = ['fix', 'simplify', 're-review', 're-security'].reduce((n, s) => n + (st[s]?.tokens ?? 0), 0)
    for (const u of r.units) {
      out.push(`| ${r.date.slice(0, 10)} | ${r.plan ?? '—'} | ${r.refactorLevel ?? '—'} | ${u.unit} | `
        + `${u.size ? `${u.size.code} / ${u.size.tests}` : '—'} | ${u.refactor?.edits ?? u.refactor?.status ?? '—'} | `
        + `${sev(u.findings.first)} → ${sev(u.findings.final)} | ${u.ready ? 'yes' : 'no'} | `
        + `${k(st.implement?.tokens)} / ${k(st.refactor?.tokens)} / ${k(st.review?.tokens)} / ${k(st.security?.tokens)} / ${k(fix || null)} | `
        + `${k(r.tokens?.total)} | ${r.tokens?.minutes ?? '—'} |`)
    }
  }
  const labelled = findings.filter((f) => f.label)
  const acc = (list) => pct(list.filter((f) => f.label === 'accepted').length, list.length)
  out.push('', '## Reviewer precision (accepted share of labelled findings)', '', `- All: ${acc(labelled)}`)
  for (const s of ['high', 'medium', 'low']) out.push(`- ${s}: ${acc(labelled.filter((f) => String(f.severity).toLowerCase() === s))}`)
  for (const kd of ['bug', 'simplify']) out.push(`- ${kd}: ${acc(labelled.filter((f) => f.kind === kd))}`)
  // Findings the security pass added are the ones the main review did not have
  //.
  for (const src of ['review', 'security']) {
    out.push(`- from ${src}: ${acc(labelled.filter((f) => (f.source ?? 'review') === src))}`)
  }
  out.push('', `Unlabelled: ${findings.length - labelled.length}. Label with \`node .claude/tools/metrics.mjs label <id> accepted|dismissed\`.`)
  const qa = readJsonl(join(metricsDir(repo), 'qa.jsonl'))
  if (qa.length) {
    out.push('', '## Browser QA', '',
      'Re-read tokens are the conversation read again on every turn (cache reads); other tokens are new input, cache writes and output.', '',
      '| Date | Ticket | Ran in | Turns | Screenshots | Re-read tokens | Other tokens | Criteria pass / fail / not run | Findings | Minutes |',
      '|---|---|---|---|---|---|---|---|---|---|')
    for (const q of qa) {
      const c = q.criteria ?? {}
      out.push(`| ${String(q.date).slice(0, 10)} | ${q.key ?? '—'} | ${q.baseline ? 'main session' : 'own agent'} | ${q.turns ?? '—'} | `
        + `${q.screenshots ?? '—'} | ${k(q.tokens?.reread)} | ${k(q.tokens?.other)} | `
        + `${q.criteria ? `${c.pass ?? 0} / ${c.fail ?? 0} / ${c.notRun ?? 0}` : '—'} | ${q.findings ?? '—'} | ${q.minutes ?? '—'} |`)
    }
  }
  const text = out.join('\n') + '\n'
  mkdirSync(metricsDir(repo), { recursive: true })
  writeFileSync(join(metricsDir(repo), 'report.md'), text)
  return text
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2)
  const opt = (name) => {
    const i = argv.indexOf(name)
    return i >= 0 ? argv.splice(i, 2)[1] : null
  }
  const repo = opt('--repo') ?? process.cwd()
  const [cmd, ...rest] = argv
  try {
    if (cmd === 'record') {
      const output = opt('--output') ?? rest[0]
      const transcripts = opt('--transcripts')
      const only = opt('--only')
      if (!output) throw new Error('record needs --output <workflow output file>')
      const r = record({ output, transcripts, repo, only })
      console.log(`recorded run ${r.id}: ${r.units.length} unit(s), tokens ${k(r.tokens?.total)}`)
    } else if (cmd === 'record-qa') {
      const agent = opt('--agent')
      const transcript = opt('--transcript') ?? (agent ? findAgentTranscript(agent) : null)
      if (!transcript) throw new Error('record-qa needs --transcript <agent jsonl> or --agent <agent id>')
      const q = recordQa({ transcript, repo, key: opt('--key') })
      console.log(`recorded QA ${q.id}: ${q.turns} turns, ${q.screenshots} screenshots, re-read ${k(q.tokens.reread)}, `
        + `other ${k(q.tokens.other)}, criteria ${q.criteria.pass}/${q.criteria.fail}/${q.criteria.notRun}, ${q.findings} finding(s)`)
    } else if (cmd === 'unlabelled') {
      for (const f of unlabelled(repo)) {
        console.log(`${f.id}  ${f.severity ?? '?'} ${f.kind ?? ''}  ${f.location ?? ''} — ${String(f.scenario ?? '').slice(0, 100)}`)
      }
    } else if (cmd === 'label') {
      const [id, value, ...note] = rest
      const f = label(repo, id, value, note.join(' '))
      console.log(`${f.id ?? id}: ${f.label}`)
    } else if (cmd === 'report') {
      process.stdout.write(report(repo))
    } else {
      throw new Error('usage: node metrics.mjs record|record-qa|unlabelled|label|report ... [--repo <dir>]')
    }
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
}

export { STAGES }
