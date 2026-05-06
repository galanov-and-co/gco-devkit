---
description: "How vendor adapter files work: thin config files that bootstrap MCP knowledge"
---

# Assistant Adapters Overview

**Last Updated:** 2026-03-28

---

## Adapter Model

Each AI assistant vendor needs two things to work with this project:

1. **MCP server registration**: tell the vendor about the `project-guide` MCP server
2. **Boot instruction**: tell the AI to call `projectGuide()` on session start

All project knowledge lives in MCP (docs/). Vendor-specific files are minimal bootstrap configs
that rarely change.

## Per-Vendor Surface

### Claude Code

| File                    | Purpose                                                                    |
|-------------------------|----------------------------------------------------------------------------|
| `.mcp.json`             | MCP server registration                                                    |
| `CLAUDE.md`             | Boot instruction (~15-20 lines)                                            |
| `.claude/settings.json` | Permissions + hooks (session-start, compaction recovery, compliance check) |

### Codex

| File                 | Purpose                                           |
|----------------------|---------------------------------------------------|
| `.codex/config.toml` | MCP server registration                           |
| `AGENTS.md`          | Boot instruction (symlink to CLAUDE.md)           |
| `.codex/hooks.json`  | Session-start, resume, and compliance check hooks |

### Any Future Tool

| File                    | Purpose                       |
|-------------------------|-------------------------------|
| `<vendor-config>`       | MCP server registration       |
| `<vendor-instructions>` | Same boot instruction content |

## Switching Vendors

To support a new AI tool:

1. Create a config file that registers the `project-guide` MCP server (stdio transport, `npx tsx utils/mcp/server.ts`)
2. Create a boot instruction file with: "call `projectGuide()` to orient yourself"
3. Optional: add session-start hooks if the vendor supports them

All project knowledge, workflows, and procedures remain intact. Zero migration of content.

## Boot Instruction Content

Both `CLAUDE.md` and `AGENTS.md` (symlinked) contain:

- MCP server reference and "call `projectGuide()`" orientation instruction
- `docs()` and `docsIndex()` usage guidance
- Workflow reference to `docs/core/rules/ai/workflow.md`
- Guardrails: rules-first, quality gates, planning enforcement, visual validation
- Fallback: "If MCP tools are unavailable, read docs/ directly"

Total: ~20 lines. All depth lives in MCP; boot instruction provides essentials that survive compaction.

## Compaction Recovery

When a long conversation compacts, the AI loses earlier context. Three layers ensure recovery:

1. **Boot instruction persists**: CLAUDE.md/AGENTS.md is always in system context
2. **Tool descriptions are visible**: MCP tool listings survive compaction
3. **Vendor hooks reinforce**: slim hooks inject "call projectGuide() to re-orient"

## Compliance Check

A `Stop` hook fires when the AI finishes responding. It prompts the agent to verify that all changes
comply with project rules and how-tos before wrapping up.
