---
description: "Workers modulith rules for multi-service architecture"
---
# Modulith Rules

**Last Updated:** 2026-04-05
**Overview:** [Modulith Overview](../../overview/cloudflare/workers-modulith.md) — architecture rationale, extraction scenarios, trade-offs


---

## Table of Contents

- [1. Module Directory Layout](#1-module-directory-layout)
- [2. Public Surface via Barrel Export](#2-public-surface-via-barrel-export)
- [3. Module vs Shared Infrastructure](#3-module-vs-shared-infrastructure)
- [4. Facade Functions](#4-facade-functions)
- [5. Contract Stability](#5-contract-stability)
- [6. Table Ownership & Schema Structure](#6-table-ownership--schema-structure)
- [7. No Cross-Module Direct Table Access](#7-no-cross-module-direct-table-access)
- [8. Foreign References Across Boundaries](#8-foreign-references-across-boundaries)
- [9. Dependency Direction](#9-dependency-direction)
- [10. App-Level Types (`env.ts`)](#10-app-level-types-envts)
- [11. Infrastructure vs Domain Code](#11-infrastructure-vs-domain-code)
- [12. Composition Root](#12-composition-root)
- [13. Middleware Ownership](#13-middleware-ownership)
- [14. Binding Management](#14-binding-management)
- [15. Unit Test Boundaries](#15-unit-test-boundaries)
- [16. Facade Contract Tests](#16-facade-contract-tests)
- [17. Architecture Fitness Tests](#17-architecture-fitness-tests)

---

## 1. Module Directory Layout

Every domain module lives in `cloudflare/workers/api/src/{module}/`.

**Flat module boundaries — no nested sub-modules.** Each module has one barrel (`index.ts`), one
public surface, one schema namespace. Sub-modules (with their own barrels or public contracts) are
not allowed — if a domain is distinct enough for its own contract, make it a top-level module. Flat
modules map 1:1 to potential separate Workers (via Service Bindings) for cleaner extraction.

**Internal subdirectories for organization are fine.** Complex domains can group related files:

```
src/sales/
  index.ts            # Barrel — sole public surface
  context.ts
  types.ts
  facade.ts           # Optional — cross-module API
  invoicing/          # Internal grouping — not a sub-module
    repository.ts
    routes.ts
  pipeline/
    repository.ts
    routes.ts
```

These subdirectories share the module's barrel and schema namespace. No separate `index.ts` per
subdirectory.

Consumers import from the barrel only (`@/sales`). Deep imports (e.g., `@/sales/invoicing/repository`) are prohibited.

**Required files:**

| File            | Role                                                                                               |
|-----------------|----------------------------------------------------------------------------------------------------|
| `index.ts`      | Barrel export — sole public surface                                                                |
| `context.ts`    | Extraction seam — reads Hono `Context`, produces plain typed object (required only for stateful modules) |
| `types.ts`      | Pure domain types and Zod schemas                                                                  |
| `repository.ts` | Data access. Imports from own schema only (required only for modules with data access) |
| `routes.ts`     | Hono sub-app wiring HTTP to domain logic                                                           |

Stateless modules MAY omit `context.ts` and `repository.ts` when they have no per-request context extraction and no
data-access responsibilities.

**Optional files:**

| File            | Role                                                                            |
|-----------------|---------------------------------------------------------------------------------|
| `facade.ts`     | Public API functions consumed by other modules (see [§ 4](#4-facade-functions)) |
| `{feature}.ts`  | Pure domain logic (e.g. `history.ts`). No framework imports                     |
| `test-utils.ts` | Test helpers specific to the module                                             |

---

## 2. Public Surface via Barrel Export

`index.ts` is the sole importable surface. Other modules import only from `@/{module}`, never deep-import
(e.g. `@/orders/items/repository` is prohibited).

Organize barrel exports with section comments:

```typescript
// users/index.ts
export {getUsersByIds} from './facade.js';
export {requireAuth, requirePermission} from './guards.js';
export type {AuthUser, AuthSession} from './types.js';
export {usersRoutes} from './routes.js';
```

---

## 3. Module vs Shared Infrastructure

A **module** must: (1) contain domain-specific business logic, and (2) expose HTTP routes or a public facade (or both).

**Shared infrastructure** (not modules): `env.ts` (Env type, AppBindings), `middleware/` (security headers),
`tests/helpers/` (test support).

---

## 4. Facade Functions

Cross-module data access uses typed facade functions exported from the owning module's barrel.

```typescript
// users/facade.ts
export async function getUsersByIds(
    db: D1Database, tenantId: string, ids: string[],
): Promise<UserSummary[]> { /* ... */
}
```

Rules:

1. Return plain serializable data — no Drizzle row types, no Hono context objects.
2. Accept minimum data needed — tenant ID, entity IDs. Not framework objects.
3. `D1Database` parameter is acceptable coupling while in-process.
4. Document as a cross-module contract.

---

## 5. Contract Stability

Facade function signatures are contracts. Changing them is a breaking change.

- Return types: explicitly declared named interfaces — not inferred from `$inferSelect`.
- Input parameters: simple scalars or well-defined input types.
- Adding optional parameters is non-breaking. Removing or changing types is breaking.

Define named types for facade inputs/outputs in the module's `types.ts`.

---

## 6. Table Ownership & Schema Structure

Every table belongs to one domain module. Table names carry a `domain__` prefix (e.g. `users__profile`).
Drizzle exports remain unprefixed: `export const profile = sqliteTable("users__profile", ...)`.

Schema separation: one file per domain in `cloudflare/d1/main/src/schema/{domain}.schema.ts`.
Cross-domain FK references use explicit imports from the owning domain's schema file.

Modules import tables from their own domain sub-path only:

```typescript
// src/orders/items/repository.ts — CORRECT
import {item, itemVariant} from '@d1/main/schema/orders';

// src/orders/items/repository.ts — VIOLATION
import {item, userProfile} from '@d1/main/schema';
```

**Rules for adding a new module:**

1. Create `cloudflare/d1/main/src/schema/{domain}.schema.ts`.
2. Re-export from `cloudflare/d1/main/src/schema/main/index.ts`.
3. Add `"./schema/{domain}"` export to `cloudflare/d1/main/package.json`.
4. Create `cloudflare/workers/api/src/{domain}/`.
5. Import tables from `@d1/main/schema/{domain}`.

---

## 7. No Cross-Module Direct Table Access

Never query another module's tables — cross-module data access goes through facade functions only.
Exceptions require documented justification and review approval.

| Enforcement Layer | Mechanism                                                                | Config                                        |
|-------------------|--------------------------------------------------------------------------|-----------------------------------------------|
| Editor + CI       | ESLint `local/schema-ownership` prevents importing other domains' tables | `cloudflare/workers/api/eslint.config.js`                |
| Architecture test | Fitness test validates import paths                                      | `cloudflare/workers/api/tests/architecture.unit.test.ts` |
| Database          | `domain__` table name prefix — ownership always visible                  | `cloudflare/d1/main/src/schema/*.schema.ts`              |
| Code review       | No raw SQL referencing other domains' `domain__` prefixed tables         | —                                             |

---

## 8. Foreign References Across Boundaries

When a table references an entity in another module (e.g. `orders__item.ownerId` → `users__profile.id`):

1. **Schema:** FK via `.references()` — the only acceptable cross-domain schema import.
2. **Runtime:** Store the foreign ID, never query the referenced table. Resolve via facade.
3. **API responses:** Return resolved references as a separate lookup object (`{ data, owners }` pattern).

---

## 9. Dependency Direction

Modules form a directed dependency graph. Circular dependencies are prohibited.

**Allowed:**

- Domain modules → `env.ts` for app-level types.
- Domain modules → other modules' **public exports only** (via barrel import).

**Prohibited:**

- `env.ts` → domain module runtime code.
- `middleware/` → any domain module.
- Circular dependencies between domain modules.

---

## 10. App-Level Types (`env.ts`)

`env.ts` is the single location for `Env` (Worker bindings + Zod validation) and `AppBindings` (Hono parameterization).
Domain types, business logic, guards, and middleware do NOT belong here.

---

## 11. Infrastructure vs Domain Code

| Category       | Files                                            | Portable on extraction? |
|----------------|--------------------------------------------------|-------------------------|
| Infrastructure | `routes.ts`, `context.ts`                        | Needs adaptation        |
| Domain         | `types.ts`, `repository.ts`, `facade.ts`, `*.ts` | Moves as-is             |

Keep business logic out of route handlers. Extract into pure domain function files when logic grows beyond
validate → call domain → call repository → format response.

---

## 12. Composition Root

Place all wiring in `src/index.ts` only: module mounting, middleware application, route registration.
No business logic in the composition root — purely wiring.

---

## 13. Middleware Ownership

| Middleware        | Owner         | Applied by                 |
|-------------------|---------------|----------------------------|
| `securityHeaders` | `middleware/` | Composition root (global)  |

Auth-related middleware (session validation, permission guards) belongs in the domain module that owns authentication,
not in shared infrastructure.

---

## 14. Binding Management

`Env` defined once in `src/env.ts`, validated with Zod. Modules access bindings via `c.env`, for example:

| Binding | Type       | Owner  | Used by       |
|---------|------------|--------|---------------|
| `DB`    | D1Database | Shared | All modules   |

When adding a new binding: update `Env`, `wrangler.toml`, and this table.

---

## 15. Unit Test Boundaries

Unit tests (`.unit.test.ts` co-located with source) test a single module in isolation.

- Pure domain functions — tested without mocks.
- Repository functions — in-memory D1 via `@cloudflare/vitest-pool-workers`.
- Route handlers — mock external modules (e.g. `vi.mock('@/users')`).

A unit test for module A must never call a real function from module B.

For cross-layer test placement guidance (when workers integration vs frontend integration vs E2E), see
[Frontend Testing Rules §7.1](../frontend/testing.md#71-test-placement-decision).

---

## 16. Facade Contract Tests

Each facade function must have dedicated tests validating its contract:

1. Set up minimum D1 state.
2. Call the facade function directly.
3. Assert return type shape and values.
4. Test edge cases (empty input, non-existent IDs).

---

## 17. Architecture Fitness Tests

**Module identity:** The scanner and ESLint `local/schema-ownership` rule derive module identity from the first
directory segment under `src/` (e.g., `src/orders/repository.ts` → `domain = 'orders'`).

| Test                    | What it catches                                                                                                  |
|-------------------------|------------------------------------------------------------------------------------------------------------------|
| Dependency direction    | Cycle detection in `@/{module}` import graph                                                                     |
| No deep imports         | Files outside `src/{module}/` importing `@/{module}/specific`                                                    |
| Cross-domain SQL        | String literals containing other domains' `domain__` prefixes                                                    |
| Schema import ownership | Importing tables from wrong domain's schema (module identity = first `src/` segment, e.g., `orders` not `items`) |
