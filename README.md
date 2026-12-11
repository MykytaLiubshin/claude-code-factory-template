# Claude Code factory template

A ready-to-copy [Claude Code](https://claude.com/claude-code) setup that turns a ticket
into a reviewed, tested change, with a human approving the plan and making every commit.

```
ticket ──► spec ──► plan ──► build ──► refactor ──► review + security review ──► fix ──► verify
          /spec-   /factory-  implementer  refactorer   reviewer   security-reviewer  fixer   verify
           writer    plan     (worktrees)  (Change Map)                                        skill
                      │
                 human approves  ◄── the only gate; agents never commit, push or merge
```

`/factory` runs the whole chain after one round of questions. `/factory-plan` and
`/factory-build` run the two halves separately, so you can read and edit the plan in
between.

## Why it works

- **One approval, up front.** All questions come first. After the plan is approved, the
  build runs unattended and stops a unit instead of guessing.
- **Agents can't ship.** Hooks block `git commit`, `push`, `merge` and similar for every
  agent. Each unit is left uncommitted on its own `factory/<plan>-<unit>` worktree branch
  for a human to read and commit.
- **Two independent reviews.** A general reviewer (goals G1–G10) and a narrow security
  reviewer run side by side on every unit. Separate passes catch different bugs.
- **Review is made cheap.** Before review, a refactorer removes copies and dead code
  without changing behaviour, and writes a *Change Map*: which code serves which
  acceptance criterion and where the risk is. Reviewers read that map first.
- **Findings feed back.** Every finding is logged in `factory/metrics/findings.jsonl`. A
  human labels it `accepted` or `dismissed`. Accepted lessons become *traps* that the spec
  writer, planner, implementer and reviewers all check next time; dismissed ones teach the
  reviewer what not to raise.
- **Tests gate "done".** A Stop hook runs the test suite and won't let an agent finish
  while it fails. The `verify` skill demands quoted command output for every claim.
- **Small context, lower cost.** A review pack gives reviewers the whole change in a few
  reads, a read guard stops agents loading huge files whole, and each plan sets a file
  budget so no module grows past a review-friendly size.

## What's inside

```
.claude/
  agents/      planner, implementer, refactorer, reviewer, security-reviewer, fixer,
               test-runner, Explore
  skills/      factory, factory-plan, factory-build, spec-writer, make-phased-plan,
               verify, adr-writer, adr-context, review-knowledge
  workflows/   factory-build.js: the build pipeline (parallel units, review, fix round)
  hooks/       block-commits, readonly-bash, read-guard, lint-file, tests-gate
  tools/       review-pack, snapshot, metrics, refactor_scan (+ their tests)
  rules/       path-scoped coding rules for src/ and tests/
  settings.json
factory/
  specs/       one spec per ticket
  plans/       one phased plan per spec
  adr/         TEMPLATE.md for decisions
  metrics/     runs, findings and reports (written by tools/metrics.mjs)
ADRs.md        the decision log (empty)
examples/      the same layout after real use: spec, plan, Change Map, metrics, ADRs
```

## Install into your repo

Needs Claude Code with workflows enabled, git, Node 18+, and Python 3.10+ (for
`refactor_scan.py`).

1. Copy `.claude/`, `factory/` and `ADRs.md` into the root of your repo.
2. Fill in the parts marked **Template**:
   - `.claude/skills/review-knowledge/SKILL.md`: your stack, guards, data scope,
     migrations, test commands;
   - `.claude/skills/review-knowledge/calibration.md` and `accepted-traps.md`: replace the
     examples with your own as findings come in;
   - `.claude/rules/src.md` and `tests.md`: your conventions and the folders they apply to.
3. Set your test command in `.claude/settings.json` (`FACTORY_TEST_COMMAND`) and in
   `.claude/workflows/factory-build.js` (`testCommand`). The defaults are Python
   (`pytest`, `flake8`, `black`, `isort`); for another stack, change those commands, the
   `lint-file.mjs` hook and the reviewers' "allowed commands" section.
4. Check the tooling itself still passes:

   ```
   node --test .claude/hooks/lib.test.mjs .claude/tools/*.test.mjs
   python -m pytest -q .claude/tools/test_refactor_scan.py
   ```

## Use it

```
/spec-writer                         # turn a rough ticket into factory/specs/<KEY>.md
/factory-plan factory/specs/<KEY>.md # write factory/plans/<KEY>.md (Status: draft)
# read and edit the plan, set Status: approved and Approved: by <you>
/factory-build factory/plans/<KEY>.md --auto-fix
```

Or all in one: `/factory <ticket text>`.

The build ends with a summary per unit: what changed, test and lint results, review
findings and what the fix round did. You read the diff in each `factory/*` worktree and
commit what you accept. Then label the findings:

```
node .claude/tools/metrics.mjs unlabelled
node .claude/tools/metrics.mjs label <id> accepted
node .claude/tools/metrics.mjs report
```

## Examples

[`examples/`](examples/) shows every file the factory writes, for one made-up ticket
("refund an order"): the spec, the plan, the Change Map reviewers read first, the metrics
of three real builds (tokens, minutes, findings, reviewer precision), and the decision log
behind the factory's design. The run numbers are real; names and code are anonymized.

## License

MIT, see [LICENSE](LICENSE).
