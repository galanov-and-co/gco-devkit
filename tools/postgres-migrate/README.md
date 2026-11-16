# @galanov-and-co/postgres-migrate

Migration runner for a GCO Postgres database package (`server/postgres/<db>`). A schema is a
directory holding `schema.sql` and `migrations/`; its goose version table is `<schema>.goose_version`,
inside the schema. A migration never creates its schema: the platform does, before any migration runs.

Run with the working directory set to the database package.

```
postgres-migrate up --schemas a,b      # apply the named schemas' migrations, in name order
postgres-migrate local                 # apply every schema's migrations to the local dev database
postgres-migrate status                # goose status of every schema on the local dev database
postgres-migrate new <schema> <desc>   # create <schema>/migrations/<version>_<schema>__<desc>.sql
postgres-migrate generate [--check]    # write each <schema>/schema.sql and tables.ts
```

- `up` reads the migration role's URL from `/run/secrets/MIGRATION_DB_URL` and refuses to run without
  it, naming the file. It applies only the schemas `--schemas` names, in name order whatever order the
  list gives, and refuses a name that is not a schema of the package. The migration image runs the Go
  migration program below in its place.
- `local` and `status` read `DB_URL`. Unset, they use the dev stack's database for the package, which its name `@postgres/<db>` gives: `postgres://app:dev_password@localhost:<port>/<db>_dev`, the port from `HOST_POSTGRES_<DB>_PORT`, else 5432. A package with any other name is refused, naming `DB_URL`, and so is an empty `DB_URL`.
- `generate` builds a database from the migrations in PGlite (each schema created first, then each
  schema's migrations' Up), then writes each schema's `schema.sql` from `pg_dump` and the
  package's Drizzle tables, `tables.ts`, from `drizzle-kit pull`, with each string default and enum
  value written as the TypeScript string it holds (`DEFAULT ''` as `.default('')`). `--check` writes nothing and fails,
  naming each file, when either differs from what the migrations produce.
- A migration references only its own schema. `generate` runs each schema's migrations as that
  schema's own role, as the platform's migration role would. That role owns that schema alone, may
  create nothing else, and has an empty `search_path`. A migration is refused, naming it, when it:
  - references another schema in a way Postgres resolves while the migration runs (a foreign key, a
    column's type, a table or function the migration calls);
  - creates a schema (`CREATE SCHEMA IF NOT EXISTS` too) or renames one;
  - puts an object in `public`;
  - leaves an object unqualified.

  Qualify every object with its schema: `main.notes`, not `notes`.
- `generate` does not catch two kinds of reference. A plpgsql function body is not resolved when the
  function is created, only when it runs. A grant to `PUBLIC` or to another role can open another
  schema to a migration. The hub grants a migration role nothing on another service's schema. Unless
  some migration granted that schema to `PUBLIC`, the hub therefore refuses the reference at deploy,
  or the function fails when it runs. A sibling schema of the same service is the exception: one
  migration role owns all of a service's schemas (RFC §8.1), so the hub does not refuse a reference
  into it.
- A migration never changes its role or session authorization. After each migration, `generate`
  checks that it ends as its schema's role in the session it started in. It also compares the catalog
  before and after the migration: schemas, relations, columns, types, functions, constraints,
  triggers, roles, role memberships and databases, with their owners, grants and membership options.
  A migration that created, dropped, re-owned or re-granted any of them outside its own schema, or
  dropped or re-owned its own schema, is refused, naming it and the objects. These checks
  read the database rather than the SQL, so a role change is caught whether it is `SET ROLE`,
  `SET "role"`, `set_config`, a `DO` block, `EXECUTE`, or a function's `SET` clause. A migration
  that leaves its role and comes back is seen only through those changes outside its schema, and the
  hub, whose session is the migration role itself, refuses the rest at deploy.
- A migration may deploy after the one before it, in a new session, so `generate` starts each
  migration in a fresh session: no temporary object or setting a migration leaves carries over to
  the next. A migration that leaves a transaction open is refused.
- Every runner applies schemas in name order, schema by schema, and each schema's migrations by
  version: `generate`, `up`, `local`, the Go service's `Makefile` and its `testutil`. For every
  reference `generate` checks, the order between schemas changes nothing. A reference that only a
  grant opens may depend on it.
- `generate`'s PGlite is Postgres 18, the platform's version. The dev stack's Postgres is 17
  (`postgres:17-alpine`), so a migration using syntax new in 18 passes `generate` and fails
  `local`.

The goose runner passes the database URL in goose's environment (`GOOSE_DRIVER`, `GOOSE_DBSTRING`),
never in its arguments: a failing goose is reported by schema and exit code alone.

goose runs at the version in the package's `goose-version` file, which ships with it. A project takes
every goose it runs from the installed copy of that file: the migration image's program requires its
version, the Go service's `Makefile` runs it, and `gco-doctor` 4 fails a Go service whose go.mod requires
another goose library. A `goose` on `PATH` is used when it reports that version. Otherwise the pinned
version runs through `go run`, with a note when a `PATH` goose at another version was passed over, and
with no Go to run it the command is refused, naming both versions, where the `PATH` goose is, and the
file the pin comes from.

`new` refuses a schema that is not a schema name (lowercase letters, digits and `_`, starting with a
letter) and a description with anything but letters, digits and `_`. Structural validation of
schema directories is handled separately by `gco-doctor`.

## The migration image's program

`go/` is a Go program, published with the package, that each database package's migration image builds
in its builder stage from the installed copy and runs as its entrypoint, `migrate up`:

```
migrate up --schemas a,b [--lock-key <db>/<service>]
```

- It reads `/run/secrets/MIGRATION_DB_URL` and checks `--schemas` as `postgres-migrate up` does, and
  applies the schemas in the same order (`go/testdata/schema-order.json` holds the two runners equal),
  each schema's version table `<schema>.goose_version`, a schema with no migration yet skipped.
- It holds goose's Postgres session lock on one connection around all its schemas, so two overlapping
  runs with one lock key never migrate at once: the second waits, then applies nothing new. The lock
  id is the 64-bit FNV-1a of the lock key; without `--lock-key` the key is `postgres-migrate-<db>`,
  `<db>` the database the URL names. It waits at most 10 minutes for the lock, gco-platform's deployer
  migration deadline. A wait that ends sooner names its cause: under SIGTERM the error reads
  `wait for lock <key> ended: terminated signal received` whenever the signal lands, and a lost connection
  is named by the driver's error.
- It prints `waiting for lock <key>` before it asks for the lock, `lock taken <key>` once it holds it,
  each migration it applies, and `no migrations to apply` when it succeeds having applied none. A failed
  migration still prints the schema's migrations applied before it; a goose failure outside a migration,
  such as its closing version read, prints none of that schema's, though they stay applied.
- It exits 0 when done, 2 on a usage error (an unknown flag or argument, a missing `--schemas`, a
  malformed schema list or an empty `--lock-key`), and 1 on any other failure. A SIGTERM cancels the run
  unless it lands after goose's last query (or the lock query, when goose sends none): it exits 1, its
  error names the cancellation, and no lock stays held. Migrations committed before it stay applied;
  the next run applies the rest.
- Its `go.mod` requires goose at the version `goose-version` pins: `toolchain-alignment.test.ts` fails
  when they differ, and Renovate moves goose's pins together in one PR. Its `go` line is the lowest Go
  its dependencies allow, at or below the scaffold's; its `toolchain` line is the scaffold's Go, which
  the image builds it with. Renovate never moves that line: it moves by hand with the scaffold's Go,
  and `toolchain-alignment.test.ts` names the line to set when they differ. Its tests (`pnpm test:go`) run on a Postgres
  testcontainer, so they need Docker.
