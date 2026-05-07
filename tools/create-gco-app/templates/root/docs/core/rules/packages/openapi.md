---
description: "OpenAPI package structure, ownership model, and generation gates"
---

# OpenAPI Package Rules

**Last Updated:** 2026-04-25

**How-To:** [Add API Endpoint](../../how-to/add-api-endpoint.md) — spec-first workflow across Go, Workers, and frontend
**Overview:** [OpenAPI Package Overview](../../overview/packages/openapi.md) — component graph model, multi-facet codegen
pipeline, and per-platform enforcement

---

## 1. Source Layout

The OpenAPI contract MUST live in `packages/openapi/` with this source split:

- `common.yaml` for shared schemas
- `server.yaml` for Go-owned paths
- `edge.yaml` for Workers-owned paths

Do not add endpoint paths to `common.yaml`.

---

## 2. Component Config (`config.yaml`)

`packages/openapi/config.yaml` is the single source of truth for the component graph: which components exist,
which spec each owns, and which components each calls:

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

- `api.openapi`: source spec file name (e.g. `server.yaml`). Components without `api` are pure consumers.
- `api.prefix`: layer prefix prepended to spec paths by the generated client runtime (`/api` or `/edge`).
- `calls`: list of component names this component needs generated HTTP clients for.

All scripts (lint, bundle, codegen runner) discover specs and consumers from this config. Do not hardcode
component or spec names in scripts.

---

## 3. Dist Artifacts

Each component with an `api` block produces a `dist/<openapi-basename>.yaml` artifact. The package MUST commit all of them.

Bundled artifacts resolve cross-file `$ref`s (e.g. `./common.yaml#/...`) into a single self-contained document.

Current artifacts:

- `dist/server.yaml` — Go code generation and request-validation middleware
- `dist/edge.yaml` — Workers code generation and request-validation middleware

Generated artifacts MUST be committed in the same change as their source spec.

---

## 4. Path Prefix Policy

Server-side facet specs MUST keep unprefixed route keys (`/health`, not `/api/health` or `/edge/health`).

The `api.prefix` from `config.yaml` is prepended at request time by the generated client runtime — it is NOT
rewritten into spec paths. This allows clients to call through Traefik without duplicating the prefix in the spec.

---

## 5. Calls-Driven Client Generation

Each entry in a component's `calls` list MUST reference an existing component name in `config.yaml`. The codegen
runner generates a typed HTTP client for each called component inside the calling component's service directory.

Frontend clients are generated into `src/generated/clients/{component-name}/`. Do not hand-edit generated client
files.

---

## 6. Generation Workflow

All spec updates MUST run through the manifest runner from repo root:

```bash
pnpm openapi:codegen          # run codegen for all components
pnpm openapi:codegen:check    # drift check for all components
```

Do not hand-edit any `dist/*.yaml` file.

---

## 7. Consumer Inputs

Facet tooling MUST consume bundled `dist/` artifacts, not source files:

- Go backend uses `dist/server.yaml`
- Workers API uses `dist/edge.yaml`
- Frontend client generation uses the individual `dist/{name}.yaml` artifacts (one per called component)

---

## 8. Runtime Validation Policy

**Request validation** MUST be enforced at the service boundary at runtime:

- Go backend: kin-openapi `ValidateRequest` middleware; invalid requests rejected with 422.
- Workers API: Orval-generated Zod schemas via the project `zValidator` hook; invalid requests rejected with 422.

**Response validation** MUST NOT be performed at runtime.

Do not re-introduce `ValidateResponse` calls (Go) or response `safeParse` calls (Workers) in request handlers.

---

## 9. Workers Strict Contract Eligibility

Workers operations in `dist/edge.yaml` support two handler modes:

- strict mode (default) — operation has no `x-workers-handler-mode` extension
- manual mode — operation sets `x-workers-handler-mode: manual`

Strict mode operations generated through the strict contract pipeline (`dist/edge.yaml` -> `edge.strict.gen.ts`) MUST:

- define `operationId`
- define exactly one numeric `2xx` response code
- declare `application/json` content on that `2xx` response

Manual mode operations MUST:

- define `operationId`
- use `x-workers-handler-mode: manual`
- be excluded from `EdgeStrictHandlers` and `registerEdgeRoutes` generation

When manual operations exist, the generator MUST emit `MANUAL_OPERATIONS` in `edge.strict.gen.ts` for CI visibility.

Values other than `manual` for `x-workers-handler-mode` MUST fail generation with a descriptive error.

Operations with multiple `2xx` codes, no `2xx` code, or non-JSON `2xx` content MUST either use manual mode or fail
strict generation.

---

## 10. Error Envelope

Two distinct schemas are defined in `packages/openapi/common.yaml` for error responses:

### `RequestValidationErrorResponse` — 422 validation errors

Used on all `422` responses across Go and Workers. Has a required `fields` map:

```json
{
  "error": "<string>",
  "detail": "<human-readable summary>",
  "fields": {
    "<field>": "<message>"
  }
}
```

`fields` keys are dot-joined Zod issue paths. The special key `_root` is used when the issue path is empty (root-level
schema error, e.g. a union discriminant failure or a top-level `.refine()`).

The `error` string is implementation-defined per platform:

- Go backend: `"Unprocessable Entity"` (kin-openapi middleware, HTTP status text)
- Workers API: `"Validation error"` (project `zValidator` hook)

Workers API: the project `zValidator` hook (`src/lib/api/request-validator.ts`) maps `@hono/zod-validator` failures to
this envelope. Do not use `@hono/zod-validator` directly — always import from `request-validator.ts`.

### `ErrorResponse` — general errors

Used on `default` and other non-validation error responses (4xx/5xx). Has no `fields`:

```json
{
  "error": "<string>",
  "detail": "<human-readable summary>"
}
```

`detail` is optional and may be omitted. All spec `$ref`s MUST use the correct schema:

- 422 responses → `$ref: ./common.yaml#/components/schemas/RequestValidationErrorResponse`
- `default` / other error responses → `$ref: ./common.yaml#/components/schemas/ErrorResponse`
