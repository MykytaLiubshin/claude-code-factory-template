# Accepted traps

Lessons from reviewer findings a human accepted (`factory/metrics/findings.jsonl`, label
`accepted`). Each trap names the finding ids it came from. They recur, so:

- **Spec writer:** copy every trap that touches the feature into the spec as a Given / When /
  Then acceptance criterion.
- **Planner:** list the traps that apply under the plan's risks, each with the test that
  proves it.
- **Implementer:** read this before coding; an applicable trap is a requirement.
- **Reviewer:** check each applicable trap; a broken one is at least its original severity.
- **Security reviewer** (`security-reviewer`, every factory build): checks every trap that
  touches the change, next to its own checklist.

Add a trap when a high or medium finding is accepted and the lesson outlives the ticket
(`node .claude/tools/metrics.mjs traps-todo` lists the accepted ones not yet named here).

> **Template.** The traps below are generic examples of the kind of lesson that belongs
> here. Replace them with your own as findings get accepted.

## Secrets

- **T1 — Use the shared masker, never a local one.** Every value a client sees of a record
  that holds secrets goes through the one shared masking helper. A local copy drifts and
  leaks the next field someone adds. (example, high)
- **T2 — A masked value sent back keeps the stored secret.** On update, a field that still
  holds the mask restores the stored value, and only for the same host and scheme: a stored
  secret never follows a record to a new URL. (example, high)
- **T3 — Redact what you relay.** Upstream error text and audit payloads pass through the
  redaction helper before they are returned or stored. (example, medium)

## Access

- **T4 — An empty scope is not "everything".** A branch that receives no account or owner
  id rejects the request; it never falls through to the unscoped query. (example, high)
- **T5 — A list the server replaces whole keeps what the caller can't see.** On update of a
  replace-all list, entries outside the caller's scope are kept, not silently dropped.
  (example, medium)

## Hygiene

- **T6 — Every write route is audited.** New write routes record an audit entry with the
  right action name. (example, medium)
- **T7 — No unrelated migration in a feature change.** A migration ships with the feature
  that needs it, in its own file. (example, low)
