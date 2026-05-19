---
description: "Modulith architecture pattern for Go backend"
---
# Modulith Rules

**Last Updated:** 2026-05-17

---

## Table of Contents

- [1. Module Directory Layout](#1-module-directory-layout)
- [2. Package Exports (Public Surface)](#2-package-exports-public-surface)
- [3. Module vs Shared Infrastructure](#3-module-vs-shared-infrastructure)
- [4. Cross-Module Communication (Facades)](#4-cross-module-communication-facades)
- [5. Contract Stability](#5-contract-stability)
- [6. Schema Ownership](#6-schema-ownership)
- [7. No Cross-Module Direct Table Access](#7-no-cross-module-direct-table-access)
- [8. Foreign References Across Boundaries](#8-foreign-references-across-boundaries)
- [9. Import Conventions](#9-import-conventions)
- [10. Dependency Direction](#10-dependency-direction)
- [11. Composition Root](#11-composition-root)
- [12. Middleware Ownership](#12-middleware-ownership)
- [13. Handler Layer Rules](#13-handler-layer-rules)
- [14. Service Layer Rules](#14-service-layer-rules)
- [15. Repository Layer Rules](#15-repository-layer-rules)
- [16. Testing Boundaries](#16-testing-boundaries)
- [17. Enforcement Mechanisms](#17-enforcement-mechanisms)
- [18. Extraction Readiness](#18-extraction-readiness)

---

## 1. Module Directory Layout

Place every domain module in `server/<service>/modules/{domain}/` as a self-contained unit with compiler-enforced boundaries:

```
server/<service>/modules/{domain}/
  facade.go           # Module struct, New() constructor, facade methods (StrictServerInterface methods)
  types.go            # Domain types used in facade signatures
  facade_test.go      # Contract tests (test through Module API)
  internal/           # Compiler-enforced private (only this module can import)
    handler.go        # HTTP handlers — implement StrictServerInterface methods, call service, return typed responses
    service.go        # Business logic — returns apperr.* domain errors
    repository.go     # Database access (sqlc-generated + custom dynamic queries)
    models.go         # Internal-only DTOs (optional)
    handler_test.go
    service_test.go
    repository_test.go
  data/
    queries/
      replica.sql     # Replica-safe reads (wired to db.Replica pool)
      primary.sql     # Writes + consistency-critical reads (wired to db.Primary pool)
    internal/db/
      replica/        # sqlc-generated from replica.sql (compiler-private)
      primary/        # sqlc-generated from primary.sql (compiler-private)
```

**Flat module boundaries — no nested sub-modules.** Each module has one facade, one public surface,
one schema namespace. Sub-modules (with their own facades or public contracts) are not allowed — if
a domain is distinct enough for its own contract, make it a top-level module.

**Internal subdirectories for organization are fine.** Complex domains (e.g., `sales`) can group
related files under `internal/`:

```
modules/sales/
  facade.go
  types.go
  internal/
    invoicing/        # Internal grouping — not a sub-module
      handler.go
      service.go
      repository.go
    pipeline/
      handler.go
      service.go
      repository.go
    commissions/
      handler.go
      service.go
```

These subdirectories are purely organizational — they share the module's facade, schema, and
`internal/` boundary. No separate public surface per subdirectory.

Every module MUST have: `facade.go`, `types.go`, `internal/` (handler, service, repository),
`data/queries/`, sqlc config blocks in `sqlc.yaml`, wiring in `cmd/main.go`.

Do not maintain a manual module registry. Let the Makefile auto-discover modules from the filesystem.

---

## 2. Package Exports (Public Surface)

The module's public surface is defined by two files at the module root:

- **`facade.go`** — exports the `Module` struct with `New()` constructor, named facade methods
  (e.g., `GetOwner`, `GetSummaries`), and methods satisfying `api.StrictServerInterface`
- **`types.go`** — exports domain types used in facade method signatures

Everything else lives in `internal/` and is compiler-enforced private.

**Export (capitalize) — in facade.go and types.go only:**

- `Module` struct and `New()` constructor
- Named facade methods on `Module` (including `api.StrictServerInterface` methods)
- Domain types used in facade signatures

**Compiler-enforced private (in internal/):**

- Handler, service, repository types and constructors
- Internal helper functions, internal-only DTOs
- sqlc-generated types (in `data/internal/db/` — double-private via nested `internal/`)

---

## 3. Module vs Shared Infrastructure

For a package to qualify as a **module**, it must: (1) contain domain-specific business logic, and
(2) expose `api.StrictServerInterface` methods or cross-module facade methods (or both) via its `Module` struct.

**Shared infrastructure** lives in `pkg/` — standard Go convention for importable packages:

| Package          | Purpose                                                      |
|------------------|--------------------------------------------------------------|
| `pkg/api`        | Generated API types from OpenAPI spec                        |
| `pkg/apperr`     | Domain error types (`Kind` enum, constructors)               |
| `pkg/httputil`   | HTTP helpers (error mapper, JSON writer, middleware helpers) |
| `pkg/dbutil`     | Database helpers (`ArgBuilder` for dynamic queries)          |
| `pkg/middleware` | Global HTTP middleware                                       |
| `pkg/config`     | Configuration struct + loader                                |
| `pkg/database`   | Connection pool setup (two-pool `DB` struct)                 |
| `pkg/testutil`   | Test helpers (Testcontainers setup, test DB)                 |

Shared infrastructure must never import from `modules/`. Dependency flows downward only.

---

## 4. Cross-Module Communication (Facades)

Each module exposes a `Module` struct in `facade.go` with named facade methods as its cross-module API:

```go
type Module struct {
svc     *internal.Service
handler *internal.Handler
}

func New(replicaPool, primaryPool *pgxpool.Pool, logger *slog.Logger) *Module {
repo := internal.NewRepository(replicaPool, primaryPool)
svc := internal.NewService(repo, logger.With("module", "projects"))
handler := internal.NewHandler(svc)
return &Module{svc: svc, handler: handler}
}

func (m *Module) GetOwner(ctx context.Context, projectID string) (string, error) {
return m.svc.GetOwner(ctx, projectID)
}
```

The **consumer defines a narrow interface** satisfied by `*Module` (Go structural typing):

```go
type ProjectQuerier interface {
GetOwner(ctx context.Context, projectID string) (string, error)
}
```

`main.go` wires the concrete `Module`:

```go
projectsMod := projects.New(replicaPool, primaryPool, logger)
billingMod := billing.New(replicaPool, primaryPool, projectsMod, logger)
```

**Rules:**

1. Consumer defines the interface — the provider's `Module` satisfies it implicitly
2. Narrow interfaces — only the methods the consumer needs. One method is ideal
3. Return plain types — no pgx rows, no framework types. Domain structs or primitives
4. No cross-module internal imports (compiler-enforced)

---

## 5. Contract Stability

Facade methods on `Module` are the contract surface between modules:

- **Adding a method** to `Module` is non-breaking (consumers define their own narrow interfaces)
- **Adding a method** to a consumer-defined interface is breaking. Prefer a new interface
- **Input/output types** must be explicitly defined named types, not anonymous structs
- Return types are defined in the provider's `types.go`. Input types can be primitives or named
  types from either side
- Consumer-defined interfaces live in the consuming module's `internal/`

---

## 6. Schema Ownership

Assign each module a dedicated Postgres schema named after the module. SQL schema definitions and
migrations live in the **Postgres DB resource** at `server/postgres/<db>/`, not inside the Go module.

| Module     | Schema     | Version table            | Schema file                                          |
|------------|------------|--------------------------|------------------------------------------------------|
| `projects` | `projects` | `projects.goose_version` | `server/postgres/<db>/projects/schema.sql`           |
| `billing`  | `billing`  | `billing.goose_version`  | `server/postgres/<db>/billing/schema.sql`            |
| `users`    | `users`    | `users.goose_version`    | `server/postgres/<db>/users/schema.sql`              |

Create the schema (`CREATE SCHEMA {schema}`) in the first migration under `server/postgres/<db>/{schema}/migrations/`.

Each module's `sqlc.yaml` `schema:` path points to the DB resource's schema file:
```yaml
schema: "../../postgres/main/projects/schema.sql"
```

sqlc parses the schema SQL to build its type catalog, ensuring generated code can only access
tables whose definitions are referenced in that module's sqlc config.

---

## 7. No Cross-Module Direct Table Access

Never query another module's schema directly. Cross-module data access goes through facade
methods on `Module` only ([section 4](#4-cross-module-communication-facades)).

| Enforcement layer | Mechanism                                                                                                                            |
|-------------------|--------------------------------------------------------------------------------------------------------------------------------------|
| sqlc codegen      | Each module's sqlc config references only its own schema in the Postgres DB resource — generated code physically cannot access other modules' tables |
| Go compiler       | `modules/{domain}/data/internal/db/` — compiler prevents external import                                                             |
| Go compiler       | `modules/{domain}/internal/` — compiler prevents external import                                                                     |
| Postgres          | Per-module schemas — ownership is structurally visible                                                                               |
| Code review       | No raw pgx SQL referencing other modules' schemas                                                                                    |

---

## 8. Foreign References Across Boundaries

When a table references an entity in another module (e.g., `billing.invoice.project_id` ->
`projects.project.id`):

1. **Schema:** Store the foreign ID as a column. Use cross-schema FK constraints for data integrity
   (e.g., `REFERENCES projects.projects(id)`). FKs are trivial to discover and drop at extraction
   time (`pg_constraint` query + `ALTER TABLE DROP CONSTRAINT`)
2. **Runtime:** Resolve via facade methods. Store the ID, call the owning module's facade to get
   associated data
3. **API responses:** Return resolved references as a separate lookup (e.g., `{ invoices, projects }`)

---

## 9. Import Conventions

Go's package import paths are the module boundary mechanism. The `internal/` directory convention
provides compiler-enforced visibility control.

| Import type                 | Path pattern                                             |
|-----------------------------|----------------------------------------------------------|
| Cross-module (facade/types) | `import "app/modules/projects"`                          |
| Shared infrastructure       | `import "app/pkg/apperr"`                                |
| Intra-module (same package) | No import needed — same package                          |
| Module's own internal code  | `import "app/modules/projects/internal"`                 |
| Module's own sqlc-generated | `import "app/modules/projects/data/internal/db/replica"` |

**Prohibited imports (compiler-enforced):**

- `app/modules/{other}/internal` — compiler blocks cross-module internal imports
- `app/modules/{other}/data/internal/db/` — compiler blocks cross-module sqlc imports
- Circular module imports — Go compiler detects and rejects import cycles

---

## 10. Dependency Direction

Modules form a directed acyclic graph. Circular dependencies are prohibited.

**Allowed:**

- Modules -> shared infrastructure (`pkg/apperr`, `pkg/httputil`, `pkg/dbutil`, etc.)
- Modules -> other modules' facade methods and types (from `facade.go` and `types.go`)
- `cmd/main.go` -> everything (composition root)

**Prohibited:**

- Shared infrastructure (`pkg/*`) -> any module
- `pkg/middleware/` -> any module
- Circular dependencies between modules (compiler-enforced)
- Module -> another module's `internal/` (compiler-enforced)
- Module -> another module's `data/internal/db/` (compiler-enforced)

---

## 11. Composition Root

Place all wiring in `cmd/main.go` only:

- Initialize shared infrastructure here (config, DB pool, logger, OIDC verifier)
- Construct `Module` structs via `New()` with their dependencies here
- Wire cross-module dependencies here (`*Module` values passed to other modules' constructors)
- Aggregate all module facade methods into a `strictAPIServer` struct satisfying `api.StrictServerInterface`
- Wire generated `api.HandlerFromMux(api.NewStrictHandler(strictServer, nil), mux)` for routing
- Apply global middleware here

No business logic in `main.go`. Purely wiring and startup.

---

## 12. Middleware Ownership

| Middleware         | Owner            | Applied by            |
|--------------------|------------------|-----------------------|
| Request ID         | `pkg/middleware` | `main.go` (global)    |
| Structured logging | `pkg/middleware` | `main.go` (global)    |
| OTel tracing       | `pkg/middleware` | `main.go` (global)    |
| Recovery           | `pkg/middleware` | `main.go` (global)    |
| Security headers   | `pkg/middleware` | `main.go` (global)    |
| Rate limiting      | `pkg/middleware` | `main.go` (global)    |
| OpenAPI validation | `pkg/httputil`   | `main.go` (global)    |
| JWT validation     | `pkg/httputil`   | `main.go` (per-route) |

Domain-specific authorization belongs in the service layer, not in middleware.

---

## 13. Handler Layer Rules

Handlers live in `modules/{domain}/internal/` and are compiler-private. The module's `facade.go`
delegates to them to implement `api.StrictServerInterface` methods. Generated `api.HandlerFromMux`
in `cmd/main.go` wires routing — no per-module route registration.

Handlers are thin: receive typed `api.GetXxxRequestObject` -> call service -> return typed
`api.GetXxxYYYJSONResponse` (or error). The strict handler framework serializes and sets status codes.

- No direct database calls in handlers
- No business logic in handlers
- Accept `(ctx context.Context, req api.GetXxxRequestObject)` and return `(api.GetXxxResponseObject, error)`
- Return typed response objects (e.g., `api.GetHealth200JSONResponse`, `api.GetHealth503JSONResponse`)
- Return `nil, fmt.Errorf(...)` for unexpected failures — the framework writes a 500
- Field-level validation handled by `kin-openapi` middleware before the handler

---

## 14. Service Layer Rules

Services live in `modules/{domain}/internal/` and are compiler-private. Cross-module access goes
through facade methods on `Module`.

The service layer contains all business logic. HTTP-unaware and database-unaware.

- No `http.Request`, `http.ResponseWriter`, or HTTP status codes
- No direct pgx calls — delegate to the repository
- Return `apperr.*` domain errors for expected failures
- Return `fmt.Errorf("context: %w", err)` for unexpected failures (become 500s)
- Accept `context.Context` as the first parameter
- Transaction boundaries are owned by the service layer
- Cross-module transactions are prohibited (use eventual consistency)

---

## 15. Repository Layer Rules

Repositories live in `modules/{domain}/internal/` and are compiler-private.

- Use sqlc-generated code for static queries
- Use raw pgx with `ArgBuilder` for dynamic queries
- Return domain types (from `internal/models.go`), not sqlc row types
- Accept `context.Context` as the first parameter
- Accept `DBTX` interface for transaction support
- No business logic — pure data access

---

## 16. Testing Boundaries

| Test type   | File                          | Location    | Scope                      |
|-------------|-------------------------------|-------------|----------------------------|
| Contract    | `facade_test.go`              | Module root | Test through `Module` API  |
| Unit        | `internal/service_test.go`    | `internal/` | Service logic in isolation |
| Unit        | `internal/handler_test.go`    | `internal/` | HTTP layer via `httptest`  |
| Integration | `internal/repository_test.go` | `internal/` | Repository + real Postgres |

- Module A's tests must never call module B's internal functions (compiler-enforced)
- Cross-module dependencies mocked via consumer-defined interfaces
- Integration tests use Testcontainers — each test package gets a fresh Postgres container
- Build tag `integration` separates DB-dependent tests

See [Testing Rules](./testing.md) for full testing conventions.

---

## 17. Enforcement Mechanisms

Module boundaries are enforced through defense in depth, with the **Go compiler as the primary
mechanism**:

| Enforcement layer | Mechanism                                                        | What it catches                            |
|-------------------|------------------------------------------------------------------|--------------------------------------------|
| Go compiler       | `internal/` boundary at two levels                               | Cross-module access (compile error)        |
| Go compiler       | Import cycle detection                                           | Circular dependencies (compile error)      |
| golangci-lint     | Strict config                                                    | Code quality, unused code, security        |
| Architecture test | Import path scanning via `go/ast`                                | Facade leakage, infra->module, consistency |
| Makefile          | `MODULES` auto-discovery                                         | No manual registry to forget               |
| Code review       | Verify facade patterns, schema boundaries, transaction ownership | Subtler architectural violations           |

---

## 18. Extraction Readiness

Design modules for extraction readiness. The `Module` struct is the extraction seam — consumer-defined
interfaces allow swapping in-process calls for network clients without changing callers.
