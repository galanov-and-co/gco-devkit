---
description: "Generate a full working MVP from a natural language description"
---

# Bootstrap MVP

**Last Updated:** 2026-03-28
**Overview:** [Bootstrap MVP Overview](../../overview/ai/bootstrap-mvp.md)

---

## When to Use

When starting a new product from scratch with a natural language description.

## Workflow

### 1. Pre-flight Check

- Check if `docs/product/mvp-spec.md` exists (offer: use existing, update, regenerate, or review)
- Check if a `docs/planning/*mvp*` plan exists (offer: resume or start fresh)
- Verify the description has at least 3 words and a concrete noun (entity, action, domain concept)

### 2. Spec Generation

Spawn a subagent to generate `docs/product/mvp-spec.md`. The subagent should:

- Read `docs(["docs/core/overview/ai/bootstrap-mvp.md"])` for the spec format
- Generate all 8 mandatory sections (App Identity, Core Entities, API Surface, Response & Error
  Conventions, Pages, Auth Scope, MVP Acceptance Criteria, Out of Scope)
- Validate against the Section 8 checklist from the overview

Write the output to `docs/product/mvp-spec.md` after validation.

### 3. Spec Review (Human Checkpoint)

Present a summary: app name, entity count, endpoint count, page count, auth scope.

This is the **only human checkpoint**. After approval, execution is fully autonomous.

### 4. Infrastructure Check

```bash
create-gco-app check
```

Record whether infra is ready (determines if a deployment phase is included in the plan).

### 5. Plan Generation

**Standard CRUD MVPs**: generate plan inline with standard phase structure:

1. Database Schema & Shared Types
2. API Layer
3. Frontend Pages
4. Full-Stack Wiring
5. Deployment (only if infra ready)
6. Final Review

**Non-standard MVPs** (Durable Objects, WebSocket, non-REST): delegate to a subagent for design.

Write plan to `docs/planning/YYYYMMDD-mvp-<slug>/plan.md`.

### 6. Execute Plan

Load `docs(["docs/core/how-to/ai/execute-plan.md"])` and execute the generated plan.

## Constraints

- One human checkpoint only (spec review)
- Fully autonomous after spec approval
- Load the bootstrap MVP overview for spec format before generating
