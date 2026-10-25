# packages/openapi

Per-project OpenAPI specs. Layout:

- `config.yaml` — top-level orchestrator referenced by codegen tooling.
- `server.yaml` — Go (server) API surface, consumed by `oapi-codegen`.
- `edge.yaml` — Cloudflare Worker (edge) API surface, consumed by `orval`.
- `common.yaml` — shared component schemas referenced by `server.yaml` and `edge.yaml`.

`pnpm build` bundles the specs into `dist/`. The bundles are committed: each
component generates its client or server stubs from them without building this
package first. Run `pnpm openapi:codegen` from the repository root after a spec
change; it rebuilds `dist/` and regenerates every component's stubs. Commit the
rebuilt `dist/` with the spec change.
