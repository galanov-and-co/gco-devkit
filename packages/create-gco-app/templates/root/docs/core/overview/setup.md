---
description: "Setup system architecture — facet-owned scripts, coordinator model, state management, and template guards"
---
# Setup Overview

**Last Updated:** 2026-03-31
**How-To:** [Setup How-To](../how-to/setup.md)

---

Setup scripts replace template defaults (names, URLs, tokens, config values) with project-specific values when
bootstrapping a new project from this template.

## Architecture

Facet-owned scripts with a thin root coordinator.

Each facet owns its complete setup scripts — extractable to a standalone repo without changes:

```
<facet>/scripts/setup/<facet>-init.ts             # Interactive bootstrapping
<facet>/scripts/setup/<facet>-readiness-check.ts  # Validates template values replaced
```

Root coordinator discovers and spawns facet scripts as subprocesses:

```
utils/setup/coordinator.ts            # setup:apply — spawns init scripts
utils/setup/readiness-coordinator.ts  # setup:check — spawns readiness checks
utils/setup/facets.ts                 # Shared facet registry (single source of truth)
```

The coordinator contains no facet-specific logic. All business logic lives in facet scripts.

The active facets are:

- `root` (`utils/setup/root-init.ts`, `utils/setup/root-readiness-check.ts`)
- `frontend` (`frontend/scripts/setup/frontend-init.ts`, `frontend/scripts/setup/frontend-readiness-check.ts`)
- `backend` (`backend/api/scripts/setup/backend-init.ts`, `backend/api/scripts/setup/backend-readiness-check.ts`)
- `workers` (`cloudflare/workers/scripts/setup/workers-init.ts`, `cloudflare/workers/scripts/setup/workers-readiness-check.ts`)

Before running facet init scripts, the coordinator collects shared values once and forwards them via `SETUP_*` env vars.

---

## Exit Code Convention

Facet scripts must use these exit codes:

| Code | Meaning                           | Coordinator treatment      |
|------|-----------------------------------|----------------------------|
| 0    | Pass                              | PASS                       |
| 1    | Failure                           | FAIL — coordinator exits 1 |
| 2    | Skip (template defaults detected) | SKIP — non-failure         |

Exit code 2 allows the template repo itself to pass CI readiness checks without requiring setup.

---

## Template Guards

Readiness scripts detect when ALL values are still template defaults and exit 2 (skip) instead of failing.

Init scripts detect prior setup and warn — require `--force` to re-apply.

This serves two purposes:

- Template repo passes CI without setup
- Downstream projects that only use a subset of facets are not blocked by unconfigured facets

---

## Workers: Database Name and ID Handling

The workers init script (`workers-init.ts`) handles D1 database configuration and route domains:

| File | What changes |
|------|-------------|
| `cloudflare/workers/api/wrangler.toml` | Worker names + database names + route domains |
| `cloudflare/d1/main/wrangler.toml` | Database names only |

**Database name renaming**: Uses `replaceAll("main-db", "{worker-name}-main-db")`. A single pass catches all three
environment variants (`main-db`, `main-db-staging`, `main-db-production`) via substring matching.

**Database IDs are NOT replaced** by the init script. After running init, create actual D1 databases with
`wrangler d1 create` and replace the `placeholder-replace-with-*` values manually.

The readiness check (`workers-readiness-check.ts`) validates:

- No `placeholder-replace-with-` strings remain in either wrangler.toml
- No template database names (`"main-db"`, `"main-db-staging"`, `"main-db-production"`) remain as exact
  `database_name` values
- Template skip (exit 2) triggers only when ALL values are template defaults (worker names AND database names AND
  database IDs)

When `cloudflare/d1/main/wrangler.toml` is missing, both scripts skip D1-related operations gracefully.

---

## State Management

Setup state is persisted in `utils/setup/.bootstrap/` (git-ignored) when running via the monorepo coordinator.
Standalone facet execution can fall back to `<facet>/.bootstrap/`.

**Facet-level state** (`utils/setup/.bootstrap/<facet>-state.json`):

```json
{
  "lastInputs": {
    "packageName": "workers-my-api"
  },
  "updatedAt": "2026-02-12T00:00:00.000Z"
}
```

Re-running init reuses `lastInputs` as defaults — enabling idempotent updates.

**Coordinator state** (`utils/setup/.bootstrap/coordinator-state.json`):

```json
{
  "configuredFacets": [
    "root",
    "frontend",
    "backend",
    "workers"
  ],
  "updatedAt": "2026-02-12T00:00:00.000Z"
}
```

The readiness coordinator uses `configuredFacets` to determine which facets to check when no `--facet` flag is given.

**Root facet state** (`utils/setup/.bootstrap/root-state.json`) is stored separately to avoid schema collisions with coordinator state.
