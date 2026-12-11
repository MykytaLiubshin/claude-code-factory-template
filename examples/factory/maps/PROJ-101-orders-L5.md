# Change Map: PROJ-101, unit orders-L5

> Example Change Map, as the `refactorer` writes it in the unit's worktree before review.
> Both reviewers read it first. Made-up code, real shape.

## Read first

1. `app/services/refunds.py` — all the refund rules (balance, provider call, audit).
2. `app/api/refunds.py` — the route: guard, scope, error mapping.
3. `tests/test_refunds_api.py` — AC1–AC4 end to end.

## What serves what

| Criterion | Path (route → guard → service → schema → DB or external service) | Files:lines | Tests |
|---|---|---|---|
| AC1 full/partial refund | `POST /orders/{id}/refunds` → `require_perm("orders:manage")` → `create_refund` → `RefundOut` → `refunds` | `app/api/refunds.py:18-41`, `app/services/refunds.py:40-96` | `test_refund_partial`, `test_refund_full` |
| AC2 over the balance → 409 | `create_refund` balance check → `RefundTooLarge` → 409 | `app/services/refunds.py:60-74`, `app/api/errors.py:31` | `test_refund_over_balance_409` |
| AC3 view-only → 403 | the guard | `app/api/refunds.py:18` | `test_refund_needs_manage[view]` |
| AC4 other account → 404 | order lookup filtered by `ctx.account_id` | `app/services/refunds.py:52-58` | `test_refund_other_account_404` |
| AC5 provider down → 502 | `payments_client.refund` → `PaymentError` → 502 | `app/services/payments_client.py:30-48`, `app/api/errors.py:35` | `test_refund_provider_down_502` |
| AC6 audit entry | `audit.record("order.refund", …)` after the provider says yes | `app/services/refunds.py:88-96` | `test_refund_writes_audit_entry` |

Error path: `RefundTooLarge` → 409, `OrderNotFound` → 404, `PaymentError` / `PaymentTimeout` → 502.

## Risk spots (look here)

- `app/services/refunds.py:52` — data-scope filter: the order lookup must use the caller's account.
- `app/services/refunds.py:66` — balance check and insert: must be one transaction.
- `app/services/payments_client.py:41` — logging of provider errors: the body can echo the API key.
- `app/services/refunds.py:88` — audit: only after the provider succeeds (trap T6).

## Decisions

| Item | Source | Action | Why |
|---|---|---|---|
| `_money()` repeats `app/core/money.to_cents` | scan: reuse | reused `to_cents` | same input and output |
| unused import `datetime` in `app/api/refunds.py` | scan: unused | removed | — |
| `_balance()` and `remaining()` look alike | scan: copy | leave | `remaining()` also counts pending refunds; the inputs differ |

## Refactor edits

2 edits, kept in `factory/maps/PROJ-101-orders-L5-refactor.patch`. Tests before and after:
`48 passed`. Lint before and after: 0 problems.
