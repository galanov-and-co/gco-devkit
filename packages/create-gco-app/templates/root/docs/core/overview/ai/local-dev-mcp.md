---
description: "Local MCP knowledge server architecture: tools, conventions, session lifecycle, extensibility"
---

# Local Development MCP Server

**Last Updated:** 2026-03-30

---

A read-only MCP server (`utils/mcp/`) that serves project documentation as an AI knowledge base.
Any MCP-compatible tool (Claude Code, Codex, etc.) connects to it and gets the same knowledge.
All content is backed by `docs/` files — if MCP is unavailable, read `docs/` directly.

## Three Tools

| Tool             | Purpose                                                                                       | When to use                                                     |
|------------------|-----------------------------------------------------------------------------------------------|-----------------------------------------------------------------|
| `projectGuide()` | Project context, workflow rules, inlined root rules, knowledge catalog, in-progress detection | Start of every task                                             |
| `docsIndex()`    | Full catalog of available rules, how-tos, and overviews with descriptions                     | Verifying scope coverage — e.g., compliance checks, code review |
| `docs(paths)`    | Load document content by path — rules, how-tos, overviews in one call                         | Gathering knowledge for a task                                  |

## Session Lifecycle

1. **Orient** — call `projectGuide()`. Learn the project, change protocol, available catalog.
2. **Scope** — identify which docs are relevant from the catalog.
3. **Gather** — call `docs(["docs/core/rules/backend", "docs/core/how-to/ai/quality-check.md"])`. Mix categories freely.
4. **Work** — implement using native tools. Call `docs()` again as needed.
5. **Delegate** — spawn subagents with "Call `projectGuide()` to orient yourself." They self-discover.

## Convention-Based Discovery

The directory structure IS the API. No hardcoded file lists — add a file, it's auto-discovered.

```
docs/{core,product}/{category}/{scope}/
```

**Three categories** (under either `docs/core/` or `docs/product/`):

- `docs/{core|product}/rules/` — constraints and thresholds ("what must be true")
- `docs/{core|product}/how-to/` — step-by-step procedures ("how do I do X")
- `docs/{core|product}/overview/` — architecture and domain knowledge ("how does X work")

**Two conventions** enforced by tests:

- Every scope directory has `_scope.md` (one-line description, used in catalog)
- Every `.md` doc has YAML frontmatter with `description` (used in catalog)

**Path addressing**: use full content-root paths. `.md` suffix → specific file; no suffix → all files in scope.
Examples: `docs/core/rules/ai/workflow.md`, `docs/product/rules/frontend-aesthetics.md`, `docs/core/rules/backend`.
Layer is explicit (`core` or `product`) — no implicit dual-layer resolution.

**Inline flag**: Documents with `project-guide-inline: true` in YAML frontmatter are inlined
in full in the `projectGuide()` response. Default is `false` — most docs are indexed in the
catalog and loaded on demand via `docs()`. Use sparingly, only for universal constraints that
apply to every task.

## Token Budgets

Documents with `project-guide-inline: true` are inlined on every `projectGuide()` call — keep
them concise. Enforced by convention tests:

- Inlined documents: < 2000 tokens
- Full `projectGuide()` response: < 6000 tokens

## Extending

- **New doc**: drop a `.md` file with frontmatter into the right category/scope — auto-discovered.
- **New scope**: create a directory with `_scope.md` — appears in catalog immediately.
- **New vendor**: register the MCP server + add boot instruction. See `docs/core/overview/ai/assistant-adapters.md`.
