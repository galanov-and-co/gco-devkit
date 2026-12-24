# packages/openapi

The project's OpenAPI specs:

- `<area>.yaml` — the API served at `/api/<area>`, implemented by one Worker or Go service. A route key starts with
  the version (`/v1/...`) and leaves out the prefix, which `config.yaml` holds.
- `common.yaml` — schemas the specs share.
- `config.yaml` — which component implements which spec, at which prefix, and which components call it.

`pnpm build` bundles the specs into `dist/`. The bundles are committed: each
component generates its client or server stubs from them without building this
package first. Run `pnpm openapi:codegen` from the repository root after a spec
change; it rebuilds `dist/` and regenerates every component's stubs. Commit the
rebuilt `dist/` with the spec change.

A component with no public address keeps its spec beside its code, in its own `openapi.yaml`.
