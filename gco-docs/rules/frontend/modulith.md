---
description: "Frontend modulith architecture and component organization"
---
# Modulith Architecture

**Last Updated:** 2026-02-24

Scope: Astro frontend organized as domain modules under `src/modules/` with barrel exports, shared infrastructure
in `src/shared/`, and automated boundary enforcement.

---

## Table of Contents

- [1. Module Directory Layout](#1-module-directory-layout)
- [2. Public Surface via Barrel Export](#2-public-surface-via-barrel-export)
- [3. Import Conventions](#3-import-conventions)
- [4. Shared Infrastructure](#4-shared-infrastructure)
- [5. Infrastructure Modules](#5-infrastructure-modules)
- [6. Dependency Direction](#6-dependency-direction)
- [7. Pages and Layouts as Composition Roots](#7-pages-and-layouts-as-composition-roots)
- [8. Unit Test Co-location](#8-unit-test-co-location)
- [9. Architecture Fitness Tests](#9-architecture-fitness-tests)
- [10. Enforcement Mechanisms](#10-enforcement-mechanisms)
- [11. Adding a New Module](#11-adding-a-new-module)

---

## 1. Module Directory Layout

Every domain module lives in `frontend/src/modules/{module}/`.

**Required files:**

| File       | Role                                                 |
|------------|------------------------------------------------------|
| `index.ts` | Barrel export -- sole public surface for the module  |
| `types.ts` | Domain-specific TypeScript types and type re-exports |

**Standard subdirectories:**

| Directory     | Contents                                            |
|---------------|-----------------------------------------------------|
| `components/` | React components (`.tsx`) and co-located unit tests |
| `hooks/`      | React hooks (`.ts`) and co-located unit tests       |
| `lib/`        | API clients, utilities, and co-located unit tests   |

### Sub-Module Pattern

Modules may contain **sub-modules** recursively. Each sub-module follows the same conventions as its parent (own
`index.ts` barrel, `types.ts`, standard subdirectories). A directory is a sub-module if and only if it contains an
`index.ts` barrel; standard subdirectories (`components/`, `hooks/`, `lib/`) are not sub-modules.

**Depth limit:** Soft maximum of 3 levels. Deeper requires team discussion. Enforced via code review.

```
src/modules/orders/
  index.ts              # L1 barrel -- re-exports from ./items, ./history
  types.ts
  components/
  items/                # L2 sub-module
    index.ts            # L2 barrel -- re-exports from ./details
    types.ts
    components/
    hooks/
    lib/
    details/            # L3 sub-sub-module
      index.ts
      types.ts
      components/
```

Each parent barrel re-exports children via `export * from './{child}'`, chaining up to the top-level barrel.
External consumers always import from `@/modules/{module}` -- sub-module nesting is invisible at the import level.
Intra-module imports use relative paths at all nesting levels.

---

## 2. Public Surface via Barrel Export

`index.ts` is the sole importable surface. Cross-module consumers import from `@/modules/{module}`, never
deep-import (e.g., `@/modules/orders/items/components/ItemDetail` is prohibited).

Organize barrel exports with section comments. For modules with sub-modules, each barrel re-exports its
children via `export *`:

```typescript
// orders/index.ts (L1)
export { OrdersDashboard } from './components/OrdersDashboard';
export * from './items';

// orders/items/index.ts (L2)
export { ItemsList } from './components/ItemsList';
export { useItems } from './hooks/use-items';
export type { Item, ItemStatus } from './types';
export * from './details';

// orders/items/details/index.ts (L3)
export { ItemDetail } from './components/ItemDetail';
export type { ItemDetail as ItemDetailType } from './types';
```

---

## 3. Import Conventions

| Import type                        | Path style                           | Example                                               |
|------------------------------------|--------------------------------------|-------------------------------------------------------|
| Intra-module (same or nested)      | Relative path                        | `import { Order } from '../types'`                    |
| Intra-module (sibling sub-modules) | Relative path through sibling barrel | `import { Item } from '../items'`                     |
| Cross-module or pages/layouts      | `@/modules/{module}` barrel alias    | `import { useUsers } from '@/modules/users'`          |
| Shared infrastructure              | `@/shared/lib/{file}` alias          | `import { formatDate } from '@/shared/lib/date'`      |
| Generated API client               | `@/generated/clients/{service}` path | `import { getHealth } from '@/generated/clients/backend-api'` |

**Sibling sub-module convention:** Prefer importing from sibling barrels (e.g., `../items`) rather than reaching
into sibling internals. For cross-sub-module data access, prefer facade-style functions exported through the sibling
barrel. Code review convention, not tooling enforcement.

**Path alias:** `@/*` resolves to `./src/*` (configured in `tsconfig.json`, `astro.config.ts`, vitest configs).

---

## 4. Shared Infrastructure

`src/shared/lib/` contains framework-level utilities (e.g. `api-url.ts`).
Generated API clients live in `src/generated/clients/{component-name}/` — one directory per service listed
in the frontend component's `calls` in `packages/openapi/config.yaml`.
Shared infrastructure must not import from `@/modules/`. Dependency flows downward only.

---

## 5. Infrastructure Modules

Infrastructure modules provide cross-cutting capabilities that any domain module may import without creating a
prohibited dependency. Barrel-only enforcement still applies (deep imports are prohibited). The architecture fitness
test independently validates acyclicity via cycle detection.

Configured via `allowedInfraModules` in the ESLint `local/module-boundary` rule. Add modules that provide
cross-cutting infrastructure (e.g., authentication, app shell) to this list.

---

## 6. Dependency Direction

Modules form a directed acyclic graph. Circular dependencies are prohibited.

**Allowed:**

- Domain modules -> `@/shared/lib/` for shared utilities.
- Domain modules -> other modules' **barrel exports only** (via `@/modules/{module}`).

**Prohibited:**

- `src/shared/` -> any domain module.
- Circular dependencies between domain modules.

---

## 7. Pages and Layouts as Composition Roots

Astro pages (`src/pages/`) and layouts (`src/layouts/`) are thin composition shells -- no business logic.
They import from module barrels and shared infrastructure only.

---

## 8. Unit Test Co-location

Unit tests (`.unit.test.ts` / `.unit.test.tsx`) live alongside their source files inside module directories.

```
src/modules/orders/items/
  components/
    ItemsList.tsx
    ItemsList.unit.test.tsx
  hooks/
    use-items.ts
    use-items.unit.test.ts
```

Integration, E2E, and VRT tests remain in `frontend/tests/` since they test composed behavior across modules.

---

## 9. Architecture Fitness Tests

Static analysis tests in `src/architecture.unit.test.ts` validate module boundaries at build time.

| Test                            | What it catches                                                          |
|---------------------------------|--------------------------------------------------------------------------|
| Dependency direction            | Circular dependencies in `@/modules/` import graph (DFS cycle detection) |
| No deep cross-module imports    | Files in `src/modules/` importing `@/modules/{module}/specific`          |
| Shared infrastructure isolation | Files in `src/shared/` importing from `@/modules/`                       |

The scanner is **depth-agnostic**: module identity is the **first** path segment after `modules/` (e.g., `orders`),
so files at any sub-module depth are attributed to their top-level parent module. No changes needed for deeper nesting.

---

## 10. Enforcement Mechanisms

Module boundaries are enforced through defense in depth:

| Enforcement Layer    | Mechanism                                                                        | Config / Location                        |
|----------------------|----------------------------------------------------------------------------------|------------------------------------------|
| Editor + CI (ESLint) | `local/module-boundary` rule prevents deep cross-module imports                  | `frontend/eslint.config.js`              |
| Unit tests           | Architecture fitness test validates dependency direction and barrel-only imports | `frontend/src/architecture.unit.test.ts` |
| Code review          | Verify import conventions, module placement, barrel completeness                 | --                                       |

---

## 11. Adding a New Module

1. Create `src/modules/{module}/` with `index.ts` barrel and `types.ts`.
2. Add subdirectories as needed: `components/`, `hooks/`, `lib/`.
3. Export public surface through `index.ts` with section comments.
4. If the new module should be importable by all other modules (infrastructure module), add it to
   `allowedInfraModules` in `frontend/eslint.config.js`.
5. Architecture fitness test discovers new modules automatically via filesystem scan.

### Adding a Sub-Module (at Any Level)

1. Create the sub-module directory with `index.ts` barrel and `types.ts`.
2. Add subdirectories as needed: `components/`, `hooks/`, `lib/`.
3. Export public surface through the sub-module's `index.ts`.
4. Re-export from the parent barrel: `export * from './{sub}'`.
5. Verify the re-export chain is intact up to the top-level module barrel.
