---
name: review-knowledge
description: Project facts and known traps a reviewer needs to judge a change - the permission boundary, data scoping, external-service boundaries, how the schema is migrated, and tooling quirks. Loaded by reviewer; also useful to planners. FILL THIS IN for your repo.
user-invocable: false
---

# Review knowledge

> **Template.** Replace every `<...>` with facts from your repo. Keep it short and
> concrete: file paths, function names, the one rule per area. The reviewer reads this
> on every run, so every line costs tokens; delete what you don't need.

Facts about this project. When code and this file disagree, the code wins; report the
drift. `calibration.md` holds worked review examples. `accepted-traps.md` lists lessons
from accepted findings; check every trap that applies to the change, at no less than its
original severity.

## The factory around the review

- Tooling lives in `.claude/`; artifacts in `factory/`: `specs/<KEY>.md` (the ticket plus
  `## Intake decisions`), `plans/<KEY>.md` (`Status: approved`, `Scope out:`),
  `metrics/findings.jsonl` (one reviewer finding per line, later labelled `accepted` or
  `dismissed` by a human). Architecture decisions live in `ADRs.md` at the repo root (see
  `adr-context`); `factory/adr/TEMPLATE.md` holds the section format.
- Only the human commits. Factory units leave their changes uncommitted in a worktree on a
  `factory/<plan>-<unit>` branch; a hook blocks `git commit`, `push`, `merge` and similar
  for agents.

## Stack and layout

- Language, framework, database: `<e.g. Python 3.12, FastAPI, pydantic v2, SQLAlchemy, PostgreSQL>`.
- Source root: `<app/>`. Entry point: `<app/main.py>`.
- Routes: `<app/api/>`, thin (validate, call a service, map errors).
- Services: `<app/services/>`. Schemas: `<app/schemas/>`. Models: `<app/models/>`.
- Settings: `<app/core/config.py>`. Tunables live there, never as module constants.

## The permission boundary

- Where identity comes from: `<e.g. a JWT with only the user id; roles loaded from the DB per request>`.
- The guards: `<e.g. require_perm("key") in app/api/deps.py>`. Every protected route uses one.
- Permission keys in use: `<list>`. Which ones are "elevated": `<list>`.
- Data scope: `<e.g. every query filters by account_id from the auth context; admins see all>`.
  An empty scope must never mean "see everything".

## External boundaries

- `<Service name>`: called only through `<app/services/x_client.py>`; its errors map to
  HTTP as `<503 / 502 / 400 / 404 / 409>`. Don't build calls to it elsewhere.

## Database and migrations

- `<How schema changes ship: e.g. Alembic revisions / hand-written idempotent SQL in migrations/NNNN_*.sql>`.
- The ORM builds nothing in production: a model change without its migration is G6.

## Tests

- Command: `<python -m pytest -q tests>`. What CI runs: `<command>`.
- Fakes and fixtures: `<tests/conftest.py, tests/fakes.py>`. No real DB or network in tests.
- A new guard needs a negative case (a caller without the key gets 403) and a data-scope
  case (another account's rows stay hidden).

## Tooling quirks

- Lint and format: `<e.g. flake8 with .flake8, black + isort at line length 100>`.
- `<Anything a reviewer would otherwise get wrong, e.g. which tools are not in CI>`.
