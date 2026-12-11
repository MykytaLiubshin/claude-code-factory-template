# Review calibration

Worked candidates with the verdict and the reason. Match this bar: keep what a realistic
input breaks, what leaks data to the wrong caller, or what a test would miss; drop the
rest.

> **Template.** These examples use a made-up orders API. Replace them with real kept and
> dropped findings from your own reviews: five of each is enough to set the bar.

## Kept

**[G5] a write endpoint guarded by the read key.** `POST /orders/{id}/refund` takes
`require_perm("orders:view")`. A refund is a write, so a view-only user can refund any
order. *How found:* matched each endpoint's method and effect against the key it requires.
*Fix:* `require_perm("orders:manage")`, and a test that a view-only caller gets 403.

**[G5] data leak in a list query.** A new `GET /orders` filters by status but ignores the
caller's `account_id`, so any user lists every account's orders. *How:* followed the auth
context from the guard into the query. *Fix:* filter by `ctx.account_id` unless the caller
is an admin; test with two accounts.

**[G4] swallowed upstream failure.** The payment client call sits in
`try/except PaymentError: return None`, so a payment-service outage becomes a 200 with an
empty body. *Fix:* raise and let the error handler map it to 502.

**[G3] guard with no negative test.** The change adds a guard to three routes, but every
test calls them as an admin, so the 403 path never runs. *Fix:* one parametrized test with
a caller missing the key, one row per route.

**[G8] nullable column compared as non-null.** A query orders by a column the model types
non-null but the migration declares `NULL`. The NULL rows sort last and a filter drops
them. *Fix:* handle None; add a NULL row to the test.

## Dropped (and why)

- **A wrapper that leaks driver text.** If every route already does it, the change only
  repeats the pattern; raise it as its own ticket, not a finding on this change.
- **"This query could be slow."** Without a large table or a demonstrably missing index,
  speculative; drop it.
- **A formatter would reformat a new file.** Formatting is tooling's job; mention it as a
  note at most, never a finding.
- **A health endpoint returns 200 when a dependency is down.** Deliberate when the design
  says the status page must never 5xx. A reading of the design, not a bug.
- **An old token "might" be rejected after a deploy.** Checked: the new claim defaults to
  the column default, so live sessions survive. Verified, not a bug.

## Comparing two implementations of one ticket

When asked which of two builds is better, compare per acceptance criterion and per known
trap (missing guard, data scope, migration present, external-failure mapping, test
coverage of the 403 and scope paths, consistency, size), in a table. Recommend one, and
list the fixes it still needs.
