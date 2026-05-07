---
description: "Add an API endpoint with a spec-first workflow across Go, Workers, and frontend"
---

# Add API Endpoint How-To

**Last Updated:** 2026-04-25
**Rule:** [OpenAPI Package Rules](../rules/packages/openapi.md)
**Overview:** [OpenAPI Package Overview](../overview/packages/openapi.md)

---

## When to Use

Use this workflow when adding or changing an API contract consumed by Go backend, Workers backend, or frontend.

---

## 1. Define the Spec

All specs live in `packages/openapi/`. The pipeline is driven by `packages/openapi/config.yaml`.

Pick one source file based on the backend owner:

- Go-owned endpoint → add path to `packages/openapi/server.yaml` (served externally as `/api/*`)
- Workers-owned endpoint → add path to `packages/openapi/edge.yaml` (served externally as `/edge/*`)

Add shared schemas to `packages/openapi/common.yaml` only when reused across facets.

Paths in source specs include the service sub-prefix but not the layer prefix:

```yaml
# server.yaml — path will be served as /api/a/users
paths:
  /a/users:
    get: ...
```

To expose an endpoint to the frontend, ensure `api.public: true` is set for the component entry in `config.yaml`.

---

## 2. Regenerate All Artifacts

From repo root (runs all codegen in dependency order):

```bash
pnpm openapi:codegen
```

This runs:
1. `@packages/openapi` — lint, bundle, merge → updates `dist/server.yaml`, `dist/edge.yaml`, `dist/frontend.yaml`
2. `backend/api` codegen → updates `pkg/api/api.gen.go` + `pkg/api/spec.gen.yaml`
3. `workers-api` codegen → updates `src/generated/orval/` (Orval Zod schemas + strict contract)
4. `frontend` codegen → updates `src/generated/clients/` (per-service fetch clients)

---

## 3. Implement the Handler

### Go (strict-server pattern)

Implement the `StrictServerInterface` — missing or wrong-typed methods are compile errors:

```go
func (s *MyServer) CreateUser(ctx context.Context, req CreateUserRequestObject) (CreateUserResponseObject, error) {
    user := createUser(req.Body.Name)           // typed request body
    return CreateUser201JSONResponse(user), nil  // typed response object
}
```

### Workers (strict contract pattern)

The Workers API uses a strict compile-time enforcement pattern analogous to Go's `StrictServerInterface`.
Adding an operation to `edge.yaml` without implementing a handler causes `tsc` to fail — missing handlers
are build errors, not runtime surprises.

**Strict eligibility in `edge.yaml` (current generator):**

- exactly one numeric `2xx` response
- `2xx` response includes `application/json` content
- optional path params, query params, request body
- optional `422` and/or `default` (or other non-2xx) responses

**Flow:**

1. Edit `packages/openapi/edge.yaml`: add the operation with a camelCase `operationId`. Keep the operation
   within strict eligibility (single JSON `2xx`) and declare optional `422` / `default` responses as needed.
2. Run `pnpm openapi:codegen` from repo root. This regenerates:
   - `edge.zod.ts` — Zod schemas for all params, bodies, and responses
   - `edge.types.ts` — ambient TS types (source of `ErrorResponse`, `RequestValidationError` shapes)
   - `edge.strict.gen.ts` — `EdgeStrictHandlers` type listing every operation as a required handler
3. `tsc` now fails in `src/index.ts` (at the `satisfies EdgeStrictHandlers` expression) — the new
   operation is required but not yet present in `handlers`.
4. Implement the handler — return `{ status: N as const, body: ... }` — then add it to `handlers`:

```typescript
// src/<domain>/routes.ts — handler implementation
// Use `as const` on the status literal so TypeScript narrows the discriminated union correctly.
export async function createWidgetHandler(req: {
  params: { id: string };   // present when the path has {id}
  body: { name: string };   // present when requestBody is declared
  query: { verbose?: string }; // present when query params are declared
}): Promise<CreateWidgetResult> {
  const widget = await createWidget(req.params.id, req.body);
  return { status: 200 as const, body: widget };
}

// src/index.ts — wire into handlers
import { createWidgetHandler } from './<domain>/index.js';

const handlers = {
  // ... existing handlers ...
  createWidget: async (req) => createWidgetHandler(req),
} satisfies EdgeStrictHandlers;

registerEdgeRoutes(app, handlers);
```

`registerEdgeRoutes` wires routes automatically — no manual `app.get(...)` or `app.post(...)` calls needed.
The generator emits `zValidator` for request validation; handlers receive typed, already-validated inputs.
Invalid requests are rejected with 422 by the project `zValidator` hook.

**Multi-response handlers:** When the spec declares multiple response codes with a single `2xx`, return the matching arm:

```typescript
// Handler with 200 + 422 response codes
export async function getWidgetsHandler(req: {
  query: { filter?: string };
}): Promise<GetWidgetsResult> {
  if (!isValid(req.query)) {
    return { status: 422 as const, body: { error: 'bad filter', fields: {} } };
  }
  return { status: 200 as const, body: await fetchWidgets(req.query) };
}
```

5. Run `tsc` — it passes when all handler return types match the generated result union.

If `pnpm openapi:codegen` fails with `no 2xx response`, `more than one 2xx response`, or
`2xx response must have application/json content`, either:

1. adjust the spec to strict eligibility
2. mark the operation as manual (`x-workers-handler-mode: manual`)

#### Manual endpoints

Use manual mode for responses that cannot fit strict mode right now (SSE streams, binary responses, multiple `2xx`
codes, `204`-only endpoints, or non-JSON `2xx` payloads):

```yaml
paths:
  /widgets/stream:
    get:
      operationId: streamWidgets
      x-workers-handler-mode: manual
      responses:
        "200":
          description: SSE stream
          content:
            text/event-stream:
              schema:
                type: string
```

Manual mode keeps the operation in the OpenAPI contract but excludes it from `EdgeStrictHandlers` and
`registerEdgeRoutes`. Implement and register these handlers manually in Workers routing code.

`edge.strict.gen.ts` exports `MANUAL_OPERATIONS` for visibility; use it in CI or review checks to track manual
contracts intentionally outside strict generation.

### Frontend

Import the generated operation function from `src/generated/clients/{service-name}/`:

```typescript
import { getHealth } from '@/generated/clients/backend-api';

const result = await getHealth();
if (result.status === 200) {
  console.log(result.data.status); // typed: HealthResponse
}
```

Every operation returns `{ data: T, status: N, headers: Headers }` — never the raw body. Always check `result.status`
to narrow `result.data` to the correct response type before using it.

Operations are generated into `src/generated/clients/{component-name}/` (one directory per service listed in
the frontend component's `calls` list in `config.yaml`).

---

## 4. Add a New Service Spec

Use this when introducing a brand-new service boundary (new layer prefix, new `dist/` artifact) rather than
adding an endpoint to an existing spec.

1. Create `packages/openapi/<name>.yaml` with service sub-prefixed paths (no layer prefix in the route keys).
2. Add a component entry to `packages/openapi/config.yaml`:
   ```yaml
   - name: <name>
     path: <service-path>
     api:
       openapi: <name>.yaml
       prefix: /<layer-prefix>
       public: true   # set false to exclude from dist/frontend.yaml
   ```
3. Run `pnpm openapi:codegen` from repo root to lint, bundle, merge, and regenerate all clients.
4. Add a codegen config in the owning service directory (e.g. `oapi-codegen.yaml` for Go, `orval.config.ts` for Workers/TypeScript).
5. Add Traefik routing label and prefix stripping for the new layer in the service's compose config and dev-proxy entry.
6. Run all affected facet quality gates (see [Verify Quality Gates](#5-verify-quality-gates) below).

For a complete walk-through including compose wiring, Traefik routing, dev-stack integration, and conformance
fixtures, see [Add Backend Service](add-backend-service.md).

---

## 5. Verify Quality Gates

Run affected facet gates sequentially:

```bash
pnpm --filter @packages/openapi run quality:local
cd backend/api && make quality
cd cloudflare/workers/api && pnpm quality:local
cd frontend && pnpm quality:local
```

If the change is cross-layer (frontend + backend/workers), run full-stack checks (`e2e/` + dev stack route checks) before merge.
