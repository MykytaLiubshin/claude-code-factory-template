# Examples

What the factory's files look like after real use. Everything here is anonymized: the
ticket, code paths and findings are made up around one example ticket ("refund an order",
`PROJ-101`), while the run sizes, token counts and timings in `metrics/` come from real
builds of one ticket on a production web app.

This folder has the same layout as a repo that uses the factory, so the tools run on it:

```
node .claude/tools/metrics.mjs report --repo examples
node .claude/tools/metrics.mjs unlabelled --repo examples
```

| File | Written by | What it shows |
|---|---|---|
| `factory/specs/PROJ-101.md` | `/spec-writer` | numbered Given / When / Then criteria, out of scope, irreversible decisions, intake answers |
| `factory/plans/PROJ-101.md` | `/factory-plan` | phases citing the criteria, a file budget, the traps that apply, risks |
| `factory/maps/PROJ-101-orders-L5.md` | `refactorer` | the Change Map reviewers read first: what serves what, risk spots, refactor decisions |
| `factory/metrics/runs.jsonl` | `metrics.mjs record` | three builds of the same plan at refactor levels 5, 7 and 8 |
| `factory/metrics/findings.jsonl` | `metrics.mjs record`, then `label` | reviewer and security findings, most labelled `accepted` or `dismissed` |
| `factory/metrics/report.md` | `metrics.mjs report` | cost and findings per run, and reviewer precision |
| `ADRs.md` | `/adr-writer` | five decisions about how this factory works and the measurements behind them, plus one product decision for the example ticket |

What the three runs show: the same plan built three times gave 179k–618k tokens and 6–18
minutes, and a fix round was the biggest single cost (265k–405k tokens). That is why
ADR-0004 starts a fix round only on medium or worse findings, and ADR-0005 replaces the
second full review with a re-check of the fixes.
