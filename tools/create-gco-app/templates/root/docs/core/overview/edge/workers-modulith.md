---
description: "Workers modulith architecture and multi-service patterns"
---
# Modulith Overview

**Last Updated:** 2026-02-24
**Rule:** [Modulith Rules](../../rules/workers/modulith.md)

---

## Architecture Overview

The API modulith is a single Cloudflare Worker (`cloudflare/workers/api/`) composed of multiple domain modules sharing a single
D1 database. These principles maintain clean module boundaries today and enable extraction of any module into a
standalone Worker via [Service Bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)
in the future.

**Design constraints:**

- **Communication model:** Synchronous public API functions (module facades). No async event bus.
- **Extraction driver:** Scale and performance — specific modules may need independent scaling.
- **Shared data:** Call the owning module's public API. Accept in-process cost today; accept network cost on extraction.
- **Stack:** Cloudflare Workers, Hono, D1/Drizzle ORM, KV.

---

## Module Directory Layout — Rationale

**Why `context.ts` matters.** It is the extraction seam. Today it reads context variables injected by middleware
(e.g. `c.get('user')`). On extraction, only this file changes — e.g., it reads an `X-Tenant-Id` header injected by a
gateway instead.

**Pros:** Consistent structure; single-file extraction seam keeps blast radius small.
**Cons:** More files per module even for small modules; route handlers sometimes end up as thin orchestrators.

---

## Public Surface — Trade-offs

**Pros:** Prevents accidental coupling. Extraction boundaries visible in a single file.
**Cons:** Internal exports for testing create a gray area. Requires discipline not to add internal symbols to the
public section.

When module count exceeds 4-5, consider separate entry points (e.g. `@/users/internal` for test-only imports).

---

## Facade Functions — Extraction Path

Each facade function maps 1:1 to a future Service Binding endpoint. The function signature defines the request shape;
the return type defines the response shape. Named types in `types.ts` become the wire format on extraction.

**Today (in-process):**

```typescript
// users/facade.ts
export async function getUsersByIds(
    db: D1Database, tenantId: string, ids: string[],
): Promise<UserSummary[]> { /* queries users__profile */
}
```

```typescript
// orders/items/routes.ts — consumes via barrel
import {getUsersByIds} from '@/users';

const owners = await getUsersByIds(c.env.DB, tenantId, ownerIds);
```

**After extraction (Service Binding):**

```typescript
// orders/items/users-client.ts — replaces direct import
export async function getUsersByIds(
    usersService: Fetcher, tenantId: string, ids: string[],
): Promise<UserSummary[]> {
    const res = await usersService.fetch('/internal/users-by-ids', {
        method: 'POST', body: JSON.stringify({tenantId, ids}),
    });
    return res.json();
}
```

**Trade-off:** `D1Database` parameter gives the caller access to the raw handle — protection is at the import level
(ESLint schema-ownership), not runtime. On extraction it becomes `Fetcher`.

---

## Foreign References — Extraction Scenario

When tables move to separate databases:

- Remove `.references()` from the schema (the ID column remains).
- Replace FK integrity with application-level validation (facade returns empty for unknown IDs).
- Foreign IDs become soft references resolved via Service Binding calls.

Accept schema-level FKs while in-process for data integrity.

---

## Extraction Playbook

**Dependency ordering:** Modules (or sub-module trees) with no inbound dependencies extract first. Modules others
depend on extract last or expose a Service Binding interface. Extraction can happen at any level — a top-level module,
a sub-module tree, or even a deeply nested sub-module that has grown complex enough to warrant its own Worker.

```
      env.ts  (AppBindings, Env)
         ^  ^
         |  |
       users  orders
         ^      |
         |______|   (orders depends on users)
```

**Composition root:** Remove the extracted module's route registration. Optionally add a Service Binding proxy route
if the frontend needs the same URL path.

**Auth middleware:** On auth module extraction, becomes a lighter JWT/token validator. Each Worker validates tokens
independently via Service Binding call to the auth service.

**Bindings:** Extracted Worker's `Env` contains only its own bindings plus Service Bindings to dependencies.

**Contract tests:** Facade contract tests become the spec for the Service Binding's HTTP endpoint — if the test
passes, the facade is correct whether called in-process or over HTTP.
