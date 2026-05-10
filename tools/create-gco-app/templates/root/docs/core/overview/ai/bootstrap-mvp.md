---
description: "MVP spec format, validation checklist, and generated plan structure"
---
# Bootstrap MVP Overview

**Last Updated:** 2026-03-30
**How-To:** [Bootstrap MVP How-To](../../how-to/ai/bootstrap-mvp.md)

---

This document defines the standard format for `docs/product/mvp-spec.md` and documents the conventions used by
`/bootstrap-mvp` when generating and executing an MVP from a natural language description.

The relationship between this document and `mvp-spec.md` mirrors the relationship between
the [plan format specification](../../how-to/ai/plan.md#plan-format-specification) and `plan.md`: this document is the
specification; `mvp-spec.md` is the artifact produced from it.

---

## Pipeline Overview

`/bootstrap-mvp` collapses the full product development pipeline into a single input:

```
/bootstrap-mvp "A task manager with projects and due dates"
```

It produces:

1. `docs/product/mvp-spec.md` — a structured product spec (reviewed by user)
2. `docs/planning/YYYYMMDD-mvp-{slug}/plan.md` — a multi-phase implementation plan
3. A fully executed plan via the execute-plan procedure — implementation, review cycles, commits, PR, CI

---

## MVP Spec Format

Every `docs/product/mvp-spec.md` must follow this template. Sections marked *(optional)* may be omitted when their
content is trivially derivable — all other sections are mandatory.

```markdown
# MVP Spec: [App Name]

**Created:** YYYY-MM-DD
**Status:** Draft | Approved
**Source description:** "[exact original input passed to /bootstrap-mvp]"

---

## App Identity

[1-2 paragraphs. Answer: what is this, who uses it, what core problem does it solve?]

---

## Core Entities

| Entity | Key Fields | Constraints |
|--------|------------|-------------|
| [name] | id, [fields with types], createdAt | [nullability, enums, uniqueness] |

Guidelines:
- `id` is always `TEXT PRIMARY KEY` (Drizzle: `text('id').primaryKey()`)
- `createdAt` is always `INTEGER NOT NULL` (Unix timestamp: `integer('created_at').notNull()`)
- One row per entity. Foreign key columns appear in the child entity (e.g., `projectId` on Task, not on Project)

---

## Relationships *(optional)*

[Bullet list: "Entity A → Entity B: one-to-many (entityBId FK on entity_b table)"]

Omit this section when all relationships are evident from FK columns in Core Entities.

---

## API Surface

| Method | Path | Purpose | Auth Required |
|--------|------|---------|---------------|
| GET | /[resource] | List resources | [yes/no/stub] |
| POST | /[resource] | Create resource | [yes/no/stub] |
| GET | /[resource]/:id | Get one | [yes/no/stub] |
| PATCH | /[resource]/:id | Update | [yes/no/stub] |
| DELETE | /[resource]/:id | Delete | [yes/no/stub] |

Guidelines:
- REST conventions. Nested routes for child resources: `/projects/:id/tasks`
- Every endpoint must have a corresponding Zod request schema and response schema
- Auth column reflects the decision made in the Auth Scope section below

---

## Response & Error Conventions

**Success envelope:** `{ data: T }` or `{ data: T[] }` for list endpoints
**Error envelope:** `{ error: { code: string, message: string } }`
**HTTP status codes:** 200 (success), 201 (created), 400 (validation), 404 (not found), 500 (server error)

[Override any defaults above if the app needs different conventions. These conventions are the contract between
the API layer (Phase 2) and MSW handlers (Phase 3) — both must produce identical response shapes.]

---

## Pages

| Path | Title | Component Type | Notes |
|------|-------|----------------|-------|
| / | [name] | Astro | [landing/redirect/etc.] |
| /[resource] | [name] | Astro + React Island | [list view, interactive] |
| /[resource]/[id] | [name] | Astro + React Island | [detail view] |

Component type selection rules (see Section 4 below).

---

## Auth Scope

**Decision:** Include | Stub | Excluded

[Explain the decision. If Include: describe the mechanism (session cookie, JWT header) and which endpoints require
auth. If Stub: describe what the stub does (pass-through middleware). If Excluded: explain why auth is out of scope.]

---

## MVP Acceptance Criteria

- [ ] [One criterion per entity/feature. Must be concrete and testable.]
- [ ] All API endpoints return correct HTTP status codes and JSON shapes
- [ ] All quality gates pass for both frontend and workers facets
- [ ] App runs locally with `pnpm stack:up`

---

## Out of Scope

[Explicit list of things deliberately NOT built in this MVP. Be specific.]

---

## Infrastructure Requirements *(optional)*

**D1 databases:** main-db (default — required)
**Additional bindings:** [KV namespace, Queue, R2 bucket — only if needed. "None" if not.]

[Note: D1 database IDs must be set in `wrangler.toml` before deployment. Run `create-gco-app check` to identify
remaining placeholder values. Local development uses Miniflare's in-memory D1 and does not require real database IDs.]

Omit this section for standard CRUD MVPs — defaults to main-db only with no extra bindings.
```

---

## Auth Signal Detection

When generating a spec from a description, the architect subagent makes the auth scope decision based on signals in the
description. This decision appears in the "Auth Scope" section and is explicitly reviewable by the user.

### Include auth when the description contains:

- Explicit auth signals: "user accounts", "login", "register", "sign in", "sign up", "authenticated"
- Per-user data signals: "my tasks", "user's projects", "personal", "per-user", "ownership"
- Multi-user signals: "team", "members", "roles", "permissions", "sharing"

### Stub auth (pass-through middleware) when:

- The description has no user/account signals
- The description has entities but no user context (e.g., "a catalog of products")
- The word "public" appears without user context

### Exclude auth when:

- The description is explicitly about a public-facing, read-only tool
- The user explicitly says "no auth" or "public only"

**Stub implementation**: A middleware that injects a fixed `userId = "dev-user"` into the context. This allows
all per-user queries to work locally without real authentication. The stub is clearly marked with a
`// TODO: Replace with real authentication` comment.

---

## Component Type Selection (Astro vs React Island)

Component type selection follows the Astro-first rules defined in `docs/core/rules/frontend/tech-stack.md`.
Consult that rule for the full decision matrix. The architect subagent applies those rules when designing pages for the
spec's Pages section.

**MSW usage in Phase 3 (frontend stubs)**: Because Phase 3 runs in parallel with Phase 2 (API implementation),
frontend tests mock API calls using MSW handlers that produce responses matching the Response & Error Conventions
section from the spec. The handlers are created in Phase 3 and replaced with real API calls in Phase 4
(full-stack wiring).

---

## D1 Schema Conventions

Follows `docs/core/rules/workers/d1.md` and the modulith pattern.

**Schema file location**: `cloudflare/d1/main/src/schema/{domain}.schema.ts`

Group related entities into a single domain schema file:
- `user.schema.ts` — user + session entities
- `{primary-domain}.schema.ts` — main app entities (e.g., `project.schema.ts` for project + task)

**Drizzle type conventions:**

```typescript
// IDs: always text (nanoid or ulid at application layer)
id: text('id').primaryKey(),

// Timestamps: always integer (Unix milliseconds)
createdAt: integer('created_at').notNull(),
updatedAt: integer('updated_at'),  // nullable — only set on update

// Foreign keys: text, referencing parent's id
projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),

// Enums: text with $type annotation
status: text('status', { enum: ['open', 'done', 'archived'] }).notNull().default('open'),
```

**Table naming**: `snake_case`, plural (e.g., `projects`, `tasks`, `user_sessions`).
No cross-domain FK references — domains communicate via API layer, not direct DB joins.

---

## What "Working MVP" Means

The definition of "working" depends on infrastructure state.

### Always: Code complete + locally runnable

Regardless of infrastructure state, a working MVP means:

- `pnpm stack:up` starts without errors (`docker compose up`)
- All defined API endpoints respond correctly to requests
- Frontend pages render and interact with the API
- All quality gates pass: `pnpm quality:local` from both `frontend/` and `cloudflare/workers/api/`
- All acceptance criteria in the spec are checkable via manual testing or automated tests

### When infra is configured: Also deployable

If `create-gco-app check` passes (D1 database IDs configured, no placeholder values), the generated plan includes
a deployment phase:

- Phase N-1: Deploy to staging via `pnpm deploy:staging` (workers) and frontend deploy workflow
- Deployment is verified by running a smoke test against the staging URL

If `create-gco-app check` fails, the deployment phase is omitted. The completion report includes guidance on what to
configure to enable deployment.

---

## Generated Plan Structure

The architect subagent generates the plan following the [plan format specification](../../how-to/ai/plan.md#plan-format-specification). The structure below
is the **default for CRUD MVPs**. For non-standard architectures (real-time, file processing, event-driven),
the architect adapts the phase structure to match the app's architecture while preserving the phase naming
and agent assignment conventions.

```
Phase 1: Database Schema & Shared Types
  - D1 schema in cloudflare/d1/main/src/schema/
  - Drizzle migration files
  - Shared type exports (entity types, Zod schemas) for consumption by frontend and API layers
  - Agent: backend

Phase 2: API Layer
  - Hono route modules per entity group
  - Zod request/response schemas following Response & Error Conventions from the spec
  - Unit + integration tests
  - Agent: backend
  (depends on Phase 1)

Phase 3: Frontend Pages     ← <!-- parallel-safe --> with Phase 2
  - Astro pages and layouts
  - React Island components
  - MSW handlers producing responses that match Response & Error Conventions from the spec
  - Unit + integration tests
  - Agent: frontend
  (depends on Phase 1 schema types; MSW mocks Phase 2 API)

Phase 4: Full-Stack Wiring
  - Replace MSW mocks with real API calls
  - E2E tests against full stack
  - Agents: frontend + backend (cross-cutting)
  (depends on Phase 2 + Phase 3)

[Phase 5: Deployment]    ← only if create-gco-app check passes
  - Workers deploy to staging
  - Frontend deploy to staging
  - Smoke test verification
  - Agent: backend

Phase N: Final Review
  - Architect reviews all changes across all phases
```

---

## Spec Validation Checklist

Before generating a plan, validate the spec is complete and actionable:

**Structure checks:**

- [ ] All 8 mandatory sections present (App Identity, Core Entities, API Surface, Response & Error Conventions,
      Pages, Auth Scope, MVP Acceptance Criteria, Out of Scope)
- [ ] Optional sections (Relationships, Infrastructure Requirements) present or intentionally omitted

**Content checks:**

- [ ] Core Entities has ≥ 1 entity
- [ ] API Surface has ≥ 2 endpoints
- [ ] Every entity in Core Entities has at least one corresponding API endpoint
- [ ] Every FK column in Core Entities references an entity defined in the same table
- [ ] Every page in Pages maps to at least one API endpoint or entity
- [ ] Auth Scope has a clear decision (Include / Stub / Excluded) with rationale
- [ ] Auth Required column in API Surface is consistent with Auth Scope decision (e.g., all "stub" when
      Auth Scope is Stub; all "yes" or mixed when Auth Scope is Include)
- [ ] MVP Acceptance Criteria has at least one criterion per entity
- [ ] Out of Scope section is non-empty (forces explicit scoping)

If any check fails, present the specific gap to the user and ask for clarification before proceeding to plan
generation.

---

## Example Spec

A minimal example of a complete, valid spec:

```markdown
# MVP Spec: TaskFlow

**Created:** 2026-03-03
**Status:** Draft
**Source description:** "A task manager where users can create projects and add tasks with due dates"

---

## App Identity

TaskFlow is a personal task management tool for individuals who want to organize work into
projects. Users create projects, add tasks to them, and track progress by marking tasks done.
The core value is a minimal, focused interface without noise — just projects, tasks, and due dates.

---

## Core Entities

| Entity | Key Fields | Constraints |
|--------|------------|-------------|
| Project | id TEXT PK, userId TEXT NOT NULL, name TEXT NOT NULL, description TEXT, createdAt INTEGER NOT NULL | name max 100 chars |
| Task | id TEXT PK, projectId TEXT NOT NULL (FK→projects.id), title TEXT NOT NULL, dueDate INTEGER, status TEXT NOT NULL default 'open', createdAt INTEGER NOT NULL | status: open\|done\|archived |

---

## Relationships

- User → Projects: one-to-many (userId on projects table — stub auth injects fixed userId)
- Project → Tasks: one-to-many (projectId FK on tasks table, cascade delete)

---

## API Surface

| Method | Path | Purpose | Auth Required |
|--------|------|---------|---------------|
| GET | /projects | List user's projects | stub |
| POST | /projects | Create project | stub |
| GET | /projects/:id | Get project with tasks | stub |
| DELETE | /projects/:id | Delete project (cascade) | stub |
| POST | /projects/:id/tasks | Create task | stub |
| PATCH | /tasks/:id | Update task status or title | stub |
| DELETE | /tasks/:id | Delete task | stub |

---

## Response & Error Conventions

**Success envelope:** `{ data: T }` or `{ data: T[] }` for list endpoints
**Error envelope:** `{ error: { code: "VALIDATION_ERROR" | "NOT_FOUND" | "INTERNAL_ERROR", message: string } }`
**HTTP status codes:** 200 (success), 201 (created), 400 (validation), 404 (not found), 500 (server error)

---

## Pages

| Path | Title | Component Type | Notes |
|------|-------|----------------|-------|
| / | Home | Astro | Landing page, link to /projects |
| /projects | Projects | Astro + React Island | List + create form |
| /projects/[id] | Project | Astro + React Island | Task list, add task, mark done |

---

## Auth Scope

**Decision:** Stub

No authentication is implemented in this MVP. A stub middleware injects `userId = "dev-user"` into
all request contexts. All per-user queries filter by this fixed value. Real authentication is out of
scope and clearly marked for future implementation.

---

## MVP Acceptance Criteria

- [ ] Projects can be created and listed
- [ ] Projects can be deleted (cascades to tasks)
- [ ] Tasks can be created within a project
- [ ] Tasks can be marked done or archived via PATCH
- [ ] Tasks can be deleted
- [ ] All API endpoints return correct HTTP status codes and JSON shapes
- [ ] All quality gates pass for both frontend and workers facets
- [ ] App runs locally with `pnpm stack:up`

---

## Out of Scope

- Real user authentication (stubbed)
- Task assignment to other users
- Due date reminders or notifications
- File attachments
- Pagination (all lists return up to 100 items)
- Search and filtering
- Drag-and-drop task ordering

---

## Infrastructure Requirements

**D1 databases:** main-db (default — required)
**Additional bindings:** None
```
