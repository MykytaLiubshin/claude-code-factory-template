# PROJ-101 — Refund an order

> Example spec. Made-up content showing the shape `/spec-writer` produces.

## Description

### Context

Support staff refund orders by editing the database by hand. That leaves no audit trail
and has twice refunded more than the order total.

### Scope

An API endpoint that refunds an order in full or in part, through the payment provider,
with an audit entry.

## Acceptance criteria

- [ ] AC1 — Given an order of 100.00 with no refunds, when a user with `orders:manage`
  refunds 40.00, then the provider is charged back 40.00, a refund row is stored, and
  the answer is 201 with the remaining balance 60.00.
- [ ] AC2 — Given an order with 60.00 left to refund, when a refund of 70.00 is
  requested, then the answer is 409 and nothing is sent to the provider.
- [ ] AC3 — Given a user with only `orders:view`, when they request a refund, then the
  answer is 403.
- [ ] AC4 — Given a user of another account, when they request a refund of an order
  that is not theirs, then the answer is 404 and nothing is stored.
- [ ] AC5 — Given the payment provider is down, when a refund is requested, then the
  answer is 502 and no refund row is stored.
- [ ] AC6 — Given a refund succeeds, then an audit entry `order.refund` records who,
  which order, the amount and the reason (trap T6).

## Out of scope

- Refunds from the web app (a separate ticket).
- Refunding shipping fees separately.

## Irreversible decisions

- New table `refunds` (a migration).
- New public endpoint `POST /orders/{id}/refunds`.

## Intake decisions

- Partial refunds: yes.
- Review findings: fix automatically, one round.
