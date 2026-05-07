---
description: "OpenAPI package architecture: component graph config, multi-facet codegen pipeline, and per-platform enforcement"
---

# OpenAPI Package Overview

**Last Updated:** 2026-04-25
**Rule:** [OpenAPI Package Rules](../../rules/packages/openapi.md)
**How-To:** [Add API Endpoint](../../how-to/add-api-endpoint.md) | [Add Backend Service](../../how-to/add-backend-service.md)

---

## Repository Layout

```
packages/openapi/
  common.yaml          shared schemas (reused across specs)
  server.yaml          Go backend paths (served at /api/*)
  edge.yaml            Workers paths (served at /edge/*)
  config.yaml          component graph: api ownership, prefix, calls
  dist/
    server.yaml        bundled artifact for server.yaml
    edge.yaml          bundled artifact for edge.yaml

packages/openapi-toolkit/
  bin/
    openapi-codegen.ts           entry point: config-driven runner (invoked by pnpm openapi:codegen)
    openapi-manifest-check.ts    entry point: CI divergence check script
    openapi-workers-strict-gen.ts entry point: strict contract generator CLI
  src/
    run-codegen.ts               config-driven runner logic
    run-codegen-lib.ts           shared parsing and validation helpers
    check-manifest-coverage.ts  CI divergence check logic
    check-manifest-coverage-lib.ts  shared discovery helpers
    workers-strict-gen.ts        CLI: generates edge.strict.gen.ts from a spec + Orval Zod symbols
    workers-strict-gen-lib.ts    shared parsing + codegen logic (exported for unit testing)
```

---

## Component Graph (`config.yaml`)

`packages/openapi/config.yaml` drives the entire build and codegen pipeline. Each component entry declares:

- `name` — unique component identifier, used as the `calls` target reference
- `path` — directory path relative to repo root
- `api.openapi` — source spec file name (e.g. `server.yaml`). Absent for pure-consumer components.
- `api.prefix` — layer prefix prepended to paths by the generated client runtime (`/api` or `/edge`)
- `calls` — list of component names this component needs generated HTTP clients for

```yaml
components:
  - name: backend-api
    path: backend/api
    api:
      openapi: server.yaml
      prefix: /api

  - name: workers-api
    path: cloudflare/workers/api
    api:
      openapi: edge.yaml
      prefix: /edge
    calls: [backend-api]

  - name: frontend
    path: frontend
    calls: [backend-api, workers-api]
```

The build pipeline derives the spec list from `api` blocks. The codegen runner derives the consumer list from `calls`
entries. Both are driven by the same `config.yaml` — no separate manifest files.

Paths in source specs include the service sub-prefix but not the layer prefix:

```yaml
# server.yaml path /a/users → client calls /api/a/users (prefix prepended at runtime)
```

---

## Generation Pipeline

```
packages/openapi/config.yaml
         ↓
run-codegen.ts
    1. pnpm --filter @packages/openapi run build
          ↓ lint → bundle (spec list from config.yaml api blocks)
    dist/server.yaml  dist/edge.yaml
    2. validate calls against component names in config.yaml
    3. for each component with calls: generate clients
          ↓                    ↓                  ↓
    Go codegen          Workers codegen    Frontend codegen
    (oapi-codegen)        (orval)         (per-service orval)
```

Run the full pipeline from repo root:

```bash
pnpm openapi:codegen        # run all components
pnpm openapi:codegen:check  # drift check for all components
```

---

## Per-Platform Code Generation

### Go (strict-server)

oapi-codegen generates `StrictServerInterface` with fully typed request/response objects. The Go compiler enforces
complete interface implementation — missing handlers or wrong return types are build errors. kin-openapi middleware
validates incoming requests against `spec.gen.yaml` at the service boundary; invalid requests are rejected with 422.
Response shape drift is not currently verified by automated tests (see [§8 Runtime Validation Policy](../../rules/packages/openapi.md#8-runtime-validation-policy)).

### Workers (strict contract layer)

`cloudflare/workers/api/scripts/orval-codegen.mjs` orchestrates three generators in sequence, then formats:

1. **Orval** (`client: 'zod'`, `mode: 'single'`, `generateParamAndBodySchemas: true`) → `edge.zod.ts`
   Zod schemas for query params (`{Pascal}QueryParams`), path params (`{Pascal}Params`), request bodies
   (`{Pascal}Body`), and response types. Supports all endpoint shapes: query params, path params, request bodies.

2. **openapi-typescript** → `edge.types.ts`
   Ambient TypeScript types for all schemas and operations. Primary source for error schema shapes
   (`components['schemas']['ErrorResponse']`, `components['schemas']['RequestValidationErrorResponse']`).

3. **Strict contract generator** (`packages/openapi-toolkit/src/workers-strict-gen.ts`) → `edge.strict.gen.ts`
   Reads `dist/edge.yaml` for the operation list, imports Orval's Zod symbols by derived name, and emits:
   - `EdgeStrictHandlers` — a TypeScript type requiring one handler function per operation
   - `registerEdgeRoutes(app, handlers)` — wires all routes with `zValidator` for request validation

**Error type sourcing:** `edge.errors.ts` is a hand-written stable re-export bridge. It imports
`ErrorResponse` and `RequestValidationError` from `edge.types.ts` and re-exports them for use in the
generated contract and by hand-written code. Downstream imports from `edge.errors.ts` remain stable even
if the `edge.types.ts` structure changes.

**v2 scope — strict + manual contract support:**

| Feature | Supported |
|---------|-----------|
| Exactly one numeric 2xx response | Yes — required |
| `application/json` content on 2xx | Yes — required |
| Query params | Yes — `{Pascal}QueryParams` Zod schema, `req.query` in handler |
| Path params | Yes — `{Pascal}Params` Zod schema, `req.params` in handler |
| Request body | Yes — `{Pascal}Body` Zod schema, `req.body` in handler |
| `default` response | Yes — maps to `{ status: number; body: ErrorResponse }` arm |
| Explicit non-2xx codes (e.g. 422) | Yes — maps to `{ status: 422; body: RequestValidationError }` arm |
| Multiple 2xx codes | Yes — via `x-workers-handler-mode: manual` (excluded from strict contract) |
| Non-JSON 2xx responses | Yes — via `x-workers-handler-mode: manual` (excluded from strict contract) |
| Manual operation visibility | Yes — exported as `MANUAL_OPERATIONS` |

**Handler return shape** — handlers return a `{ status, body }` discriminated union; the status literal
narrows the body type at compile time:

```typescript
export type CreateWidgetResult =
  | { status: 200; body: z.infer<typeof CreateWidgetResponse> }
  | { status: 422; body: RequestValidationError };

export async function createWidgetHandler(req: {
  params: z.infer<typeof CreateWidgetParams>;
  body: z.infer<typeof CreateWidgetBody>;
}): Promise<CreateWidgetResult> {
  return { status: 200 as const, body: widget };
}
```

Routes call `c.json(result.body, result.status as ContentfulStatusCode)`.

**Pragmatic non-2xx typing strategy:** Non-422 non-2xx response arms (e.g. from a `default` response)
use `{ status: number; body: ErrorResponse }` rather than operation-specific types. This avoids the
complexity of per-operation error union derivation while still constraining the body type.

**Compile-time enforcement:** The composition root (`src/index.ts`) defines a `handlers` object typed via
`satisfies EdgeStrictHandlers` and calls `registerEdgeRoutes(app, handlers)`. Adding an operation to
`edge.yaml` without implementing its handler causes `tsc` to fail — missing handlers are build errors,
not runtime surprises. This is the TypeScript analogue of Go's `StrictServerInterface` pattern.

Handler functions are plain async functions decoupled from Hono — they receive typed, validated inputs and
return typed response objects. Routing, validation wiring, and response serialization are handled by
`registerEdgeRoutes`. Invalid requests are rejected with 422 by the project `zValidator` hook.

Orval's generated handler files (`*.handlers.ts`) are deliberately not used. They are regenerated from
scratch on every codegen run (erasing any real logic), embed response validation calls prohibited by
[openapi.md §8 Runtime Validation Policy](../../rules/packages/openapi.md#8-runtime-validation-policy),
and emit always-satisfied stub bodies that provide no compile-time enforcement.
The thin adapter inverts this: generated code contains the contract, hand-written code contains the
implementation.

Response shape drift is not currently verified by automated tests (see [§8 Runtime Validation Policy](../../rules/packages/openapi.md#8-runtime-validation-policy)).

**Manual handler mode:** When an operation cannot satisfy strict eligibility (single JSON `2xx`), set
`x-workers-handler-mode: manual` on the operation in `edge.yaml`. The generator excludes that operation from
`EdgeStrictHandlers` and `registerEdgeRoutes`, while listing it in `MANUAL_OPERATIONS` so CI and review tooling can
detect contract gaps intentionally handled outside strict generation.

### Frontend (calls-driven per-service clients)

The `calls` list in `config.yaml` drives frontend client generation. For each called component, the codegen runner
generates a typed fetch client into `src/generated/clients/{component-name}/`. Clients use
`@packages/openapi-toolkit/client` for transport concerns (auth cookie propagation, request ID injection,
telemetry hooks). No Zod runtime is bundled in the browser.

---

## Prefix and Routing Model

Two prefix layers:

| Layer             | Prefix  | Owner          |
|-------------------|---------|----------------|
| Layer prefix      | `/api`  | Go backend     |
| Layer prefix      | `/edge` | Workers        |
| Service sub-prefix | `/a`, `/b` | per-service, defined in spec paths |

Traefik strips only the layer prefix. Services receive paths with their sub-prefix intact:

```
External:  /api/a/health
→ Go:      /a/health  (matches spec path)
```

`dist/<name>.yaml` specs contain sub-prefix paths only (e.g. `/a/health`). The generated client runtime
prepends `api.prefix` at request time to form the full external path (e.g. `/api/a/health`).

---

## Adding a New Component

To wire a new service into the codegen pipeline:

1. Create the spec source file (`packages/openapi/<name>.yaml`) with service sub-prefixed paths.
2. Add a component entry to `packages/openapi/config.yaml` with `api.openapi`, `api.prefix`, and any `calls` dependencies.
3. Add the per-service codegen config (e.g. `oapi-codegen.yaml` for Go, `orval.config.ts` for Workers/TypeScript).
4. Add other consuming components' `calls` lists if they need to call the new component.

For a full service walk-through including compose wiring, Traefik routing, and quality gates, see
[Add Backend Service](../../how-to/add-backend-service.md).

---

## Quality Gates

| Command | What it does |
|---------|-------------|
| `pnpm openapi:codegen` | Pre-builds dist artifacts, then runs codegen for all components |
| `pnpm openapi:codegen:check` | Pre-builds dist artifacts, then runs drift check for all components |
| `pnpm --filter @packages/openapi run quality:local` | Format + lint + build:check for the openapi package itself |

The lefthook `openapi-codegen-check` pre-commit hook runs `pnpm openapi:codegen:check` whenever a file matching
`packages/openapi/{config,server,edge,common}.yaml` is staged. Drift never reaches CI.

The CI `manifest-gate` job additionally runs `check-manifest-coverage.ts` to ensure no service has a codegen target
without a matching `config.yaml` component entry.
