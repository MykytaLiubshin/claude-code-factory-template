---
paths:
  - "factory/**"
---

# factory/ (what the factory produces)

The tooling (agents, skills, hooks, the build workflow, and the refactorer's scripts in
`.claude/tools/`, tested with `python -m pytest -q .claude/tools` and
`node --test .claude/tools/*.test.mjs`) lives in `.claude/`;
`factory/` holds only its artifacts. Folders are created on first use.

- `factory/specs/<JIRA-KEY>.md`: the ticket as agreed at intake, in the team's Jira
  layout (Description, Scope, Acceptance criteria, Out of scope) plus the intake
  answers. Durable: the human commits it with the change.
- `factory/plans/<JIRA-KEY>.md`: the phased plan, under a header with `Spec:`,
  `Status: draft|approved` and, once approved, an `Approved:` line (`at intake by
  <name>` or `--auto-approve`). Builds refuse a plan without `Status: approved`. The
  human commits it with the change.
- `factory/maps/<JIRA-KEY>.md`: the Change Map that the `refactorer` agent writes for
  reviewers inside `factory-build`. The refactorer runs after the implementer and before
  review. Its map tells `reviewer` and the human what to read first, which
  acceptance criterion each part serves, where the risk is, and what the refactorer
  changed. The human commits it with the change. Beside it,
  `<KEY>-refactor.patch` (and `<KEY>-simplify.patch` after a fix round) holds only the
  refactorer's own edits, so a reviewer can read or skip them apart from the feature;
  `<KEY>-fix.patch` holds the `fixer`'s edits from the fix round, which the re-check
  reads instead of the whole change. Reviewers read the change through
  `.claude/tools/review-pack.mjs`.
- `factory/metrics/runs.jsonl`: one line per factory-build run (size, refactor result,
  findings, tokens and minutes per stage), written by `.claude/tools/metrics.mjs record`;
  `metrics.mjs report` turns it into `factory/metrics/report.md`.
- `factory/metrics/findings.jsonl`: one reviewer finding per line
  (`{"date", "plan", "unit", "branch", "severity", "location", "scenario", "label": null}`);
  a human later sets `label` to `accepted` or `dismissed`.
- `factory/adr/TEMPLATE.md`: the ADR section format only. Architecture decisions
  themselves are recorded in the single file `ADRs.md` at the
  repo root (written with `/adr-writer`; `Status: Proposed` → `Accepted`; a changed
  decision is a new ADR that supersedes the old one, which then changes only its
  `Status` and `Superseded-by` lines).
