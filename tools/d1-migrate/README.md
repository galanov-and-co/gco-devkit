# @galanov-and-co/d1-migrate

D1 migration runner for GCO database packages. Discovers compliant schema
directories (those with `schema.ts`, `drizzle.config.ts`, and `migrations/`)
under the current working directory, generates migrations with `drizzle-kit`
and applies them via `wrangler`.

```
d1-migrate [local|staging|production|status|generate|check] [--persist-to <dir>]
```

With no command it runs `local`. `local`, `staging` and `production` apply
each schema's migrations with `wrangler d1 migrations apply`, `local` with
`--local` and the other two with `--remote --env <name>`. `status` lists
the local state's migrations with `wrangler d1 migrations list --local`;
`generate` and `check` run the matching `drizzle-kit` command (see below for
`generate`).

`--persist-to <dir>` sets where `local` and `status` keep the local D1 state,
so it lands where every worker bound to the database reads it. Without the
flag the `D1_PERSIST_DIR` environment variable sets it, and with neither
wrangler uses its default. The other commands ignore both.

Run with the working directory set to the D1 database package (the GCO db
`package.json` scripts do this). Structural validation of schema directories
and `wrangler.toml` bindings is handled separately by `gco-doctor`.

## Node-only

It spawns `drizzle-kit` and `wrangler` from `PATH` (the database package's
own devDependencies, under `pnpm exec` or a package script) and depends on
Node built-ins, so it never runs in a Cloudflare Worker or on Hermes.
**Requires Node >= 26.5.0**, the floor its `package.json` declares in
`engines`.

## generate

`d1-migrate generate` runs `drizzle-kit generate` for each schema directory in
turn and checks the migration it writes. A refused migration is removed: every
file under the schema directory is restored byte for byte, d1-migrate exits 1,
and the remaining schemas are not generated. Schemas generated before it keep
their migrations. An accepted migration stays exactly as drizzle-kit wrote it.

It refuses:

- **A rebuild that fills a column the table lacks.** drizzle-kit 0.31.11
  rebuilds a table (`__new_<T>`) for most changes to an existing column or
  constraint, other than adding, renaming or dropping a column: setting or
  dropping a not-null; setting, changing or dropping a default; changing a
  type; adding, changing or removing a primary key, a composite key or
  autoincrement; adding, changing or removing a foreign key (one on a column
  added in the same run is written in its `ADD` instead); adding or dropping a
  check; and adding a column that is a primary key. `unique()` is written as a
  unique index and never rebuilds. When the same run adds or renames a column,
  its fill list names the new column in double quotes, which SQLite reads as a
  string: every row would get the column's name as its value.
- **A `DROP TABLE` while another table references the dropped one.** D1 keeps
  foreign keys on, so the drop deletes or nulls the referencing rows, or fails
  the migration. This covers the rebuild of a referenced or self-referencing
  table and the drop of a table a surviving table still references.
- **A rebuild after a `CREATE INDEX` on the same table**, which the rebuild
  drops.
- **A migration it cannot read.** Every statement must be one drizzle-kit
  writes, with quoted names: `CREATE TABLE`, `DROP TABLE`, `ALTER TABLE` with
  `RENAME TO`, `RENAME COLUMN`, `ADD` or `DROP COLUMN`, `CREATE INDEX`,
  `DROP INDEX`, `CREATE VIEW`, `DROP VIEW`, or a rebuild. A rebuild is the four
  consecutive statements drizzle-kit writes: `CREATE TABLE __new_<T>`,
  `INSERT INTO __new_<T> … SELECT … FROM <T>`, `DROP TABLE <T>` and
  `ALTER TABLE __new_<T> RENAME TO <T>`. `PRAGMA foreign_keys=OFF` may stand
  only right before the first rebuild and `=ON` only right after it, where
  drizzle-kit writes them. Anything else is refused, and so are a statement
  inside a rebuild or between it and its `PRAGMA`, an `INSERT` or a `__new_`
  name (under any quoting or case) outside a rebuild, a comment, a statement
  that ends inside an open quote (SQLite reads the whole file, so the quote
  would swallow the breakpoint after it), two statements in one breakpoint
  chunk, and a journal `idx` that is not a whole number. A
  drizzle-kit release that changes the shape stops `generate` instead of
  passing it. The message quotes the statement it cannot read and asks for an
  issue with the message.
- **A last snapshot no journal entry names** (an undone migration's), before
  drizzle-kit runs, since drizzle-kit would diff against it.
- **A drizzle-kit failure**, including an error it catches and exits 0 on,
  such as a rename prompt with no terminal or a merge-conflicted journal.

The message names the file, each table and column, and the way through:

```text
d1-migrate: refused public/migrations/20261114093000_fine_hulk.sql
  `users` is rebuilt and fills `nickname`, which it lacks before this migration
Nothing was written for public. Undo one of the two changes in schema.ts, run db:generate, redo it, run db:generate again.
```

That is the two-run split: one `db:generate` run for the change that adds or
renames the column, the next for the change that rebuilds the table. A
referenced table's rebuild has no split; `portfolio/how-to/d1.md` in gco-wiki
("Referenced tables") gives its way through and the way to undo a migration.

A rebuild's `DROP TABLE` also removes the table's triggers. drizzle-kit does
not model triggers, so the check cannot see them: after a rebuild of a table
with a hand-written trigger, re-create the trigger in the same migration.

Two rebuilds fail when the migration is applied, and the check does not catch
them, since no rows are damaged:

- A trigger on another table or a view that names the rebuilt table makes the
  rebuild fail at `RENAME TO`. Drop the trigger or view in one run and
  re-create it after the rebuild.
- A table with a generated column cannot be rebuilt: drizzle-kit fills every
  column, and SQLite refuses `cannot INSERT into generated column`.

Renames need drizzle-kit's interactive prompt, so run `db:generate` in a
terminal.

## ./rebuild-guard

`@galanov-and-co/d1-migrate/rebuild-guard` exports the check without the CLI,
for other generators of drizzle-kit SQLite migrations:

- `checkFills({ sql, breakpoints, previousSnapshot, newSnapshot })` — the fill
  check: offending fills, `CREATE INDEX` statements before a rebuild, and an
  `unrecognised` reason.
- `checkMigration(input)` — the same, plus the refused `DROP TABLE`s.
- `recordTree(dir)` and `restoreTree(record)` — record a directory and put it
  back byte for byte.
- `findUnnamedSnapshot(migrationsDir)` — the last snapshot no journal entry
  names, if any.
- `splitStatements(sql, breakpoints)` — a migration's statements: split at
  drizzle-kit's `--> statement-breakpoint` markers when `breakpoints` is true,
  otherwise at each `;` outside quotes and comments; trimmed, empty ones
  dropped.

## Tests

`pnpm test` runs the pinned `drizzle-kit` (an exact version matching the
create-gco-app catalog; `tests/pins.unit.test.ts` holds them together) over
the fixtures in `tests/fixtures/`, renames answered under a pseudo-terminal,
and applies accepted and refused migrations to a local D1 through `wrangler`.
`tests/fixtures/captured/` holds migrations the pinned drizzle-kit wrote, one
per rebuild trigger and per `ON DELETE` action, which the unit files check in
milliseconds. `drizzle-kit.json` there records the version that wrote them, and
`tests/captured.unit.test.ts` fails until `capture.ts` is re-run after a
drizzle-kit bump.
`pnpm test:unit` runs the fast unit files alone.
