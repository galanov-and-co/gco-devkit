---
description: "Execute a project plan document: phase-by-phase delegation, review cycles, and progress tracking"
---

# Execute Plan

**Last Updated:** 2026-03-31
**Rule:** [AI Workflow Rules](../../rules/ai/workflow.md)
**Plan Format:** [Create Plan](./plan.md#plan-format-specification)

---

## When to Use

When an approved plan exists in `docs/planning/` with all phases marked as Planned.

## Workflow

### 1. Read Plan and Determine State

Requires a path to `plan.md` (e.g., `docs/planning/20260328-feature-name/plan.md`).

Read `plan.md` and all linked sub-documents. Parse phase progress checkboxes to determine the current phase.
If `execution-state.json` exists alongside plan.md, read it for cached metadata (branch name, PR URL, CI fix
cycle count). On conflict, plan.md wins.

### 2. Create Feature Branch

If not resuming, create a branch from the plan directory name:

```bash
git checkout -b feat/<plan-slug>
```

Skip if `--no-branch` is specified or if the branch already exists.

### 3. Execute Phases Sequentially

For each phase that has `Planned` checked but `Implemented` unchecked:

#### 3a. Spawn Implementation Agent

Spawn a subagent with:

- Plan summary and current phase context
- Outcomes of prior phases
- The phase's **Knowledge & Skills** list — the subagent must load these via `docs()` before implementing
- Instruction to orient via project guide MCP, load relevant rules and procedures, then implement

#### 3b. Verify Implementation

After the agent reports completion, verify:

- All Definition of Done criteria are met
- Quality gates pass for affected facets
- Agent's Phase Completion Report matches this format:

```markdown
## Phase Completion Report

**Status**: COMPLETE | BLOCKED
**Phase**: [phase number and name]
**Quality Gates**: PASS | FAIL (details if failed)

### Changes Made

- [file path]: [brief description of change]

### Tests Added/Modified

- [test file path]: [what is tested]

### Issues Encountered

[List any issues, or "None"]

### Knowledge Loaded

- [list of doc paths loaded and used via `docs()` during implementation]

### Quality Gate Output

[Key output from quality gates -- pass confirmation or failure details]
```

Structured output lets the orchestrator parse status mechanically. Quality gate output is mandatory —
no phase is complete without passing gates. Verify Knowledge Loaded covers the phase's Knowledge &
Skills. If docs are missing, load them, assess whether gaps exist, and spawn a fix agent if needed.

Mark `Implemented` with a structured run log.

#### 3c. Spawn Review Agent

Spawn a **different** agent instance to review. The reviewer must orient via `projectGuide()` and load
rules for affected scopes via `docs()`. It uses the Code Review Report format
(load `docs(["docs/core/how-to/ai/code-review.md"])`).

If Must Fix or Should Fix items exist: batch all blocking items into a single fix request. Implementation
agent addresses them, review agent re-reviews. Max 5 review cycles, then escalate to user.

Mark `Reviewed` when the review passes cleanly.

#### 3d. Visual Validation (ui-phase)

Required for `<!-- ui-phase -->` phases. Load `docs(["docs/core/how-to/ai/validate-ui.md"])` and walk
the journey definitions. Dev stack must be running (see validate-ui.md Step 2).

If the phase lacks `<!-- ui-phase -->` but changes include UI-affecting paths (pages, components,
layouts, styles), flag that visual validation may still be needed.

#### 3e. Full-Stack E2E Tests

Required when changes span frontend and backend/workers, touch API routes, or affect cross-layer
behavior. Run the E2E suite from `e2e/` — dev stack must be running (see `docs/core/how-to/dev-stack.md`).

#### 3f. Commit

Create a conventional commit after each completed phase:

```bash
git add <changed-files>
git commit -m "feat(<scope>): <phase description>"
```

### 4. Post-Execution

After all phases complete:

1. Push to remote: `git push -u origin <branch>`
2. Create PR (load `docs(["docs/core/how-to/ai/create-pr.md"])`)
3. Monitor CI: `gh pr checks <PR_NUMBER> --watch`
4. If CI fails: spawn fix agent, re-push, re-check (max 3 cycles)

Skip PR creation with `--no-pr`.

### 5. Completion Report

Present a structured report:

- Summary of changes across all phases
- Quality gate results per facet
- Phase execution log (plan review, implementation, review cycle counts)
- Out-of-scope improvement proposals (aggregated Suggestions — see step 6)
- Residual risks and follow-up items

### 6. Suggestions Triage (Boy Scout Principle)

Triage aggregated Suggestions from all review cycles. For each, validate: (1) is it correct?
(2) does it fix a real problem or measurably improve quality? Implement validated ones in a separate
commit. Skip Suggestions that don't pass both criteria. Report what was implemented and skipped in the
completion report.

## Constraints

- Execute phases sequentially unless marked `<!-- parallel-safe -->`
- Never modify plan.md checkboxes from within a delegated agent -- only the orchestrator updates progress
- On context compaction, re-read plan.md and execution-state.json to recover state
- Commit after each phase, not after all phases
