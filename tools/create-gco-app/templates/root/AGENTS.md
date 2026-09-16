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
portfolio-aware orientation: the corpus model and the retrieval protocol. Then ask before you act:
`ask()` with what you are doing and what you already hold, then `read([...])` the paths the answer
named but did not carry whole. `index()` and `tags()` when you have a reason to explore.

Discovery flow: `orient()` → `ask()` → `read()`.

Report a **Discovery Log** — what you asked and what you read, **and why** — before your first substantive action (edit, command, or answer). Any form; recommended shape and trivial-task carve-out: `portfolio/how-to/ai/dev-workflow.md` §1.

## Workflow

Follow the universal workflow in `portfolio/how-to/ai/dev-workflow.md` (surfaced via `gco-wiki-mcp` from the
`gco-wiki` corpus). Call `orient()` or `read(["portfolio/how-to/ai/dev-workflow.md"])` for the full protocol.

## Guardrails

- Never implement without reading the `portfolio/` and relevant project rules for the affected scopes first
- Never commit without running quality gates (discover from package.json/Makefile)
- Never skip planning for multi-file changes or new features
- Always verify work: tests, visual validation, journey walkthroughs where applicable
- Work is tracked on the `GCO Portfolio` GitHub project, never in a file. Capture what you trip over
  with `pnpm issues:capture` from this repo; `portfolio/rules/work-tracking.md` is binding and
  `portfolio/how-to/track-work.md` carries the procedures.
- If MCP tools are unavailable, read the `gco-wiki` corpus on disk directly: start from
  `../gco-wiki/wiki/categories.yaml` and each section's `_about.md` (clone
  `galanov-and-co/gco-wiki` beside this project if the checkout is missing)
