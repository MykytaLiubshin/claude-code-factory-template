# Architecture decisions

One file, one section per decision, newest last. Write new ones with `/adr-writer`.
A recorded ADR changes only in its `Status` and `Superseded-by` lines; to change a
decision, write a new ADR that supersedes it. The section format is in
`factory/adr/TEMPLATE.md`.

## ADR-0001: Refunds never pass the order total

Status: Proposed
Supersedes: none
Superseded-by: none
Date: 2026-01-01

> Example ADR. Made-up content showing the shape `/adr-writer` produces.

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
