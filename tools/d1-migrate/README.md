# @galanov-and-co/d1-migrate

D1 migration runner for GCO database packages. Discovers compliant schema
directories (those with `schema.ts`, `drizzle.config.ts`, and `migrations/`)
under the current working directory and applies migrations via `wrangler`.

```
d1-migrate [local|staging|production|status|generate|check]
```

Run with the working directory set to the D1 database package (the GCO db
`package.json` scripts do this). Structural validation of schema directories
and `wrangler.toml` bindings is handled separately by `gco-doctor`.
