# @galanov-and-co/postgres-migrate

Postgres migration runner for GCO database packages. Discovers compliant schema
directories (those with `schema.sql` and `migrations/`) under the current
working directory and applies migrations via `goose`.

```
postgres-migrate [local|staging|production|status|new <schema> <description>]
```

Run with the working directory set to the Postgres database package (the GCO db
`package.json` scripts do this). `goose` is resolved from `PATH`, falling back
to `go run` if Go is available. Structural validation of schema directories is
handled separately by `gco-doctor`.
