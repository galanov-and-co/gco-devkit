---
description: "Add a new backend service (Go or Workers) including spec wiring, component registration, compose integration, and quality gates"
---

# Add Backend Service How-To

**Last Updated:** 2026-04-25
**Rule:** [OpenAPI Package Rules](../rules/packages/openapi.md)
**Overview:** [OpenAPI Package Overview](../overview/packages/openapi.md)

---

## When to Use

Use this procedure when adding a **new service boundary** — a new layer prefix, a new `dist/` artifact, and a new
component entry in `packages/openapi/config.yaml`. If you only need to add an endpoint to an existing service (Go or
Workers), see [Add API Endpoint](add-api-endpoint.md) instead.

---

## 1. Define the OpenAPI Spec

Create the source spec at `packages/openapi/<name>.yaml`. Use service sub-prefixed paths (no layer prefix in route keys):

```yaml
# packages/openapi/widgets.yaml
openapi: "3.1.0"
info:
  title: Widgets API
  version: "1.0.0"
paths:
  /b/widgets:
    get:
      operationId: getWidgets
      tags: [widgets]
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                $ref: "../common.yaml#/components/schemas/WidgetList"
```

Then register it in `packages/openapi/config.yaml`:

```yaml
components:
  # ... existing entries ...
  - name: widgets-api
    path: backend/widgets   # or cloudflare/workers/widgets
    api:
      openapi: widgets.yaml
      prefix: /api        # or /edge for a Workers service
      public: true        # set false to exclude from dist/frontend.yaml
```

Run the bundle step to validate and generate `dist/widgets.yaml`:

```bash
pnpm --filter @packages/openapi run build
```

---

## 2. Add Consumers via `calls`

If other components need to call the new service, add it to their `calls` list in `packages/openapi/config.yaml`.
For example, to give the frontend a typed client for the new service:

```yaml
  - name: frontend
    path: frontend
    calls: [backend-api, workers-api, widgets-api]  # add widgets-api here
```

Every entry in `calls` MUST reference an existing component name. The codegen runner generates a typed HTTP client
for each called component in the calling component's service directory.

---

## 3. Go Backend Service

### 3a. Codegen Config

Create `backend/<name>/oapi-codegen.yaml`:

```yaml
package: api
generate:
  models: true
  strict-server: true
  std-http-server: true
output: pkg/api/api.gen.go
output-options:
  skip-prune: true
```

### 3b. Makefile Targets

Add `openapi-codegen` and `openapi-codegen-check` targets to the service `Makefile`:

```makefile
openapi-codegen: ## Run code generators (oapi-codegen)
	oapi-codegen -config oapi-codegen.yaml ../../packages/openapi/dist/<name>.yaml
	cp ../../packages/openapi/dist/<name>.yaml pkg/api/spec.gen.yaml

openapi-codegen-check: ## Verify generated code is up to date
	@rm -rf /tmp/api-gen-check && mkdir -p /tmp/api-gen-check
	@cp -r pkg/api /tmp/api-gen-check/api 2>/dev/null || true
	@$(MAKE) openapi-codegen --no-print-directory 2>/dev/null
	@if ! diff -rq pkg/api /tmp/api-gen-check/api >/dev/null 2>&1; then \
		echo "generated code is out of date — run 'make openapi-codegen'"; \
		rm -rf /tmp/api-gen-check; \
		exit 1; \
	fi
	@rm -rf /tmp/api-gen-check
	@echo "generated code is up to date"
```

### 3c. Request Validation Middleware

Wire kin-openapi request validation in the service composition root. The middleware loads `pkg/api/spec.gen.yaml`
and rejects invalid requests with 422 before they reach handlers:

```go
// Loads the bundled spec committed at pkg/api/spec.gen.yaml
validator := httputil.NewOpenAPIValidator("pkg/api/spec.gen.yaml")
mux.Use(validator.ValidateRequest)
```

See the existing `backend/api` service for a working reference implementation.

### 3d. Compose Wiring

Add the service to `compose.server.yaml` (or a new include file):

```yaml
services:
  widgets-api:
    build:
      context: ./backend/widgets
      dockerfile: Dockerfile
      target: dev
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.widgets.rule=PathPrefix(`/api`)"
      - "traefik.http.services.widgets.loadbalancer.server.port=8080"
    develop:
      watch:
        - action: sync+restart
          path: ./backend/widgets
          target: /app
          ignore:
            - "**/*_test.go"
        - action: rebuild
          path: ./backend/widgets/go.mod
```

No host port is needed — Traefik routes traffic by path prefix. See [Dev Stack Overview](../overview/devops/dev-stack.md) for routing details.

---

## 4. Workers Service

### 4a. Orval Config

Create `cloudflare/workers/<name>/orval.config.ts`:

```typescript
import { defineConfig } from 'orval';

export default defineConfig({
  'workers-<name>': {
    input: {
      target: '../../../packages/openapi/dist/<name>.yaml',
    },
    output: {
      mode: 'single',
      client: 'zod',
      target: 'src/generated/orval/<name>.zod.ts',
    },
  },
});
```

### 4b. openapi-validator Hook

Copy `request-validator.ts` from the reference Workers service to `src/lib/api/request-validator.ts`.
This hook maps `@hono/zod-validator` failures to the project 422 error envelope. Always import `zValidator` from
this file — never from `@hono/zod-validator` directly.

### 4c. Codegen Post-Processor

Create `scripts/orval-codegen.mjs` to run Orval and the strict contract generator. Copy from the reference
implementation at `cloudflare/workers/api/scripts/orval-codegen.mjs`. Update the `--spec`, `--zod-import`,
`--env-import`, and `--output` arguments to match your service's paths.

### 4d. package.json Scripts

```json
{
  "scripts": {
    "openapi:codegen": "node scripts/orval-codegen.mjs",
    "openapi:codegen:check": "node scripts/generate-check.mjs"
  }
}
```

Copy `scripts/generate-check.mjs` from the reference Workers service.

### 4e. Route Wiring

Wire routes in `src/index.ts` using the strict contract layer:

```typescript
import type { EdgeStrictHandlers } from './generated/orval/<name>.strict.gen.js';
import { registerEdgeRoutes } from './generated/orval/<name>.strict.gen.js';

const handlers = {
  getWidgets: async (req) => getWidgetsHandler(req),
  // ... other handlers
} satisfies EdgeStrictHandlers;

registerEdgeRoutes(app, handlers);
```

`EdgeStrictHandlers` is generated from the spec — TypeScript enforces that every operation has a handler.

### 4f. Compose Wiring

Add the service to `compose.cloudflare.yaml` (or a new include file):

```yaml
services:
  workers-<name>:
    build:
      context: ./cloudflare/workers/<name>
      dockerfile: Dockerfile
      target: dev
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.workers-<name>.rule=PathPrefix(`/edge`)"
      - "traefik.http.services.workers-<name>.loadbalancer.server.port=8787"
    develop:
      watch:
        - action: sync
          path: ./cloudflare/workers/<name>/src
          target: /app/src
          ignore:
            - node_modules/
        - action: rebuild
          path: ./cloudflare/workers/<name>/package.json
```

---

## 5. Standalone Dev Proxy (Frontend)

If using `STANDALONE_DEV=true`, add a proxy entry in `frontend/astro.config.ts` for the new layer prefix so
local frontend dev can reach the new service without Docker:

```typescript
proxy: {
  '/api': { target: `http://localhost:${HOST_API_PORT}`, changeOrigin: true },
  '/edge': { target: `http://localhost:${HOST_WORKERS_PORT}`, changeOrigin: true },
  '/<new-prefix>': { target: `http://localhost:${HOST_NEW_PORT}`, changeOrigin: true },
},
```

---

## 6. Run Codegen

From repo root:

```bash
pnpm openapi:codegen
```

This pre-builds the OpenAPI package (lint → bundle → merge), then runs codegen for every component including the new
one. Commit all generated artifacts in the same change as the spec.

---

## 7. Verify Quality Gates

Run all affected facet gates:

```bash
# OpenAPI package
pnpm --filter @packages/openapi run quality:local

# New service (Go)
cd backend/<name> && make quality

# New service (Workers)
cd cloudflare/workers/<name> && pnpm quality:local

# If api.public: true, frontend types also update
cd frontend && pnpm quality:local
```

The CI `manifest-gate` job and the Lefthook `openapi-codegen-check` pre-commit hook run automatically;
no extra wiring is needed once `packages/openapi/config.yaml` is updated.
