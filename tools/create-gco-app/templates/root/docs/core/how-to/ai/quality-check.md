---
description: "Run quality gates for affected facets and produce a structured report"
---

# Quality Check

**Last Updated:** 2026-03-31
**Rule:** [AI Workflow Rules](../../rules/ai/workflow.md)

---

## When to Use

Before committing, before reporting completion, or on demand.

## Determine Scope

If scope is not specified, auto-detect from changes:

```bash
git diff --stat HEAD
git diff --stat main
```

Map changed paths to facets, then run the corresponding commands from
[workflow.md Section 5](../../rules/ai/workflow.md).

Before running gates, check the facet's `package.json` scripts (or `Makefile` for Go) for available
test commands — the exact commands vary by facet and may include unit, integration, E2E, and lint targets.
Also load relevant testing rules (e.g., `docs/core/rules/frontend/testing.md`, `docs/core/rules/backend/testing.md`) to
understand coverage thresholds and required test levels for the affected facets.

Scale test scope to the change: a one-line fix affecting a single unit test doesn't need a full E2E
run. Match the blast radius — unit tests for isolated changes, integration/E2E for cross-boundary or
user-facing changes.

**Stack-dependent validation:** Visual validation and full-stack E2E tests require a running dev stack.
Ensure it is up before running these — see `docs/core/how-to/dev-stack.md`.

## Report Format

```markdown
### Quality Gate Report

**Scope**: [scope]

| Gate | Status | Details |
|------|--------|---------|
| [gate name] | PASS/FAIL | [error summary if failed] |

**Summary**: X of Y gates passed
**Recommendation**: Ready to commit / Fix the items listed above
```

## Constraints

- Do not modify any files -- report only
- Do not suppress error details
- Run gates sequentially, one at a time
