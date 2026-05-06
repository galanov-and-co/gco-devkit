---
description: "Create a structured plan: procedure, format specification, templates, review cycles, and progress tracking"
---

# Create Plan

**Last Updated:** 2026-03-31
**Rule:** [AI Workflow Rules](../../rules/ai/workflow.md)

---

## When to Use

When starting a non-trivial task (multi-file changes, new features, refactors, multistep work).

## Workflow

### 1. Determine Plan Scope

Decide plan name, affected facets, and complexity (simple vs complex). See [Section 1](#1-plan-placement) for
naming conventions and placement.

### 2. Produce Plan Content

Read the [Plan Format Specification](#plan-format-specification) below before writing.

**Complex plans** (multi-phase or cross-cutting): delegate to a subagent. Instruct it to call
`projectGuide()`, load all relevant rules and how-tos via `docs()`, read this document's format specification,
and return plan content as text output without writing files.

**Simple plans** (single-phase, one facet): create the plan directly. The plan must still include a
final review phase.

### 3. Create Plan Directory and Files

Create the plan directory and write files per [Section 2](#2-plan-directory-structure) and
[Section 3](#3-planmd-template). Link all sub-documents from plan.md with relative paths.

### 4. Review Plan

Review the entire plan per the [Plan Review Cycle](#6-plan-review-cycle). The reviewer checks:

- Steps are concrete and actionable
- Definition of Done criteria are verifiable
- Quality Assurance covers all affected facets with specific gate commands and appropriate test types (unit,
  integration, visual validation, E2E where applicable, etc.)
- Dependencies between phases are correctly ordered

### 5. Present Plan

Present the validated plan to the user with location, status, phase count, and summary.

## Constraints

- Always read the format specification before creating a plan
- Do not begin execution – plan creation and execution are separate procedures

---

## Plan Format Specification

### 1. Plan Placement

All plans: `docs/planning/YYYYMMDD-plan-name/`

Each plan is a directory, never a single file. The date prefix is the plan creation date. The `plan-name` slug is
kebab-case, descriptive, and under 40 characters.

---

### 2. Plan Directory Structure

Every plan directory contains at minimum a `plan.md`. Complex plans contain additional phase or topic documents
referenced from the plan entry point.

```
docs/planning/YYYYMMDD-plan-name/
  plan.md                       # required -- plan entry point
  phase-1-setup.md              # optional -- detailed phase document
  phase-2-implementation.md
  decisions.md                  # optional -- separate decisions log (complex plans)
```

File naming: `phase-N-slug.md` for ordered phases, descriptive kebab-case for topic documents.

**Decisions placement:** Simple plans document decisions inline in plan.md's Decisions section.
Complex plans (multi-phase or cross-cutting) extract decisions into a separate `decisions.md`
sub-document linked from plan.md.

---

### 3. plan.md Template

```markdown
# [Plan Name]

**Created:** YYYY-MM-DD
**Status:** Draft | Planned | In Progress | Completed | Abandoned
**Facets Affected:** [frontend / workers / packages / infra / etc. ]

---

## Executive Summary

[3-5 sentences: what problem, why now, and the high-level approach. A reviewer should be able to
read only this section and decide whether the direction is right.]

## Change Overview

[Easy-to-scan list of what's changing — tailor to the type of work:]

- For UI changes: screens affected, journey/interaction updates, visual changes
- For backend changes: data flow, modules, components, API surface changes
- For infrastructure: services, configs, deployment changes

## Phases

### Phase 1: [Phase Name]

**Scope:** [1-2 sentence scope statement]

**Documents:** [phase-1-slug.md](./phase-1-slug.md) *(if complex enough for a sub-document)*

**Knowledge & Skills:** *(docs the subagent must load via `docs()` before implementing — reported in
the Phase Completion Report, verified by the orchestrator. Not exhaustive; load additional relevant
docs discovered during implementation)*

- `docs/core/rules/[relevant-scope]/...` — [why needed]
- `docs/core/how-to/[relevant-procedure]` — [why needed]
- `docs/core/overview/[relevant-context]` — [why needed]
- For `<!-- ui-phase -->`: must include `docs/core/rules/frontend-aesthetics.md` (design direction) and
  `docs/core/how-to/ai/validate-ui.md` (visual validation). If `frontend-aesthetics.md` is missing or unconfigured,
  add a setup step before UI implementation.

| Step | Description | Status |
|------|-------------|--------|
| 1.1 | [Step description] | pending |
| 1.2 | [Step description] | pending |

**Definition of Done:**

- [ ] [Concrete, verifiable completion criterion]
- [ ] [Another criterion]

**Quality Assurance:** *(must give full confidence that the phase works as expected — tailor to the case)*

- [ ] Quality gates for affected facets (e.g., "Run `pnpm quality:local` from `frontend/`")
- [ ] Meaningful tests covering the new functionality (unit, integration, E2E as appropriate)
- [ ] Visual validation via Playwright CLI journeys *(if UI-affecting — requires running dev stack)*
- [ ] Full-stack E2E tests *(if changes span frontend and backend/workers — requires running dev stack)*
- [ ] Journey added to or updated in E2E suite *(if user-facing flow changed)*
- [ ] Other tests required to ensure that system behaves as expected

**Progress:**

- [ ] Planned
- [ ] Implemented
- [ ] Reviewed

*When checked, each entry gets a structured log (see Section 5).*

### Phase 2: [Phase Name]

[Same structure as Phase 1]

### Phase N: Final Review

**Scope:** Comprehensive review of all changes across the plan.

| Step | Description | Status |
|------|-------------|--------|
| N.1 | Review all changes across phases 1 through N-1 | pending |

**Definition of Done:**

- [ ] All quality gates pass across all affected facets
- [ ] No Must Fix or Should Fix items remain
- [ ] Out-of-scope improvements documented as Suggestions

**Quality Assurance:**

- [ ] Run `pnpm quality:local` (or use facet-specific quality gateway command when quality:local unavailable) for each
  affected facet
- [ ] Verify cross-phase integration consistency

**Progress:**

- [ ] Planned
- [ ] Implemented
- [ ] Reviewed

*When checked, each entry gets a structured log (see Section 5).*

## Decisions

*Document significant architectural or design decisions made during planning. For simple plans, include
decisions inline here. For complex plans, use a separate [decisions.md](./decisions.md) sub-document.*

### [Decision Title]

**Context:** [What problem or question prompted this decision]

**Options Considered:**

| Option | Pros | Cons |
|--------|------|------|
| [Option A] | [advantages] | [disadvantages] |
| [Option B] | [advantages] | [disadvantages] |

**Decision:** [Which option was chosen and why — the rationale is the most important part]

## Open Questions

- [Unresolved decisions or risks]

## References

- [Links to relevant rules, prior plans, external docs]
```

---

### 4. Phase Sub-Document Template

Create a phase sub-document when a phase has more than 10 implementation steps or spans multiple facets.

```markdown
# Phase N: [Phase Name]

**Parent Plan:** [plan.md](./plan.md)

---

## Scope

[Detailed scope: what is in and out of scope for this phase]

## Design

[System-level design for this phase: data flow, component hierarchy, API contracts]

## Aesthetics Alignment

*Required when the parent phase has `<!-- ui-phase -->`. Omit for non-UI phases.*

Confirm `docs/core/rules/frontend-aesthetics.md` is listed in the phase's Knowledge & Skills and that the
file exists and is configured. If missing or unconfigured, add a setup step before UI implementation.

## Changes by Facet

*List each affected facet with the files that change and why. Common facets: Frontend, Backend,
Workers, Shared Packages, Infrastructure — but use whatever facets apply to the project.*

**[Facet name]** (if affected):

- `path/to/file.ts` -- [what changes and why]

## Knowledge & Skills

*Docs the subagent must load via `docs()` before implementing — copied from parent phase, expanded
with implementation-specific docs. Reported in Phase Completion Report, verified by orchestrator.
Not exhaustive; load additional relevant docs discovered during implementation.*

- `docs/core/rules/[relevant-scope]/...` — [why needed]
- `docs/core/how-to/[relevant-procedure]` — [why needed]
- `docs/core/overview/[relevant-context]` — [why needed]

## Implementation Steps

| # | Step | Files | Notes |
|---|------|-------|-------|
| 1 | [Step description] | `src/foo.ts` | |
| 2 | [Step description] | `src/bar.ts` | Depends on step 1 |

## Quality Assurance

*Must give full confidence that the phase works as expected — tailor to the case.*

- [ ] Quality gates for affected facets (e.g., "Run `pnpm quality:local` from `frontend/`")
- [ ] Meaningful tests covering the new functionality (unit, integration, E2E as appropriate)
- [ ] Visual validation via Playwright CLI journeys *(if UI-affecting — requires running dev stack)*
- [ ] Full-stack E2E tests *(if changes span frontend and backend/workers — requires running dev stack)*
- [ ] Journey added to or updated in E2E suite *(if user-facing flow changed)*

## Journey Definitions

*Required when the parent phase has `<!-- ui-phase -->`. Omit for non-UI phases.*

Journey definitions serve dual purpose:

1. **Visual validation scripts** — agents walk these journeys with Playwright CLI during `<!-- ui-phase -->` validation
2. **E2E test specifications** — when a journey includes key assertions, an E2E test should be created or updated in
   `e2e/`

### 1. [Journey Name]

**Steps:**

1. Navigate to `/path`
2. [Interact: click, fill, etc.]
3. Verify [expected state]

**Key Assertions:** *(for E2E test creation)*

- [Assertion 1: what must be true]
- [Assertion 2]

**Viewports:** desktop *(default)* | mobile | both

*Full format and execution details: execute-plan procedure (see `docs/core/how-to/ai/execute-plan.md`).*
```

---

### 5. Progress Tracking

Progress is tracked at two levels:

**Step level** -- status column in the step table:

| Value     | Meaning                           |
|-----------|-----------------------------------|
| `pending` | Not started                       |
| `done`    | Complete                          |
| `blocked` | Cannot proceed (escalate to user) |

**Phase level** -- three structured run log entries:

- `Planned` -- checked when the phase plan has been reviewed by a separate agent and found sound. Each Definition of
  Done checkbox must be individually verified as well-defined.
- `Implemented` -- checked when all steps are `done` AND every Definition of Done checkbox is individually checked
  (confirmed by the implementation agent's report)
- `Reviewed` -- checked when a separate agent has reviewed the implementation with no blocking issues AND every
  Quality Assurance checkbox is individually checked (confirmed by the review agent's report)

When the orchestrator checks a progress entry, it appends a **structured run log** — a concise record of which agent
ran, when, and what happened. Format:

```markdown
- [x] Planned
  `[agent-name]` — YYYY-MM-DD
  [1-2 line summary: findings, review cycle count, outcome]
- [x] Implemented
  `[agent-name]` — YYYY-MM-DD
  [1-2 line summary: what was built, quality gate results]
- [x] Reviewed
  `[agent-name]` — YYYY-MM-DD
  [1-2 line summary: findings, fixes applied, final quality assessment]
```

The checkbox on the first line (`- [x]` / `- [ ]`) is the machine-readable state indicator. The indented lines below
are the audit trail. Unchecked entries have no log lines.

A phase is complete only when all three entries are checked. Execution of a phase cannot begin until `Planned` is
checked.

---

### 6. Plan Review Cycle

After all plan files are written, the entire plan goes through a holistic review (all phases and sub-documents
together, once) before being presented to the user:

1. Plan author (architect or orchestrator) writes the full plan (all phases, scope, steps, definition of done,
   verification, sub-documents)
2. **Complex plans** (multi-phase or cross-cutting): the orchestrator spawns a review subagent (a different agent
   instance from the author) to review the whole plan. The reviewer checks both structural correctness and content
   quality:
    - **Structural**: steps are concrete, DoD is verifiable, Knowledge & Skills lists relevant docs, dependencies are
      ordered, ui-phase markers have required fields
    - **Content**: gaps and missing steps, phasing logic, cross-phase dependencies, testing sufficiency, DoD
      specificity,
      rules alignment
    - Output: Must Fix / Should Fix / Suggestions report
3. **Simple plans** (single-phase, one facet): the orchestrator performs the same checks inline (no agent spawn)
4. If Must Fix or Should Fix items exist: fix the plan, then re-review (max 3 cycles, then escalate to user)
5. After review passes: orchestrator marks all phases `- [x] Planned` with a review note

---

### 7. Implementation Review Cycle

Each phase goes through an implement-then-review cycle after the `Planned` checkbox is checked:

1. Implementation agent completes all steps in the phase
2. Orchestrator marks `- [x] Implemented`
3. A **different** agent instance reviews using the Code Review Report format (Must Fix / Should Fix / Suggestions)
4. If Must Fix or Should Fix items exist: all blocking items are batched into a single fix request. Implementation
   agent addresses them, review agent re-reviews.
5. Cycle repeats until no Must Fix or Should Fix items remain (max 5 review cycles, then escalate to user)
6. Clean review: orchestrator marks `- [x] Reviewed`

The reviewer must be a different subagent instance from the implementer.

**Blocking logic**: Same as plan review — Must Fix and Should Fix (in-scope) both block. All blocking items batched.
Suggestions are non-blocking and collected for the completion report. Reviewers must stay within the plan's scope.

---

### 8. Mandatory Final Review Phase

Plans that are **cross-facet** (multiple facets affected) or have **3 or more implementation phases** must include a
final phase that performs a comprehensive review of ALL changes across the plan. This phase catches cross-phase
integration issues, consistency problems, and holistic quality concerns that per-phase reviews may miss.

Single-facet plans with 1-2 implementation phases may omit this phase — per-phase implementation reviews (Section 7)
provide sufficient coverage.

**Requirements** (when the final review phase is included):

- The last phase of the plan must be a review-only phase (no implementation steps)
- Plan authors/agents are responsible for including this phase explicitly
- The execute-plan skill validates its presence for cross-facet or 3+ phase plans

**Final review phase characteristics:**

- **Scope**: All code changes from Phase 1 through the last implementation phase. The review agent should diff against
  the state before the plan began (not just the last phase).
- **No implementation steps**: This phase is review-only. If issues are found, the fix cycle spawns an implementation
  subagent to address them, then re-reviews.
- **Fix cycle**: Uses the same batched model — Must Fix + Should Fix are batched, Suggestions deferred to the
  completion report.
- **Output**: A final quality assessment that feeds into the plan completion report.

**How it differs from per-phase reviews**: Per-phase reviews check a single phase's changes in isolation. The final
review examines the combined effect of all phases together — checking for cross-phase consistency, overall rules
compliance, and emergent issues.

---

### 9. Plan Lifecycle

| Status      | Meaning                                                                    |
|-------------|----------------------------------------------------------------------------|
| Draft       | Plan is being written, not ready for execution                             |
| Planned     | All phases have been reviewed and approved (Planned checkbox checked)      |
| In Progress | At least one phase has started execution                                   |
| Completed   | All phases have Planned, Implemented, and Reviewed checked (with run logs) |
| Abandoned   | Plan was superseded or cancelled (add note explaining why)                 |

---

### 10. Orchestration Model

The main session acts as orchestrator. It delegates all implementation and review work to subagents.

**Orchestrator responsibilities:**

- Read and parse plan documents
- Spawn subagents for each phase with: plan summary, current phase context, outcomes of prior phases,
  relevant decisions made during execution, and the phase's Knowledge & Skills list
- Update all progress tracking (step statuses, phase checkboxes, plan status)
- Manage the plan review cycle (before implementation)
- Manage the implementation review cycle (after implementation)
- Escalate blocked steps or stuck review cycles to the user

**Agent responsibilities:**

- Orient via `projectGuide()` and load the phase's Knowledge & Skills docs via `docs()` before implementing
- Read the plan and phase documents for context
- Execute implementation steps following project rules (TDD, quality gates)
- Report completion summary with quality gate results, including which docs were loaded
- Do NOT update plan document checkboxes (orchestrator manages state)

---

### 11. Plan Amendments

Plans can be amended during execution. The orchestrator re-reads the plan before each phase, so edits between phases
are picked up automatically.

**Modifying a planned-but-unexecuted phase:**

1. Uncheck `Planned` (revert to `- [ ] Planned` with no log lines) and clear the previous run log
2. Edit the phase content (scope, steps, definition of done, verification)
3. The orchestrator will re-run the plan review cycle before executing the modified phase

**Adding a new phase:**

- Append the new phase to plan.md using the standard phase template
- Leave all three progress entries unchecked (no log lines)
- The plan status remains "In Progress"

**Completed phases:**

- Do not modify completed phases. Append notes or corrections as a follow-up phase instead.

---

### 12. Completion Report

When all phases are complete and the plan status is set to "Completed", the orchestrator generates a completion report.
The report is presented to the user (not written to the plan file).

**Required sections:**

- **Summary of Changes**: Brief narrative of key changes introduced across all phases
- **Quality Gate Results**: Pass/fail per facet and gate
- **Phase Execution Log**: Table showing each phase with plan review, implementation, and review cycle counts
- **Out-of-Scope Improvement Proposals**: Aggregated Suggestions deferred from all review cycles
- **Residual Risks and Follow-Up Items**: Known limitations, tech debt, or deferred items

The execute-plan procedure (`docs/core/how-to/ai/execute-plan.md`) defines the exact report template.

---

### 13. Execution Resumption

Plans support mid-execution resumption. The execute-plan procedure re-reads the plan at the start of each phase,
picking up:

- Manual edits made between phases
- Previously completed phases (skipped automatically)
- Modified steps or definitions of done

The plan document is the **authoritative** source of execution state. Phase progress (Planned / Implemented / Reviewed
checkboxes) is always determined by parsing plan.md.

The execute-plan procedure maintains an optional `execution-state.json` file alongside plan.md as a **performance cache**
for metadata not naturally expressed in plan checkboxes (branch name, PR URL, CI fix cycle count). On conflict,
plan.md wins — `execution-state.json` is rebuilt from plan.md state when stale. This file is ephemeral and must not
be committed (it is gitignored).

---

### 14. Phase Markers

Phase markers are HTML comments placed on the line immediately after the phase heading. They signal special execution
behavior to the orchestrator. Multiple markers can be combined (one per line).

```markdown
### Phase 3: Frontend Implementation

<!-- parallel-safe -->
<!-- ui-phase -->
```

#### 14a. `<!-- parallel-safe -->` — Parallel Execution

By default, phases execute sequentially. Phases marked `<!-- parallel-safe -->` may execute concurrently when their
preceding dependencies are all complete (Implemented + Reviewed).

Rules:

- A phase that depends on a parallel-safe phase must wait for it to complete before starting
- Both the implementation and review cycles must complete for a parallel-safe phase before dependent phases begin
- Default remains sequential; parallel is opt-in and requires explicit marking

#### 14b. `<!-- ui-phase -->` — Visual Validation

Phases that modify user-facing UI should be marked `<!-- ui-phase -->`. This triggers visual validation (via Playwright
CLI) after the review cycle completes, before commit. Full execution details are in the execute-plan procedure.

When to use: new pages, layout changes, component styling, theme modifications — anything affecting what users see.
Do NOT use for backend-only, API-only, or non-visual changes.

Rules:

- Phase sub-documents for `<!-- ui-phase -->` phases MUST include a `## Journey Definitions` section (see Section 4)
- The phase's **Knowledge & Skills** MUST include `docs/core/rules/frontend-aesthetics.md` and `docs/core/how-to/ai/validate-ui.md`
  (see the Knowledge & Skills note in the plan.md template)
- Can be combined with `<!-- parallel-safe -->` on separate lines

Journey format: each journey has steps, optional key assertions (for E2E test creation), and viewport requirements.
Example:

```markdown
## Journey Definitions

### 1. Dashboard loaded

**Steps:**

1. Navigate to `/dashboard`
2. Verify dashboard content renders

**Key Assertions:**

- Dashboard heading visible
- Data table has at least one row

**Viewports:** both

### 2. Empty state

**Steps:**

1. Navigate to `/dashboard?empty=1`
2. Verify empty state message

**Viewports:** desktop
```

---

### Appendix: Example Plan

A minimal 2-phase plan showing the template in use:

```markdown
# Add User Preferences API

**Created:** 2026-02-10
**Status:** Draft
**Facets Affected:** workers, frontend

---

## Executive Summary

Users cannot persist display preferences (theme, language, timezone) — settings reset on every visit.
This plan adds a D1-backed preferences API and integrates it into the frontend. Two implementation
phases (Workers API, then frontend integration) followed by a cross-facet review.

## Change Overview

- Backend: new `preferences` D1 table, GET/PUT `/preferences` Hono endpoints with Zod validation
- Frontend: preferences API client, React context provider, DaisyUI `data-theme` binding
- User journey: settings page allows theme/language/timezone selection, persists across page reloads

## Phases

### Phase 1: Workers API

**Scope:** Create CRUD endpoints for user preferences in the API worker.

**Knowledge & Skills:**

- `docs/core/rules/workers/tech-stack.md` — Hono, Drizzle, D1 conventions
- `docs/core/rules/workers/d1.md` — migration and schema patterns
- `docs/core/how-to/d1.md` — D1 migration procedure

| Step | Description | Status |
|------|-------------|--------|
| 1.1 | Define Zod schemas for preference types | pending |
| 1.2 | Create D1 migration for preferences table | pending |
| 1.3 | Implement GET/PUT /preferences endpoints | pending |
| 1.4 | Add integration tests | pending |

**Definition of Done:**

- [ ] GET /preferences returns stored preferences for authenticated user
- [ ] PUT /preferences validates and persists changes
- [ ] Integration tests cover happy path and validation errors

**Quality Assurance:**

- [ ] Run `pnpm quality:local` from `cloudflare/workers/api/`
- [ ] Manual test: curl endpoints against local dev server

**Progress:**

- [ ] Planned
- [ ] Implemented
- [ ] Reviewed

### Phase 2: Frontend Integration

<!-- parallel-safe -->

**Scope:** Read preferences on page load and apply theme/language settings.
**Aesthetics Reference:** docs/product/rules/frontend-aesthetics.md
**Design Skill:** the frontend design procedure

**Knowledge & Skills:**

- `docs/core/rules/frontend/tech-stack.md` — Astro/React island conventions
- `docs/core/rules/frontend/styling.md` — DaisyUI and Tailwind patterns
- `docs/core/how-to/ai/validate-ui.md` — visual validation procedure
- `docs/core/rules/frontend-aesthetics.md` — design direction

| Step | Description | Status |
|------|-------------|--------|
| 2.1 | Create preferences API client | pending |
| 2.2 | Add preference context provider | pending |
| 2.3 | Apply theme preference to DaisyUI data-theme | pending |
| 2.4 | Add unit and integration tests | pending |

**Definition of Done:**

- [ ] Preferences load on page init and apply to UI
- [ ] Missing preferences fall back to system defaults
- [ ] Unit tests cover context provider logic

**Quality Assurance:**

- [ ] Run `pnpm quality:local` from `frontend/`
- [ ] E2E: verify theme switch persists across page reload

**Progress:**

- [ ] Planned
- [ ] Implemented
- [ ] Reviewed

### Phase 3: Final Review

**Scope:** Comprehensive review of all changes across Phases 1-2.

| Step | Description | Status |
|------|-------------|--------|
| 3.1 | Review all changes across phases 1-2 | pending |

**Definition of Done:**

- [ ] All quality gates pass for workers and frontend facets
- [ ] No Must Fix or Should Fix items remain
- [ ] Out-of-scope improvements documented as Suggestions

**Quality Assurance:**

- [ ] Run `pnpm quality:local` from `cloudflare/workers/api/`
- [ ] Run `pnpm quality:local` from `frontend/`

**Progress:**

- [ ] Planned
- [ ] Implemented
- [ ] Reviewed

## Decisions

### Compute layer for preferences API

**Context:** Preferences need low-latency reads on every page load.

**Options Considered:**

| Option | Pros | Cons |
|--------|------|------|
| D1 via Workers | Edge-local reads, no cold start, co-located with frontend | Limited query flexibility |
| Go backend + Postgres | Full SQL, existing auth middleware | Extra network hop, higher latency |

**Decision:** D1 via Workers — latency matters more than query flexibility for simple key-value preferences.

## Open Questions

- Should preferences sync across devices via account, or remain per-browser?

## References

- [Workers Tech Stack](docs/core/rules/workers/tech-stack.md)
- [Frontend Styling Rule](docs/core/rules/frontend/styling.md)
```
