This project uses a local MCP server (`gco-mcp`) as the primary resource for
guiding all development work. Always use MCP tools before relying on your own knowledge
or reading files directly — the MCP server is the source of truth for this project.

## Start Here

Call `projectGuide()` at the start of every task unless it's already been called. It returns project context, workflow
rules, and a knowledge catalog with paths for `docs()`. Use `docs(paths)` to learn about the project — load rules,
how-tos, overviews in a single call. Use `docsIndex()` to rediscover available rules, how-tos, and overviews — e.g., when verifying compliance after implementation.

## Workflow

Follow the project workflow defined in `rules/ai/workflow.md` (universal, surfaced via `gco-mcp` from the
`@galanov-and-co/gco-docs` corpus). Call `docs(["rules/ai/workflow.md"])` or `projectGuide()` for the full protocol.

## Guardrails

- Never implement without reading rules for affected scopes first
- Never commit without running quality gates (discover from package.json/Makefile)
- Never skip planning for multi-file changes or new features
- Always verify work: tests, visual validation, journey walkthroughs where applicable
- If MCP tools are unavailable, read this project's `docs/INDEX.md` and the `@galanov-and-co/gco-docs` package's
  `rules/ai/workflow.md` directly
