---
paths:
  - "tests/**"
---

# tests/

> **Template.** Replace the example below with your repo's test conventions.

- Suite: `tests/test_*.py`, run with `python -m pytest -q tests`.
- `tests/conftest.py` sets the environment the app needs at import time; no real DB or
  network. Use the framework's test client, fake services, or dependency overrides.
- Every new or changed code path needs a test that would fail without the change (review
  goal G3). A new permission guard needs a negative case (a caller missing the key gets
  403) and, where it applies, a data-scope case (another account's rows stay hidden).
- Prefer `MagicMock(spec=TheService)` over a bare `MagicMock()`, so a renamed or missing
  method is caught. Watch for a dependency override that bypasses the very guard the
  change adds.
- **Cases that differ only in their data go in one `@pytest.mark.parametrize` test**, not
  in copied test functions: one test per behaviour, one row per case.
