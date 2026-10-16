# @galanov-and-co/postgres-migrate

Migration runner for a GCO Postgres database package (`server/postgres/<db>`). A schema is a
directory holding `schema.sql` and `migrations/`; its goose version table is `<schema>.goose_version`,
inside the schema. A migration never creates its schema: the platform does, before any migration runs.

Run with the working directory set to the database package.

```
postgres-migrate up --schemas a,b      # apply the named schemas' migrations
postgres-migrate local                 # apply every schema's migrations to the local dev database
postgres-migrate status                # goose status of every schema on the local dev database
postgres-migrate new <schema> <desc>   # create a migration
postgres-migrate generate [--check]    # write each <schema>/schema.sql and tables.ts
```

- `up` is the migration image's entrypoint. It reads the migration role's URL from
  `/run/secrets/MIGRATION_DB_URL` and refuses to run without it, naming the file. It applies only the
  schemas `--schemas` names, in that order, and refuses a name that is not a schema of the package.
- `local` and `status` read `DB_URL`, falling back to the dev stack's default URL.
- `generate` builds a database from the migrations in PGlite (each schema created first, then every
  migration's Up in version order), then writes each schema's `schema.sql` from `pg_dump` and the
  package's Drizzle tables, `tables.ts`, from `drizzle-kit pull`. `--check` writes nothing and fails,
  naming each file, when either differs from what the migrations produce.
- `generate` runs each migration as the platform's migration role would: a role that owns the
  schemas and may create nothing else, with an empty `search_path`. A migration that creates a schema
  (`CREATE SCHEMA IF NOT EXISTS` too), puts an object in `public`, or leaves an object unqualified is
  refused, naming the migration. Qualify every object with its schema: `main.notes`, not `notes`.
- `generate` applies every schema's migrations in one order, by version, across schemas; `up` applies
  them schema by schema, in `--schemas` order. A migration that references another schema's object
  therefore needs that schema earlier in `--schemas`.
- `generate`'s PGlite is Postgres 18, the platform's version. The dev stack's Postgres is 17
  (`postgres:17-alpine`), so a migration using syntax new in 18 passes `generate` and fails
  `local`.

The goose runner passes the database URL in goose's environment (`GOOSE_DRIVER`, `GOOSE_DBSTRING`),
never in its arguments: a failing goose is reported by schema and exit code alone.

`goose` is resolved from `PATH`, falling back to `go run` if Go is available. Structural validation of
schema directories is handled separately by `gco-doctor`.
