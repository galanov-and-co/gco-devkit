# @galanov-and-co/d1-migrate

D1 migration runner for GCO database packages. Discovers compliant schema
directories (those with `schema.ts`, `drizzle.config.ts`, and `migrations/`)
under the current working directory, generates migrations with `drizzle-kit`
and applies them via `wrangler`.

```
d1-migrate [local|staging|production|status|generate|check]
```

Run with the working directory set to the D1 database package (the GCO db
`package.json` scripts do this). Structural validation of schema directories
and `wrangler.toml` bindings is handled separately by `gco-doctor`.

## generate

`d1-migrate generate` runs `drizzle-kit generate` for each schema directory in
turn and checks the migration it writes. A refused migration is removed: every
file under the schema directory is restored byte for byte, d1-migrate exits 1,
and the remaining schemas are not generated. Schemas generated before it keep
their migrations. An accepted migration stays exactly as drizzle-kit wrote it.

It refuses:

- **A rebuild that fills a column the table lacks.** drizzle-kit rebuilds a
  table (`__new_<T>`) to drop a not-null, change a default or type, or add a
  key or check. When the same run adds or renames a column, its fill list names
  the new column in double quotes, which SQLite reads as a string: every row
  would get the column's name as its value.
- **A `DROP TABLE` while another table references the dropped one.** D1 keeps
  foreign keys on, so the drop deletes or nulls the referencing rows, or fails
  the migration. This covers the rebuild of a referenced or self-referencing
  table and the drop of a table a surviving table still references.
- **A rebuild after a `CREATE INDEX` on the same table**, which the rebuild
  drops.
- **A migration it cannot read**: a `__new_` name under any quoting or case
  outside drizzle-kit's block, a `DROP TABLE`, `RENAME TO` or `INSERT INTO` it
  cannot parse, a comment, or two statements in one breakpoint chunk. A
  drizzle-kit release that changes the shape stops `generate` instead of
  passing it.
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

## Tests

`pnpm test` runs the pinned `drizzle-kit` (an exact version matching the
create-gco-app catalog; `tests/pins.unit.test.ts` holds them together) over
the fixtures in `tests/fixtures/`, renames answered under a pseudo-terminal,
and applies accepted and refused migrations to a local D1 through `wrangler`.
`tests/fixtures/captured/` holds migrations the pinned drizzle-kit wrote, one
per rebuild trigger and per `ON DELETE` action, which the unit files check in
milliseconds; re-run its `capture.ts` after a drizzle-kit bump.
`pnpm test:unit` runs the fast unit files alone.
