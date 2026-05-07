---
description: "Workers technology stack, Hono, Drizzle, and Cloudflare services"
---
# Workers Tech Stack

**Last Updated:** 2026-04-21

---

Project-level constraints are defined in [Project Tech Stack](../tech-stack.md).

---

## 1. Language and Package Manager

| Tool       | Role                                                                             |
|------------|----------------------------------------------------------------------------------|
| TypeScript | Strict mode, no `any`, all exports typed                                         |
| pnpm       | Exclusive package manager. All commands run from `cloudflare/workers/{service}/` |

---

## 2. Application Framework

| Tool               | Role                                             |
|--------------------|--------------------------------------------------|
| Hono               | Lightweight web framework for Cloudflare Workers |
| Cloudflare Workers | Serverless edge runtime                          |
| Wrangler           | Local development and deployment CLI for Workers |

**Default scope**: Cloudflare platform services (D1, KV, R2, edge caching). Workers can also serve
as supporting or primary compute depending on the project – from complementing a Go backend to
being the sole compute layer.

---

## 3. Database and ORM

| Tool        | Role                                                          |
|-------------|---------------------------------------------------------------|
| Drizzle ORM | Type-safe ORM for D1 (SQLite). Schema defined in TypeScript   |
| Drizzle Kit | CLI for generating SQL migrations from Drizzle schema changes |

Schema definitions: `@d1/main/schema` (colocated in `cloudflare/d1/main/src/schema/`).
Migration SQL: `cloudflare/d1/{database}/migrations/` (applied by Wrangler).

---

## 4. Validation and Contract Generation

| Tool                  | Role                                                                                      |
|-----------------------|-------------------------------------------------------------------------------------------|
| Zod                   | Runtime schema validation (environment variables, request bodies, params)                 |
| `orval`               | Generates Zod schemas from `packages/openapi/dist/edge.yaml` (`edge.zod.ts`)             |
| `openapi-typescript`  | Generates ambient TS types from `dist/edge.yaml` (`edge.types.ts`) — ergonomic schema access |
| strict contract generator | Generates `EdgeStrictHandlers` + `registerEdgeRoutes`; excludes `x-workers-handler-mode: manual` operations and exports `MANUAL_OPERATIONS` (`edge.strict.gen.ts`) |

Workers API request validation MUST be wired from generated OpenAPI schemas. Response shape drift
is not currently verified by automated tests (see [OpenAPI §8](../packages/openapi.md#8-runtime-validation-policy)).

**Codegen pipeline:** `pnpm openapi:codegen` runs `scripts/orval-codegen.mjs`, which invokes
Orval, then openapi-typescript, then the strict contract generator. Output lands in `src/generated/orval/`.
Canonical generated artifacts:

| File | Producer | Contents |
|------|----------|----------|
| `edge.zod.ts` | Orval | Zod schemas for query params (`{Pascal}QueryParams`), path params (`{Pascal}Params`), request bodies (`{Pascal}Body`), and response types |
| `edge.types.ts` | openapi-typescript | Ambient TS types for all schemas and operations — primary source for error type shapes |
| `edge.errors.ts` | hand-written (stable) | Re-exports `ErrorResponse` and `RequestValidationError` from `edge.types.ts` — stable import bridge for downstream code |
| `edge.strict.gen.ts` | strict generator | `EdgeStrictHandlers` type (one required handler per operation) + `registerEdgeRoutes` function |

Orval is configured with `generateParamAndBodySchemas: true` (sets `override.zod.generate: { param: true, body: true }` in `createOrvalConfig`). These values are Orval's defaults; the flag is an explicit signal that the strict-gen pipeline depends on param and body symbols being present.

**v2 handler shape:** Every handler returns a `{ status, body }` discriminated union. Routes call `c.json(result.body, result.status as ContentfulStatusCode)`.

Handlers are defined as arrow functions in the `handlers` object in `src/index.ts` that `satisfies EdgeStrictHandlers`:

```typescript
const handlers = {
  createWidget: async ({ params, body }) => {
    const widget = await createWidgetUseCase(params.id, body);
    return { status: 200 as const, body: widget };
  },
} satisfies EdgeStrictHandlers;
```

Supported response shapes in generated result types:
- `{ status: 200; body: T }` — success response
- `{ status: 422; body: RequestValidationError }` — when 422 is declared in spec
- `{ status: number; body: ErrorResponse }` — when `default` response is declared in spec (non-operation-specific)

Composition root (`src/index.ts`) defines a `handlers` object that `satisfies EdgeStrictHandlers` and calls
`registerEdgeRoutes(app, handlers)`. Each route is validated using `zValidator` with the Orval-generated
Zod schemas (query params, path params, bodies → 422 on failure). Response types are inferred from schemas
but not validated at runtime.

Operations marked with `x-workers-handler-mode: manual` stay in `edge.yaml` but are intentionally excluded from
`EdgeStrictHandlers` and `registerEdgeRoutes`. These operations must be wired manually and are listed in
`MANUAL_OPERATIONS` for CI visibility.

---

## 5. Cloudflare Services

Available Cloudflare primitives for data and orchestration:

| Service         | Use Case                                  |
|-----------------|-------------------------------------------|
| Workers         | Cloudflare platform services, edge logic  |
| D1              | SQL database (SQLite at edge)             |
| KV              | Key-value storage (eventually consistent) |
| Durable Objects | Strongly consistent stateful coordination |
| Queues          | Asynchronous message processing           |
| R2              | Object/blob storage (S3-compatible)       |

Select primitives based on access patterns, consistency needs, and edge constraints.
This list highlights the most commonly used services, but it isn’t exhaustive.
---

## 6. Testing

| Tool                            | Role                                                                  |
|---------------------------------|-----------------------------------------------------------------------|
| Vitest                          | Test runner                                                           |
| @cloudflare/vitest-pool-workers | Workers-compatible test pool — tests run in simulated Workers runtime |

---

## 7. Code Quality

| Tool     | Role                                                  |
|----------|-------------------------------------------------------|
| ESLint   | Code linting (extends `@packages/config-eslint`)      |
| Prettier | Code formatting (extends `@packages/config-prettier`) |

---

## 8. Architecture Strategy

The `cloudflare/workers/api/` service is structured as a **modulith** — a single Worker composed of domain modules
sharing one D1
database, designed for future extraction into separate Workers via Service Bindings.

See [Modulith Rules](./modulith.md) for module layout, facade patterns, schema ownership, and architecture fitness
tests.

---

## 9. Logging & Observability

Use `@packages/workers-logging` for structured application logs.

Log events must use stable, descriptive names and flat JSON fields to keep Workers Logs indexing effective.

Do not log PII, secrets, or credentials.

Keep each log event within Cloudflare's 256 KB log size limit.

Configure Wrangler with `upload_source_maps = true` for services that rely on native Cloudflare exception stack mapping.

When native source mapping is required, unexpected server exceptions must be rethrown from `app.onError()` so they are
treated as uncaught by the runtime.

Use explicit responses or `HTTPException` for expected request failures.
