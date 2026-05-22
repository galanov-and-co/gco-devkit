# packages/openapi

Per-project OpenAPI specs. Layout:

- `config.yaml` — top-level orchestrator referenced by codegen tooling.
- `server.yaml` — Go (server) API surface, consumed by `oapi-codegen`.
- `edge.yaml` — Cloudflare Worker (edge) API surface, consumed by `orval`.
- `common.yaml` — shared component schemas referenced by `server.yaml` and `edge.yaml`.

Generated client and server stubs land in `dist/` (gitignored). Run
`pnpm openapi:codegen` from a worker component or `make openapi-codegen` from a
Go component to regenerate.
