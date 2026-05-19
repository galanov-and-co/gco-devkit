---
description: "Go backend technology stack and library choices"
---
# Backend Tech Stack

**Last Updated:** 2026-05-17

---

Project-level constraints are defined in [Project Tech Stack](../tech-stack.md).

---

## 1. Language and Tooling

| Tool               | Role                                                                              |
|--------------------|-----------------------------------------------------------------------------------|
| Go (latest stable) | Use as the sole backend language. Stdlib-first policy. Version pinned in `go.mod` |
| `net/http`         | Use for HTTP routing (method patterns). No web framework                          |
| `make`             | Use for build orchestration. Run all commands from `backend/api/`                 |

---

## 2. Database and Query Layer

| Tool          | Role                                     |
|---------------|------------------------------------------|
| PostgreSQL    | Primary database                         |
| pgx (pgxpool) | Postgres driver with connection pooling  |
| sqlc          | Codegen for static SQL queries           |
| Raw pgx       | Dynamic queries with `ArgBuilder` helper |

Implement the two-pool pattern: place read queries in `replica.sql` (wired to `db.Replica`), write queries and
consistency-critical reads in `primary.sql` (wired to `db.Primary`). Enforce at compile time via separate sqlc configs.

SQL schema definitions and migrations live in the **Postgres DB resource** at `server/postgres/<db>/`,
not inside the Go module. Each module's sqlc config points to its schema file in the DB resource:
`schema: "../../postgres/main/{module}/schema.sql"`.

---

## 3. Migrations

| Tool       | Role                                                                  |
|------------|-----------------------------------------------------------------------|
| goose (v3) | Per-module schemas, timestamp naming, advisory locking, embed support |

Migrations live in the Postgres DB resource at `server/postgres/<db>/{schema}/migrations/`.
Each module maps to one named schema (`CREATE SCHEMA {domain}` in the first migration).
Use a per-schema version table: `{domain}.goose_version`.

---

## 4. API Types and Validation

| Tool           | Role                                                                                 |
|----------------|--------------------------------------------------------------------------------------|
| `oapi-codegen` | Spec-first: OpenAPI spec to Go types + strict server interface. Shared in `pkg/api/` |
| `kin-openapi`  | Spec-driven request validation middleware                                            |

API design is spec-first. The OpenAPI spec is the source of truth for request/response types.
Field-level request validation is defined in the spec and enforced by middleware before handlers;
invalid requests are rejected with 422. Complex business validation belongs in the service layer.
Response shape drift is not currently verified by automated tests (see [OpenAPI §8](../packages/openapi.md#8-runtime-validation-policy)).

`oapi-codegen` is configured with `strict-server: true` and `std-http-server: true`, generating:
- `StrictServerInterface` — typed handler interface where missing a method is a compile error
- Typed request/response objects per operation (e.g., `GetHealth200JSONResponse`, `GetHealth503JSONResponse`)
- `HandlerFromMux` — generated routing wired in `cmd/main.go`
- `NewStrictHandler` — adapts `StrictServerInterface` to `ServerInterface` for routing

Module facades implement the relevant methods of `StrictServerInterface`. `cmd/main.go` aggregates
all module facade methods into a single `strictAPIServer` struct that satisfies the full interface.

---

## 5. Authentication

| Tool                | Role                                    |
|---------------------|-----------------------------------------|
| `coreos/go-oidc`    | OIDC discovery, JWKS fetching + caching |
| `golang-jwt/jwt/v5` | Token parsing, signature verification   |

Provider-agnostic JWT validation. One config value (`AUTH_ISSUER_URL`) differs between providers.

---

## 6. Configuration

| Tool           | Role                                                          |
|----------------|---------------------------------------------------------------|
| `caarlos0/env` | Env-only config, struct tags, fail-fast validation at startup |

---

## 7. Observability

| Tool              | Role                                                          |
|-------------------|---------------------------------------------------------------|
| `slog` (stdlib)   | Use for structured JSON logging, trace-correlated             |
| OpenTelemetry SDK | Use for vendor-neutral tracing, export to Tempo               |
| Prometheus client | Use for metrics via `/metrics` endpoint scraped by Prometheus |

---

## 8. Error Handling

| Package        | Role                                                          |
|----------------|---------------------------------------------------------------|
| `pkg/apperr`   | Domain error types (`Kind` enum, constructors) — HTTP-unaware |
| `pkg/httputil` | Centralized HTTP error mapper, JSON response writer           |

See [Code Quality](./code-quality.md#3-error-handling) for the three-layer error flow and domain error kinds.

---

## 9. Code Quality

| Tool          | Role                       |
|---------------|----------------------------|
| golangci-lint | Meta-linter, strict config |
| `gofmt`       | Code formatting            |
| `goimports`   | Import organization        |

See [Code Quality Rules](./code-quality.md) for linter configuration and enabled linters.

---

## 10. Testing

| Tool           | Role                                           |
|----------------|------------------------------------------------|
| `go test`      | Stdlib test runner                             |
| testify        | Assertions (`assert`, `require`) and mocks     |
| Testcontainers | Real Postgres containers for integration tests |

See [Testing Rules](./testing.md) for test pyramid, conventions, and coverage thresholds.

---

## 11. Architecture Strategy

Structure each Go service as a modulith. See [Modulith Rules](./modulith.md) for module layout, facade patterns,
schema ownership, and architecture fitness tests.

---

## 12. Quality Gates

All quality gates run via `make quality` from `backend/api/`. Individual gate targets are defined in the Makefile.

---

## 13. Shared Infrastructure Packages

Shared infrastructure lives in `backend/api/pkg/`. Shared code must never import from `modules/` — dependency flows
downward only.

See [Modulith Rules](./modulith.md#3-module-vs-shared-infrastructure) for the package inventory.
