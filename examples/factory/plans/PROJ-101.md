# PROJ-101 — Refund an order: phased plan

Spec: factory/specs/PROJ-101.md
Status: draft

Target: an admin-only refund endpoint that charges back through the payment client and audits every refund, meeting AC1–AC6 of the spec. Status marked ✅ done · ⬜ to-do.

Phase 0 — Decisions & prerequisites (locked)

* ✅ Approach: one service function in one transaction; the route stays thin.
* ✅ Partial refunds allowed; the sum of refunds never passes the order total (ADR-0006).
* ✅ Out of scope: web app UI, separate shipping refunds.

Phase 1 — Schema (AC1)

* ⬜ Table `refunds` and its migration. Files: `app/models/refund.py`, `migrations/0007_refunds.sql`.
* ⬜ Verify:

```
python -m pytest -q tests/test_models.py
```

Phase 2 — Service (AC1, AC2, AC5, AC6)

* ⬜ `create_refund` checks the balance, calls `payments_client.refund`, stores the row and the audit entry. Files: `app/services/refunds.py`.
* ⬜ Verify:

```
python -m pytest -q tests/test_refunds_service.py
```

Phase 3 — Endpoint (AC1–AC4)

* ⬜ `POST /orders/{id}/refunds` with `require_perm("orders:manage")`, scoped to the caller's account. Files: `app/api/refunds.py`, `app/schemas/refund.py`.
* ⬜ Verify:

```
python -m pytest -q tests/test_refunds_api.py
```

## File budget

| file | job | reuses | max lines |
|---|---|---|---|
| `app/services/refunds.py` | refund rules and the provider call | `payments_client`, `audit.record` | 150 |
| `app/api/refunds.py` | the route | `require_perm`, `AccessScope` | 80 |
| `app/schemas/refund.py` | request and response models | none | 60 |

## Traps

* T6 (every write route is audited): Phase 2, `test_refund_writes_audit_entry`.
* T4 (an empty scope is not everything): Phase 3, `test_refund_other_account_404`.

Risks

* ⬜ The provider call and the DB write must not disagree: write the row only after the provider says yes.

Next concrete action: approve the plan and run `/factory-build factory/plans/PROJ-101.md`, or narrow Phase 3 first. Which?
