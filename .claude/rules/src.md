---
paths:
  - "app/**"
---

# app/ (source code)

> **Template.** Path-scoped rules: Claude Code loads this file only when it works on files
> under the `paths` above. Replace the example below with your repo's conventions.

- Source root is `app/` (entry `app/main.py`). Routes stay thin: validate input, call a
  service, map errors.
- Every protected route uses a guard from `app/api/deps.py`. Permissions come from a
  trusted source on every request, never from a claim the client controls.
- DB access and multi-step flows live in services under `app/services/`. Each external
  service has exactly one client module; nothing else calls it.
- Request and response models live in `app/schemas/`, ORM models in `app/models/`.
  Tunables live in `app/core/config.py`, not module-level constants.
- A schema or model change ships with its migration in the same change.
- A new or changed endpoint updates the API docs: fields, status codes, required
  permission.
- Style: black and isort `--profile black`, flake8 with the repo config. Use concrete
  types, not `Any`, where one exists.
- Secrets never go into code or logs.
