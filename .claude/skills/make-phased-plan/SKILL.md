---
name: make-phased-plan
description: >-
  Produce a phased implementation plan for a task — planning only, never code.
  Use this whenever the user asks to "make a phased plan", "plan this in phases",
  "phased plan", "break this into phases/stages", or wants an implementation plan
  laid out as ordered, independently-runnable phases before any building starts —
  even if they don't use those exact words. Accepts an optional Option argument
  naming which solution approach to plan around (e.g. "Option B", "the Redis
  approach"); when it is given, skip proposing approaches and build the plan
  around that option. Do NOT write code, edit files, run scripts, or commit while
  using this skill — the output is a planning artifact that ends by waiting for
  "build phase N". The one exception: in a repository with a factory, the plan
  shown in chat is also saved as factory/plans/<KEY>.md.
argument-hint: "[Option — which solution approach to plan around]"
---

# Make a Phased Plan

Produce a phased plan for the task. A phased plan is a **planning artifact, not a
build**: you write the plan and **stop**. Do not edit files, run scripts, install
anything, or commit. Building happens only after the user explicitly says
*"build phase N"* (e.g. "build phases 1–3"). The one exception to "no files" is
saving the plan in a repository with a factory; see
[Factory repositories: save the plan](#factory-repositories-save-the-plan).

## Using the `Option` argument

The invocation may include an **Option** argument — everything passed after the
skill name (e.g. `Option B`, `B`, `the queue-based approach`).

- **Option given** → it is the locked approach. **Skip** proposing approaches and
  do not re-litigate the choice. Plan around that option only.
  - If the option refers to approaches you already listed earlier in the
    conversation, use that one.
  - If it names something not yet enumerated, restate in **one line** what you
    understand that option to be, then plan around it. Only ask a question if the
    option is genuinely ambiguous and you can't plan without resolving it.
- **No Option given** → follow "Lock the approach first" below (propose, recommend,
  wait).

## The rules

### 1. Lock the approach first (only when no Option was supplied)
- For a non-trivial task, propose **2–3 approaches**, one-line trade-off each,
  **recommend one**, then **wait** for the user to pick. Don't start phasing until
  they choose.
- For a trivial/unambiguous task, skip the menu and plan the single obvious path.
- State assumptions explicitly. If a requirement is genuinely unclear, ask **one**
  focused question instead of guessing.

### 2. State the target up front
Before the phases, give:
- **Goal** — the end state in 1–2 lines.
- **Done =** — acceptance criteria (how we know it's complete).
- **Scope out** — what's deliberately excluded, so it isn't silently added later.

### 3. Phase design
- Each phase is **self-contained and stoppable**: runnable on its own, leaving the
  system in a **working, non-broken** state (it compiles / passes) so the user can
  pause between phases.
- Keep each phase **reviewable-sized** — one coherent change, not a mega-step.
- **Number** the phases.

### 4. Ordering
Order by dependency, then by risk:
1. Foundations (schema, data/seed, config, permissions, types, interfaces)
2. Core logic
3. Wiring / endpoints / UI
4. Tests
5. Validation / cleanup

Prefer the **lowest-risk, most-reversible** steps early.

### 5. Each phase names three things
- **Goal** — one line.
- **Files** — the exact files/areas it touches (paths).
- **Verify** — how to confirm it works, using the repo's own fast check (type-check,
  lint, import/compile, build, or targeted tests). Discover these from the repo
  (package.json scripts, Makefile, CI config) rather than inventing commands.

### 6. Scope discipline
- Stay inside the chosen option and the task's constraints. **No scope creep.**
- Don't plan dropped or out-of-scope features.
- If you find an **acceptance-criteria gap**, a blocker, or a decision that's needed,
  **flag it** as its own note — don't silently fill it or quietly skip it.

### 7. Verification cadence
List the *right* check per phase, but don't assume the user wants linters/formatters
run automatically after every edit — that's **on request**.

### 8. Safety
- Make data/infra steps **idempotent** and reversible.
- Keep **blast radius** contained; note **rollback** where a phase is risky.
- Call out anything outward-facing or hard to undo, so the user can confirm before
  that phase runs.

### 9. Output style
Terse. Numbered phases, ~one line of intent each. No filler, no restating the task
back at length, no trailing "want me to…?" offers.

## Output template

```
Approach: <the locked Option, in one line>   # omit if you're still proposing approaches

Goal: <end state in 1–2 lines>
Done =: <acceptance criteria>
Scope out: <explicit exclusions>

Phase 1 — <title>: <what changes>. Files: <paths>. Verify: <check>.
Phase 2 — <title>: <what changes>. Files: <paths>. Verify: <check>.
Phase 3 — …
```

Then **stop** and wait for *"build phase N"*.

## Factory repositories: save the plan

In a repository with a factory, the plan is also saved as a file. In any other
repository, skip this section and write nothing.

**Which repository.** Use the repository named earlier in this conversation (the
user's own words, or the argument of an analysis command). If none was named, use
the top of the git repository you are working in (`git rev-parse --show-toplevel`);
in a parent folder that holds several repositories and is not one itself, go by the
paths the plan touches. If you still can't tell which repository it is, write
nothing. The repository has a factory when `<root>/.claude/skills/factory/SKILL.md`
exists.

**Which key.** `<KEY>` is the ticket key the plan is for: the key of a ticket analyzed earlier in this conversation, or one the
user names. Without a key, use a short name for the task in lowercase words
joined by dashes (for example `rate-limit-api`), as `/factory` does.

**When you show the plan.** Each time you show a phased plan (the first one and
any revised one), write `<root>/factory/plans/<KEY>.md`: the header below, a
blank line, then the plan exactly as you showed it in chat. Create the folders if
needed, and replace an older file with the same name. With two repositories,
write the same file in each.

```
# Plan: <ticket title>

Spec: factory/specs/<KEY>.md
Status: draft
```

- Write the `Spec:` line even if that spec file does not exist yet.
- A menu of approaches is not a plan: write nothing until the phased plan itself
  is shown.
- The chat output stays exactly as it is without a factory: the same format, the
  same closing line or question. Don't add a line about the file.
- Showing the plan again only to tick bullets from ⬜ to ✅ as work gets done is
  not a revision: tick the same bullets in the file and keep its header, approval
  included, as it is.

**When the user approves.** Once the user approves the plan, or says
*"build phase N"* (or "build phases 1–3"), edit only the header of that file,
before any building starts: change `Status: draft` to `Status: approved` and add
this line right under it:

```
Approved: at intake by <git config user.name>
```

Read the name with `git -C <root> config user.name`; if it is empty, write
`unknown`. Answering questions, asking for changes, or your own recommendation
are not approval. Approving the plan does not start a build: building still
waits for *"build phase N"*. A plan revised after approval goes back to
`Status: draft` and needs approving again. If the header already says
`Status: approved`, leave it as it is.

## Worked example

Invoked as: `make-phased-plan Option B (in-memory limiter)`

```
Approach: Option B — single-instance in-memory fixed-window rate limiter.

Goal: Add rate-limiting to the public API.
Done =: >N req/min per IP returns 429; limit is configurable; covered by tests.
Scope out: distributed/multi-node limiting (single instance only for now).

Phase 1 — Config: add RATE_LIMIT_* settings + defaults. Files: config module. Verify: app boots / import check.
Phase 2 — Middleware: in-memory fixed-window limiter. Files: middleware + app wiring. Verify: curl burst → 429.
Phase 3 — Tests: under-limit, over-limit, window reset. Files: tests/. Verify: test runner.
Phase 4 — Validation: lint + type-check changed files. Verify: repo's lint/type scripts.
```

## Style reference — a well-styled, readable plan

Use this as the model for layout and readability on larger, multi-step plans: a
one-line target, a status legend (✅ done · ⬜ to-do), phases with checklist bullets,
exact names/paths in backticks, copy-pasteable commands in code blocks, numbered
sub-steps where order matters, and a single "Next concrete action" at the end.

````
Orders API — refunds: phased plan
Target: admins can refund an order in full or in part from the API, with an audit entry, behind the `orders:manage` permission. Status marked ✅ done · ⬜ to-do.

Phase 0 — Decisions (locked)

* ✅ Partial refunds allowed; the sum of refunds can never pass the order total.
* ✅ Refunds go through the payment client only (`app/services/payments_client.py`).
* ⬜ Confirm the payment provider's sandbox key is in the test settings.

Phase 1 — Schema

* ⬜ New table `refunds` (`id`, `order_id`, `amount`, `reason`, `created_by`, `created_at`) and its migration.
* ⬜ Verify: the migration applies twice without error:

```
python -m alembic upgrade head
python -m alembic downgrade -1 && python -m alembic upgrade head
```

Phase 2 — Service

* ⬜ `app/services/refunds.py`: `create_refund(order, amount, reason, actor)` checks the remaining balance, calls the payment client, writes the row and the audit entry in one transaction.
* ⬜ Verify: `python -m pytest -q tests/test_refunds_service.py`.

Phase 3 — Endpoint

* ⬜ `POST /orders/{id}/refunds` guarded by `require_perm("orders:manage")`; 409 when the amount passes the balance; 502 when the provider fails.
* ⬜ Verify: `python -m pytest -q tests/test_refunds_api.py` (includes a view-only caller getting 403).

Phase 4 — Validation

1. ⬜ Full suite: `python -m pytest -q tests`.
2. ⬜ Lint: `python -m flake8 app tests`.
3. ⬜ API docs updated with the new endpoint, its fields and status codes.

Next concrete action: write the Phase 1 migration.
````
