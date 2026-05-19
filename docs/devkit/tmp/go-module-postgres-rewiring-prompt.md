# Prompt: Go Module → Postgres DB Resource Migration

## Context

This repo uses a `create-gco-app` generator that was recently updated to introduce "DB resources" — first-class database
packages at:

- `edge/d1/<name>/` for Cloudflare D1 databases
- `server/postgres/<name>/` for Postgres databases

Each Postgres DB resource (at `server/postgres/<name>/`) owns its schema SQL files and migrations, organised into schema
subdirectories:

```
server/postgres/<name>/
  public/
    schema.sql       ← table definitions
    migrations/      ← goose migration files
  migrate.ts         ← auto-discovering runner
  package.json       ← db:migrate:*, db:status, db:new scripts
```

Go modules (at `server/<module>/`) currently own their own migrations in `data/migrations/` and reference `sqlc.yaml`
with `schema: data/migrations/`. This "deep Go-module rewiring" task migrates ownership of SQL schema + migrations into
the Postgres DB resource.

## What to implement

### Step 1 — Identify Go modules

Find all Go modules in `server/` that have `data/migrations/` directories. List them.

### Step 2 — Determine which Postgres DB resource each module uses

Each Go module's `sqlc.yaml` has a `schema:` field pointing to its migration directory, and `queries:` pointing to its
query files. Identify the corresponding Postgres DB resource (usually `server/postgres/main/` or similar — read the
manifest `.gco.spec.json` to see what databases are defined).

If no Postgres DB resource exists yet for a given Go module, run:

```bash
pnpm dlx create-gco-app add database postgres main
```

### Step 3 — Move schema SQL into the DB resource

For each schema in the Go module's `data/migrations/`:

1. Determine the schema name (usually `public` for the main schema)
2. Append or create the `schema.sql` in the Postgres DB resource's schema directory
3. Move all migration files from `server/<module>/data/migrations/` → `server/postgres/<name>/public/migrations/`
4. If using goose, rename migration files to match goose's `{timestamp}_{desc}.sql` format (they may already be in this
   format)
5. Delete `server/<module>/data/migrations/` once moved

### Step 4 — Update each Go module's `sqlc.yaml`

Change the `schema:` path to point to the DB resource's `schema.sql`:

```yaml
# before
schema: "data/migrations/"

# after
schema: "../../postgres/main/public/schema.sql"
```

Adjust the relative path depth based on the module's directory depth. For a module at `server/api/`, the path to
`server/postgres/main/public/schema.sql` is `../../postgres/main/public/schema.sql`.

After updating, regenerate sqlc types:

```bash
cd server/<module> && make generate
```

### Step 5 — Update each Go module's `Makefile`

Remove or replace migration targets that run goose or atlas directly. Delegate to the Postgres DB resource's pnpm
scripts:

```makefile
# before
.PHONY: migrate-up
migrate-up:
	goose -dir data/migrations postgres "$(DB_URL)" up

# after
.PHONY: migrate-up
migrate-up:
	pnpm --filter @postgres/main db:migrate:local
```

Update `migrate-new`, `migrate-down`, `migrate-status` accordingly:

```makefile
.PHONY: migrate-new
migrate-new:
	pnpm --filter @postgres/main db:new public $(name)

.PHONY: migrate-status
migrate-status:
	pnpm --filter @postgres/main db:status
```

### Step 6 — Update `internal/db/` imports if needed

After regenerating sqlc types (Step 4), verify that `internal/db/*.go` files still compile. The sqlc-generated types
live in the same package (usually `internal/db/`), and the `queries/` path in `sqlc.yaml` does NOT change, so imports
should be unaffected. Run:

```bash
cd server/<module> && go build ./...
```

### Step 7 — Remove `data/migrations/` from Go module

Once migrations are confirmed moved and tests pass:

```bash
rm -rf server/<module>/data/migrations
```

Remove the `data/migrations/` directory from any `.gitignore` entries in the Go module.

### Step 8 — Update `compose.yaml` if needed

The `postgres-migrate-<name>` service in `compose.yaml` should now run DB migrations automatically. Verify it references
the correct pnpm filter:

```yaml
postgres-migrate-main:
  command: [ 'pnpm', '--filter', '@postgres/main', 'db:migrate:local' ]
```

The Go service's `depends_on` should include `postgres-migrate-main: { condition: service_completed_successfully }`.

### Step 9 — Verify

```bash
# In repo root
pnpm install
docker compose up postgres-migrate-main --no-deps

# In each Go module
cd server/<module>
go build ./...
go test ./...
```

## Key files to read first

- `.gco.spec.json` — manifest listing databases and components
- `server/<module>/sqlc.yaml` — current schema/query paths
- `server/<module>/Makefile` — current migration targets
- `server/postgres/<name>/public/schema.sql` — target schema file (may not exist yet)
- `compose.yaml` — check `postgres-migrate-<name>` service definition

## Notes

- The Postgres DB resource's `migrate.ts` uses goose internally. Verify `goose` is in PATH or install via
  `go install github.com/pressly/goose/v3/cmd/goose@v3.24.0`.
- If using multiple schemas per Go module (e.g., `public` + `audit`), run `create-gco-app add schema <db> <schema>` for
  each, then move migration files per schema.
- The `db:new <schema> <description>` script creates a new timestamped migration file in the correct schema directory.
