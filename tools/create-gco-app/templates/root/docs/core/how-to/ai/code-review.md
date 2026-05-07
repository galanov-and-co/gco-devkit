---
description: "Review code changes and produce a structured report with quality gate results"
---

# Code Review

**Last Updated:** 2026-03-31

---

## When to Use

After implementation of a plan phase, a PR, or any scope of work that needs review.

## Workflow

### 1. Read All Rules

Orient via `projectGuide()` if not already done. Load core rules and scope-specific rules for all
affected scopes via `docs()` — use the knowledge catalog from `projectGuide()` or `docsIndex()` to
identify relevant rule paths.

### 2. Determine Scope

Get scope from context or analyze via `git diff`.

### 3. Review Changed Files

Review each changed file against all applicable rules. Check for correctness, edge cases,
regressions, and rules violations.

### 4. Run Quality Gates

Run quality gates for all affected facets. Report each gate individually.

### 5. Produce Report

```markdown
### Code Review Report

**Scope**: [files reviewed]
**Branch**: [branch or commit range]

#### Must Fix (blocking -- correctness, bugs, rules violations)

- [file:line] -- [issue] -- violates [rule-name.md#section]

#### Should Fix (blocking -- meaningful in-scope improvements, batched with Must Fix)

- [file:line] -- [issue] -- [rationale]

#### Suggestions (non-blocking -- out-of-scope, auto-triaged after primary work)

- [improvement ideas outside the current task scope — include what, why, and expected impact]

#### Positive Patterns

- [good patterns worth highlighting]

#### Quality Gate Results

**Overall**: PASS/FAIL
**Output**: [key failures or confirmation that all checks passed]
```

## Validation Completeness Check

Assess whether visual validation or full-stack E2E tests are warranted. Not every frontend file
change requires them — only UI-affecting changes (pages, components, layouts, styles) and cross-layer
changes (frontend + backend/workers, API routes).

**With a plan:** check the plan's QA checkboxes. Flag under Must Fix if required validation is unchecked.
**Without a plan:** flag as a recommendation — validation may have run in another subagent context.

## Blocking Logic

- **Must Fix**: always blocking -- correctness, bugs, rules violations
- **Should Fix**: blocking when in-scope -- meaningful improvements batched with Must Fix
- **Suggestions**: never blocking -- auto-triaged after primary work (see Boy Scout Principle in workflow rules)

Reviewers must stay within the current task scope. Out-of-scope improvements go under Suggestions.

## Constraints

- Reference specific rules when flagging issues
- Run and report quality gates individually
- Flag missing tests, wrong naming, or inadequate coverage
