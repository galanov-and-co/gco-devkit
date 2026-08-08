This project is one member of the GCO portfolio. Its shared knowledge lives in the `gco-wiki` corpus,
served by the `gco-wiki-mcp` MCP server — the source of truth for all development work. Always use the
MCP tools before relying on your own knowledge or reading files directly.

The corpus has one section per portfolio member (`devkit/`, `iam/`, `infra/`, …) plus `portfolio/`,
which holds the standards they all share and the portfolio's own work. Every section may carry
`rules/`, `how-to/`, `overview/`, and `planning/`. This project maps to its own section — named after
the project (`orient()` reports it as the detected member) — where its own knowledge lives (a member's
rule overrides `portfolio/` at the same within-section path for that member).

## Start Here

Call `orient()` at the start of every task unless it's already been called. It returns a lean,
portfolio-aware orientation: the corpus model, a per-task discovery protocol, and a one-line member
index. Then discover and load what the task needs:

- `docsIndex(<project>)` — scope the catalog to `portfolio` (always first) plus this project's section
  (use the project's own name, reported by `orient()`).
- `docs(paths)` — load rules, how-tos, and overviews by section-prefixed path in one call
  (e.g. `docs(["portfolio/how-to/ai/dev-workflow.md", "portfolio/rules/git.md"])`).

Discovery flow: `orient()` → `docsIndex(<project>)` → `docs()`.

Report a **Discovery Log** — what you scoped and what you loaded, **and why** — before your first substantive action (edit, command, or answer). Any form; recommended shape and trivial-task carve-out: `portfolio/how-to/ai/dev-workflow.md` §1.

## Workflow

Follow the universal workflow in `portfolio/how-to/ai/dev-workflow.md` (surfaced via `gco-wiki-mcp` from the
`gco-wiki` corpus). Call `docs(["portfolio/how-to/ai/dev-workflow.md"])` or `orient()` for the full protocol.

## Guardrails

- Never implement without reading the `portfolio/` and relevant project rules for the affected scopes first
- Never commit without running quality gates (discover from package.json/Makefile)
- Never skip planning for multi-file changes or new features
- Always verify work: tests, visual validation, journey walkthroughs where applicable
- If MCP tools are unavailable, read the `gco-wiki` corpus on disk directly: start from
  `../gco-wiki/wiki/INDEX.md` and `../gco-wiki/wiki/portfolio/how-to/ai/dev-workflow.md` (clone
  `galanov-and-co/gco-wiki` beside this project if the checkout is missing)
