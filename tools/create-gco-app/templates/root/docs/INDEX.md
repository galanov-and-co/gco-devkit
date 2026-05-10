# Project Documentation Index

This directory holds **project-specific** documentation. Universal GCO standards (rules, how-tos, overviews) live in the `@galanov-and-co/gco-docs` package and are surfaced to AI agents through the local MCP server (`gco-mcp`).

## How to discover docs

- **AI agents**: call `projectGuide()` for orientation. The catalog is split into `## Universal core` and `## Project-specific` sections so you can see what comes from where.
- **Humans**: browse this directory for project-specific content; visit the `gco-docs` package source for universal standards.

## Structure

- `rules/` — project-specific constraints (e.g., domain-specific code-quality rules, product-aesthetics conventions).
- `how-to/` — project-specific procedures.
- `overview/` — project-specific system descriptions.
- `planning/` — active and historical planning artifacts (one directory per initiative).

When adding, removing, or moving files, update this index in the same change.

## Precedence

If a project document defines a path that also exists in `gco-docs` (e.g., your own `rules/git.md`), `docs([...])` will return both versions and the project copy wins.
