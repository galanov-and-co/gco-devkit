---
description: "Code quality standards for Go backend services"
---
# Backend Code Quality

**Last Updated:** 2026-04-08

---

## Table of Contents

1. [Stdlib-First Policy](#1-stdlib-first-policy)
2. [golangci-lint Configuration](#2-golangci-lint-configuration)
3. [Error Handling](#3-error-handling)
4. [Dependency Injection](#4-dependency-injection)
5. [Function Argument Limit](#5-function-argument-limit)
6. [Layer Discipline](#6-layer-discipline-handler-service-repository)

---

## 1. Stdlib-First Policy

Prefer Go standard library over third-party packages. Add a dependency only when stdlib requires
significant boilerplate or lacks the capability entirely.

---

## 2. golangci-lint Configuration

Run golangci-lint on all Go code. Configuration uses `disable-all: true` with explicit opt-in across
eight categories (correctness, style, complexity, security, error handling, tool-specific, test hygiene,
broad quality). Do not modify linter selection without explicit verification.

Config: `backend/api/.golangci.yml`.

---

## 3. Error Handling

Three-layer error flow without leaking internal details:

| Layer      | Responsibility                                                           |
|------------|--------------------------------------------------------------------------|
| Repository | Returns raw errors (pgx, context)                                        |
| Service    | Wraps into domain errors: `apperr.NotFound("project not found", err)`    |
| Handler    | Delegates to `httputil.WriteError(w, r, err)` — maps kind to HTTP status |

Domain error kinds (`pkg/apperr/`):

| Kind             | HTTP Status | Usage                          |
|------------------|-------------|--------------------------------|
| `KindNotFound`   | 404         | Entity not found               |
| `KindConflict`   | 409         | Duplicate, version conflict    |
| `KindValidation` | 422         | Field-level validation failure |
| `KindForbidden`  | 403         | Authorization failure          |
| `KindInternal`   | 500         | Explicit internal error        |

Unknown errors (not wrapped in `apperr.Error`) become 500 with generic message.

JSON error response format:

```json
{
  "error": "Not Found",
  "detail": "project not found",
  "fields": null
}
```

---

## 4. Dependency Injection

Constructor injection. Explicit wiring in `cmd/main.go`. No framework, no container.

**Pattern:**

1. Initialize shared infrastructure (DB pool, logger, config, OIDC verifier, OpenAPI spec)
2. Construct each module's `Module` struct via `New()` constructor
3. Aggregate module facade methods into a `strictAPIServer` composition root, then wire via
   `api.HandlerFromMux(api.NewStrictHandler(strictServer, nil), mux)`

Cross-module dependencies are visible in `main.go`: `billing.New(replicaPool, primaryPool, projectsMod, logger)`.
The compiler enforces initialization order.

See [Modulith Rules](./modulith.md#11-composition-root) for composition root details.

---

## 5. Function Argument Limit

Limit functions to 3 or fewer parameters. Use an options struct when more are needed.

Exception: constructor functions (`New()`) may accept infrastructure dependencies (pools, logger,
other modules) as individual parameters since they document the dependency graph explicitly.

---

## 6. Layer Discipline (Handler, Service, Repository)

See [Modulith Rules](./modulith.md#13-handler-layer-rules) §13-15 for handler, service, and repository layer rules.

