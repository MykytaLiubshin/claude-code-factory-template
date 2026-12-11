# Architecture decisions (example)

> Example decision log. These are real decisions about how this factory itself is built,
> taken while running it on a production web app, with project names removed. They show
> the shape `/adr-writer` produces and why the factory works the way it does. Numbers
> come from measured runs.

## ADR-0001: Spec first, numbered Given/When/Then criteria, one approval gate

Status: Accepted
Supersedes: none
Superseded-by: none
Date: 2026-11-26

### Context

Early work ran through personal prompts that wrote nothing into the repo, so reviewers had
no fixed list of criteria to check a change against.

### Decision

- Acceptance criteria are numbered AC1, AC2, … and written as Given / When / Then.
  Unnumbered ticket criteria get numbers; their wording is kept.
- One human gate: approving the plan also approves the spec on its `Spec:` line.
- Specs live in `factory/specs/<KEY>.md`, plans in `factory/plans/<KEY>.md`
  (`Status: draft`, then `approved`).

### Alternatives

- Separate spec and plan approvals: one more gate, and the plan approval already covers
  the spec it points at.

### Consequences

Reviewers, QA and the refactorer can cite AC numbers. A criterion number never changes once
a plan uses it.

## ADR-0002: A refactor stage runs before review

Status: Accepted
Supersedes: none
Superseded-by: none
Date: 2026-11-26

### Context

Reviewers, agent and human, spent their time working out what each part of a change was
for and reading code that didn't need to be there. In a trial, after reading a Change Map
the reviewer found a medium issue it had missed without one.

### Decision

- `factory-build` runs the `refactorer` on every unit, between build and review. It removes
  leftovers and copies without changing behaviour and writes a Change Map: what to read
  first, which criterion each part serves, the risk spots, and its own edits.
- Reviewers read the map first, then judge the code, not the map.
- If the refactorer fails, the unit is reviewed as built. `--no-refactor` skips it.

### Alternatives

- On demand only: the map is useful on every change, and an opt-out exists.
- A map-only step: the refactor and the map come from the same reading of the change.

### Consequences

Every review starts from a map of purpose and risk. One more agent per unit costs tokens
and time; use `--no-refactor` on small changes.

## ADR-0003: Copies are caught at build time, files get a budget, every run is measured

Status: Accepted
Supersedes: none
Superseded-by: none
Date: 2026-11-27

### Context

Three builds of the same plan at different refactor levels showed: two separate builds
rewrote the same existing helpers; one service module ended at 500–640 lines against a
300-line limit at every level, and nothing inside a feature build may split it; and cost
per stage and reviewer precision could only be worked out by hand.

### Decision

- The implementer runs the refactor scan before it reports, and settles every reuse hit,
  copied block and unused name.
- The planner sets a file budget in every plan (`| file | job | reuses | max lines |`); any
  split is decided there.
- `metrics.mjs` records every run (size, refactor result, findings before and after the fix
  round, tokens and minutes per stage) and every finding, and writes a report with reviewer
  precision once a human labels findings.

### Alternatives

- Leave copies to the refactorer: the costlier place to fix them, and it mostly didn't.
- Split big modules in the refactorer: a module move stays out of feature builds.

### Consequences

Copies are prevented where they are made, and file size is planned, not discovered. Every
run leaves comparable numbers. Precision needs a human to label findings.

## ADR-0004: Accepted findings become traps, medium findings start the fix round, a security pass runs next to review

Status: Accepted
Supersedes: none
Superseded-by: none
Date: 2026-11-30

### Context

The same three builds showed: reviews said `ready` with medium bugs listed in 4 of 6
reviews, so no fix round ran; on nearly the same code one review missed both high-severity
secret bugs that the other two caught; and the same accepted findings came back in every
build, because only the reviewer ever saw them.

### Decision

- A high or medium finding a human accepts, whose lesson outlives its ticket, becomes a
  numbered trap in `accepted-traps.md`. The spec writer, planner and implementer all use it.
- With `autoFix`, the fix round runs on any finding of medium or worse, or one that touches
  a guard, a data-scope filter, secret masking, an audit payload or an API shape, whatever
  the reviewer's `ready` says.
- A narrow `security-reviewer` (fixed checklist plus traps, a cheaper model, at most 25
  turns) runs at the same time as the main review.

### Alternatives

- Run the full review twice: a second full review costs about 120k–170k tokens, and a copy
  of the same reviewer repeats the same blind spots.
- Trust the reviewer's `ready`: it was wrong in 4 of 6 reviews.
- Fix low findings too: a fix round cost 265k–405k tokens; low findings are cheaper by hand.

### Consequences

Medium bugs that a "ready" review used to skip get fixed, and security spots get two
separate looks. More builds pay for a fix round.

## ADR-0005: Cheaper runs: tool lists, a review pack, a re-check after fixes, short output, reuse at plan time

Status: Accepted
Supersedes: none
Superseded-by: none
Date: 2026-11-30

### Context

One epic (two repos) cost about $16 at API list prices: implementation 46%, review and
re-review 36%, the fix round 12%, refactoring 5%. 40% of it was agents re-reading their own
context. An agent without a tool list started at about 56–60k tokens instead of about 10k;
a reviewer took 37 turns reading files one by one; the re-review after a fix cost as much
as the first review.

### Decision

1. Every factory agent has a tool list.
2. Reviewers read the whole change through `review-pack.mjs`: criteria, Change Map, then
   every changed file with line numbers and changed lines marked, in a few parts.
3. After a fix round, reviewers re-check each earlier finding and read only the fix
   patches, on a cheaper model, instead of a second full review.
4. Short output: quiet test commands, and `read-guard.mjs` refuses reading a huge saved
   output whole.
5. The planner lists reusable code (`refactor_scan.py --index`) before the build, so the
   file budget names what each module reuses.
6. Cases that differ only in data go in one parametrized test.

### Alternatives

- Cheaper models everywhere: too few labelled findings yet to see a loss of quality.
- A longer prompt cache: cache writes would cost more, and no cache expired in measured runs.
- Headless runs without hooks: they drop the commit block.

### Consequences

A review reads the change in two or three turns instead of 37, and a fix-round check costs
a fraction of a full review. A re-check can miss what a second full review might have found
by chance; a full second look stays available on request.

## ADR-0006: Refunds never pass the order total

Status: Accepted
Supersedes: none
Superseded-by: none
Date: 2026-11-27

> The one product decision here, made for the example ticket PROJ-101.

### Context

Refunds were done by hand and twice exceeded the order total. The payment provider does
not stop this on its side.

### Decision

The service refuses any refund whose amount, added to the refunds already stored for the
order, passes the order total. It answers 409 and calls nothing.

### Alternatives

- Let the provider reject it: it doesn't, so money would leave.
- Allow only full refunds: support needs partial ones for damaged items.

### Consequences

Every refund path goes through `create_refund`; no other code writes to `refunds`.
