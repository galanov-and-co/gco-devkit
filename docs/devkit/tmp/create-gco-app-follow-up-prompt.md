# Follow-Up: create-gco-app — Remaining Issues

## Context

`tools/create-gco-app` in the `gco-devkit` repo recently completed a major refactor
("schema-separated DB resources", implemented across 8 phases). The implementation is complete
and 168 tests pass. This document captures the remaining issues to fix in a new session.

**Spec for context:** `docs/tmp/schema-separated-db-resources.md`

---

## Issue 1 — Fail fast when scaffold target already exists on disk

**File:** `tools/create-gco-app/src/add.ts`

Currently `addComponent`, `addDatabase`, and `addSchema` only check the manifest for
duplicates — they never check the filesystem. If the target directory already exists on disk
(from a partial run, manual creation, or version-controlled scaffold), files are silently
overwritten.

**Required behavior:** Before scaffolding, check if the target path exists on disk and throw
with a clear message if so.

- `addComponent`: check `existsSync(path.join(projectRoot, componentPath))`
- `addDatabase`: check `existsSync(path.join(projectRoot, dbPath))`
- `addSchema`: check `existsSync(path.join(projectRoot, db.path, schemaName))`

Error message format (consistent with the manifest-duplicate errors):
```
Component "worker/notifications" already exists on disk at edge/workers/notifications
Database "d1/main" already exists on disk at edge/d1/main
Schema "users" already exists on disk at edge/d1/main/users
```

Add integration tests for each case in `src/add.integration.test.ts`.

---

## Issue 3 — Compose `depends_on` not updated when DB added after worker

**File:** `tools/create-gco-app/src/scaffold/project-files/compose.ts`

**Current behavior:**
- When a worker is added via `add worker`, `updateCompose` scans existing `d1-migrate-*`
  services and wires `depends_on`. This works correctly in `createProject` because databases
  are scaffolded before components (see `src/create.ts` — `databaseEntries` loop runs before
  `componentEntries`).
- When `add database d1 <name>` is run standalone **after** a worker already exists in
  compose, the new `d1-migrate-<name>` service is added but existing worker services'
  `depends_on` are **not updated**.

**Proposed fix — "migrate-barrier" service:**

Introduce a lightweight barrier service `migrate-ready` that aggregates all migration
`depends_on`, and have workers/go services depend only on `migrate-ready`. When a new DB is
added, only `migrate-ready.depends_on` needs updating — not every worker.

Barrier service structure:
```yaml
migrate-ready:
  image: busybox
  command: echo "all migrations complete"
  depends_on:
    d1-migrate-main: { condition: service_completed_successfully }
    postgres-migrate-core: { condition: service_completed_successfully }
```

Worker/Go services then have:
```yaml
my-worker:
  depends_on:
    migrate-ready: { condition: service_completed_successfully }
```

**Changes required:**
- `buildWorkerService` in compose.ts: always depend on `migrate-ready` (not individual
  `d1-migrate-*` services)
- `buildBackendService` in compose.ts: always depend on `migrate-ready` (not `postgres` directly)
- Add `buildMigrateBarrierService(migrationServiceNames: string[])` builder
- `updateCompose` for worker/go cases: ensure `migrate-ready` service exists, add to its `depends_on` as needed
- `updateComposeForDatabase`: add the new migrate service to `migrate-ready.depends_on`;
  create `migrate-ready` if it doesn't exist yet
- Only add `migrate-ready` to compose when at least one migration service exists

**Decision:** `migrate-ready` is only added when the first migration service is added
(`updateComposeForDatabase` creates it on first call). Projects with no databases (frontend-only,
worker with no D1, etc.) do not get a `migrate-ready` service. This applies to all future DB
types as well.

**Tests to add/update:**
- `add database d1` after `add worker` → worker's compose service `depends_on`
  `migrate-ready` (not direct `d1-migrate-*`)
- `add database d1 second` → `migrate-ready` `depends_on` includes both migrate services
- Frontend-only project → no `migrate-ready` service in compose

---

## Issue 4 — Check D1 DB wrangler.toml for placeholder IDs

**File:** `tools/create-gco-app/src/check.ts`

`checkDatabaseResource` reads the D1 DB's `wrangler.toml` to validate binding completeness
(structural check) but does **not** scan for `placeholder-replace-with-` strings. The
placeholder scan only runs in `checkConfigPlaceholders` for worker `wrangler.toml` files.

The generated `wrangler.toml.eta` for D1 databases contains placeholder database IDs:
```toml
database_id = "placeholder-replace-with-actual-id"
```

**Required change:** In `checkDatabaseResource`, after reading `wrangler.toml` for binding
names, also scan all lines for `placeholder-replace-with-` and report each occurrence with
file + line number, same pattern as `checkConfigPlaceholders`.

Add this inside the `if (db.type === 'd1')` block in `checkDatabaseResource`.

Add test in `src/check.test.ts` under the `checkDatabaseResource — D1` describe block:
- wrangler.toml with placeholder IDs → issue reported with line number

---

## Implementation order

1. Issue 1 (consumers removal) — isolated, safe to do first
2. Issue 4 (placeholder check) — isolated, small addition to check.ts
3. Issue 2 (disk-existence checks) — isolated, pure addition
4. Issue 3 (migrate-barrier) — largest change, touches compose.ts + tests

Run `pnpm -C tools/create-gco-app exec vitest run` after each issue.
TypeScript check: `cd tools/create-gco-app && npx tsc --noEmit`

---

## Key files

| File | Role |
|------|------|
| `src/add.ts` | addComponent, addDatabase, addSchema orchestrators |
| `src/manifest/read.ts` | DatabaseResource interface |
| `src/scaffold/project-files/compose.ts` | Compose service builders |
| `src/check.ts` | checkDatabaseResource, checkProject |
| `src/add.integration.test.ts` | Integration tests for add flows |
| `src/check.test.ts` | Unit tests for check functions |
