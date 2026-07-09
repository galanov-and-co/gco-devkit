This project uses an MCP server (`gco-wiki-mcp`) as the primary resource for
guiding all development work. Always use MCP tools before relying on your own knowledge
or reading files directly — the wiki corpus it serves is the source of truth for this project.

## Start Here

Call `projectGuide()` at the start of every task unless it's already been called. It returns project context, workflow
rules, and a knowledge catalog with paths for `docs()`. Use `docs(paths)` to learn about the project — load rules,
how-tos, overviews in a single call. Use `docsIndex()` to rediscover available rules, how-tos, and overviews — e.g., when verifying compliance after implementation.

## Workflow

Follow the project workflow defined in `core/rules/ai/workflow.md` (universal, surfaced via `gco-wiki-mcp` from the
`gco-wiki` corpus). Call `docs(["core/rules/ai/workflow.md"])` or `projectGuide()` for the full protocol.

## Guardrails

- Never implement without reading rules for affected scopes first
- Never commit without running quality gates (discover from package.json/Makefile)
- Never skip planning for multi-file changes or new features
- Always verify work: tests, visual validation, journey walkthroughs where applicable
- If MCP tools are unavailable, read the `gco-wiki` corpus on disk directly: start from
  `../gco-wiki/wiki/INDEX.md` and `../gco-wiki/wiki/core/rules/ai/workflow.md` (clone
  `galanov-and-co/gco-wiki` beside this project if the checkout is missing)
