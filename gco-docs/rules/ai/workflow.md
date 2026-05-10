---
description: "Prescriptive AI workflow: change protocol, task delegation, planning enforcement, quality gates"
---

# AI Workflow Rules

**Last Updated:** 2026-03-31

---

## 1. Change Protocol

Every task follows these steps. No exceptions.

1. **Orient** – call `projectGuide()` to learn the project, change protocol, available knowledge, and detect
   in-progress work. Already done if you are reading this.
2. **Gather knowledge** – call `docs()` with relevant paths from the catalog. Load rules for affected scopes,
   how-tos for procedures you will follow, overviews for context.
3. **Plan** – non-trivial tasks (multi-file changes, new features, refactors, multistep work) need a tracked plan
   before implementation. Load `docs(["how-to/ai/plan.md"])` for the planning procedure. Trivial tasks may not follow
   detailed planning protocol.
4. **Execute** – implement using native tools (shell, editor, file system, git). Follow TDD when writing code.
   Load relevant how-tos before acting – project procedures take precedence over default knowledge.
5. **Review** – after completing each scope of work, perform a dedicated review pass.
   Load `docs(["how-to/ai/code-review.md"])` for the review format.
6. **Pass quality gates** – run quality checks for every affected facet before considering work complete.
   Load `docs(["how-to/ai/quality-check.md"])` for commands per facet.

---

## 2. Universal Core vs Project-Specific Precedence

Documentation arrives from two corpora:

- **Universal core** — the `@galanov-and-co/gco-docs` package, shared across every GCO project.
- **Project-specific** — the project's own `docs/` directory, owned by that project's repo.

Where the same path exists in both (e.g., `rules/git.md` is universal, and the project also defines its own
`rules/git.md`), `docs([...])` returns both versions, each with a `(source: core)` or `(source: project)` header.
**Project-specific takes precedence over universal core.** When the two contradict, follow the project copy.

The catalog in `projectGuide()` and `docsIndex()` is split into `## Universal core` and `## Project-specific` sections
so this distinction is visible whenever paths are listed.

---

## 3. Project How-Tos Take Precedence

When a task involves a procedure (creating a PR, running quality gates, executing a plan), always load and follow the
project's how-to document via `docs("how-to/...")` before relying on default knowledge. Project how-tos may specify
non-standard tools, custom workflows, or project-specific conventions that override general practices.

---

## 4. Task Delegation

For complex tasks, spawn subagents with a minimal prompt that includes:

1. The task description
2. An instruction to call `projectGuide()` to self-orient

Subagents self-discover all project context via the MCP knowledge tools. Do not embed project rules or procedures
in the delegation prompt -- the subagent will load them dynamically.

**Delegation criteria:**

- **Backend work** (Go, Postgres, Docker, Cloudflare Workers, D1, infrastructure): spawn a backend-focused subagent
- **Frontend work** (Astro, React, styling, components): spawn a frontend-focused subagent
- **Cross-facet design** (API contracts, architecture, multi-facet planning): spawn an architect subagent
- **Single-facet design**: spawn the relevant domain subagent, not the architect
- **Trivial tasks** (typo, single config edit, answering questions): handle directly, no delegation

After implementation, spawn a fresh subagent instance for review (separate context ensures objectivity).

---

## 5. Planning Enforcement

Non-trivial tasks must have a plan before implementation begins. If a user starts a non-trivial task without
referencing a plan, prompt them: "This looks like it would benefit from a plan. Want me to create one first?"

Check for existing plans in `docs/planning/` before creating a new one.

Load `docs(["how-to/ai/plan.md"])` for the plan creation procedure.
Load `docs(["how-to/ai/execute-plan.md"])` for the plan execution procedure.

---

## 6. Quality Gate Discovery

Run quality gates before reporting work complete. Check the affected facet's `package.json` scripts
(or `Makefile` for Go) to discover available commands. Scale the gate to the change:

- **Small/focused change** (single file, isolated logic): run the relevant targeted command (e.g., unit tests only)
- **Broad change** (multi-file, cross-cutting): run the full quality gate (`quality:local` or `make quality`)

| Facet      | Full gate                        | Run from                                      |
|------------|----------------------------------|-----------------------------------------------|
| Frontend   | `pnpm quality:local`             | `frontend/`                                   |
| Workers    | `pnpm quality:local`             | `edge/workers/` or specific service dir |
| Go Backend | `make quality`                   | `backend/api/`                                |
| MCP Utils  | `pnpm --filter mcp run test:all` | project root                                  |

After PR creation: `gh pr checks <PR_NUMBER> --watch` to verify CI pipelines pass.

Run gates sequentially -- one at a time, never in parallel.

Never lower test coverage thresholds -- write tests to meet them instead.

---

## 7. Documentation Maintenance

Update documentation with code changes in the same change. When adding, removing, renaming, or moving any doc,
update `docs/INDEX.md`. Load `docs(["rules/documentation.md"])` for the full documentation rules.

---

## 8. Visual Validation

Changes affecting user-facing UI must be visually validated. Load `docs(["how-to/ai/validate-ui.md"])` for the
full procedure. For animation-focused validation, load `docs(["how-to/ai/validate-animation.md"])`.

---

## 9. Boy Scout Principle

After completing primary work, triage out-of-scope Suggestions from code review. Validate each:
is it correct, and does it meaningfully improve quality? Implement validated ones in a separate commit.
Skip suggestions that don't pass both criteria. For planned work, see `execute-plan.md` step 6.
