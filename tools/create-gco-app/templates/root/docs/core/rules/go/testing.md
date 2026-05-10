---
description: "Go backend testing strategy, Testcontainers, and coverage thresholds"
---
# Backend Testing Rules

**Last Updated:** 2026-03-15

---

## Table of Contents

1. [Test Pyramid](#1-test-pyramid)
2. [Test File Placement](#2-test-file-placement)
3. [Table-Driven Tests](#3-table-driven-tests)
4. [Assertion Conventions](#4-assertion-conventions)
5. [Testcontainers Pattern](#5-testcontainers-pattern)
6. [Integration Test Build Tag](#6-integration-test-build-tag)
7. [Cross-Module Test Boundaries](#7-cross-module-test-boundaries)
8. [Coverage Threshold](#8-coverage-threshold)
9. [Handler Testing](#9-handler-testing)
10. [Module Constructor Testing](#10-module-constructor-testing)
11. [E2E Testing](#11-e2e-testing)

---

## 1. Test Pyramid

| Level       | Tool                       | Database       | Run command                 |
|-------------|----------------------------|----------------|-----------------------------|
| Unit        | `go test` + testify        | No             | `go test ./...`             |
| Integration | `go test` + Testcontainers | Testcontainers | `go test -tags=integration` |
| E2E         | `go test` + `net/http`     | Testcontainers | `go test -tags=e2e`         |

Write unit tests by default. Use the `integration` build tag for integration tests. Use the `e2e`
build tag for end-to-end tests that hit the full running server.

---

## 2. Test File Placement

| Test type   | File                             | Location           | What it tests                                  |
|-------------|----------------------------------|--------------------|------------------------------------------------|
| Unit        | `internal/handler_test.go`       | `internal/`        | HTTP layer via `httptest.NewRecorder()`        |
| Unit        | `internal/service_test.go`       | `internal/`        | Service logic in isolation (mock repo)         |
| Integration | `internal/repository_test.go`    | `internal/`        | Repository + real Postgres via Testcontainers  |
| Integration | `internal/service_integ_test.go` | `internal/`        | Service + real DB + real repos (mock facades)  |
| Integration | `facade_test.go`                 | Module root        | Module's public API through `Module` struct    |
| E2E         | `e2e_test.go`                    | `backend/api/e2e/` | Full server, real HTTP requests, real database |

Unit and integration tests live inside modules. E2E tests live in a dedicated `e2e/` directory
at the service root, testing cross-module flows through the HTTP API.

---

## 3. Table-Driven Tests

Use table-driven tests for functions with multiple input/output combinations:

```go
func TestGetProject(t *testing.T) {
tests := []struct {
name    string
id      string
want    Project
wantErr error
}{
{name: "valid", id: "abc", want: Project{ID: "abc"}, wantErr: nil},
{name: "not found", id: "missing", want: Project{}, wantErr: apperr.KindNotFound},
}

for _, tt := range tests {
t.Run(tt.name, func (t *testing.T) {
got, err := svc.Get(ctx, tt.id)
// assertions...
})
}
}
```

---

## 4. Assertion Conventions

Use testify for assertions:

- `require.NoError(t, err)` — for setup steps (stop immediately on failure)
- `assert.Equal`, `assert.Contains`, `assert.JSONEq`, `assert.WithinDuration` — for checks
- `mock` sub-package — available for edge cases (external API clients), not the primary strategy

---

## 5. Testcontainers Pattern

Provision a fresh Postgres container per test package via `pkg/testutil.NewTestDB(t)`. Share the
container within a package and use transaction-per-test isolation (begin tx, run test, rollback).
Run goose migrations for all modules on container startup.

---

## 6. Integration Test Build Tag

Integration tests (DB-dependent) use Go build tags for separation:

```go
//go:build integration

package internal_test
```

- `go test ./...` runs unit tests only (default)
- `go test -tags=integration ./...` runs unit + integration tests
- `go test -tags=e2e ./...` runs E2E tests (full server + real database)
- CI runs unit + integration: `make test-cover` includes `-tags=integration`
- E2E runs separately in CI after deployment to staging

---

## 7. Cross-Module Test Boundaries

- Module A's tests must never call module B's internal functions (compiler-enforced via `internal/`).
- Cross-module dependencies are mocked via consumer-defined interfaces (
  see [Modulith Rules](./modulith.md#4-cross-module-communication-facades)).
- Mock the facade interface, not the concrete `Module` struct.

---

## 8. Coverage Threshold

90% line coverage, enforced by `make test-cover` (see `backend/api/Makefile` for the exact recipe).
The `-race` flag is always enabled to catch data races.

---

## 9. Handler Testing

Test handlers via `httptest.NewRecorder()` with mocked service:

- Mock the service layer, not the database
- Verify error responses use the standard JSON error format
- Do not test OpenAPI validation in handler tests (middleware handles it)

---

## 10. Module Constructor Testing

Test module constructors (`facade_test.go`) through the `Module` struct:

```go
func TestProjectModule(t *testing.T) {
pool := testutil.NewTestDB(t)
mod := projects.New(pool, pool, slog.Default())
// Test facade methods through mod...
}
```

Use Testcontainers pool for constructor tests that need a real database.
Use `slog.Default()` (or a test logger) for the logger parameter.

---

## 11. E2E Testing

E2E tests start the full server and make real HTTP requests against a real database:

```go
//go:build e2e

package e2e_test
```

- Start the full application (all modules wired, middleware applied) using Testcontainers for Postgres
- Make HTTP requests via `net/http` client — test the same API surface external consumers use
- Test cross-module flows (e.g., create a project, then create an invoice referencing it)
- Do not mock any internal layer — the point is testing the full stack
- **Auth**: Use a test JWT signing key (`pkg/testutil`). Configure the server to trust the test
  key's public half. Issue tokens with arbitrary claims per test — no external auth provider needed.
  This tests the full auth middleware (signature validation, claims, permissions) without an external auth provider
- Place all E2E tests in `backend/api/e2e/`
