# @galanov-and-co/gco-docs

Universal GCO documentation corpus — the rules, how-tos, and overviews that every GCO project shares.

## Who reads this

- **Humans** browse it directly in the devkit, with `INDEX.md` as the curated entrypoint.
- **AI agents** read it through `@galanov-and-co/gco-mcp` (the local MCP server in each project), which scans this package's `docsRoot` and the project's own `docs/` at startup and serves both as a unified knowledge catalog.

## Structure

- `rules/` — what must be true (universal standards: code style, git, tech stack, scoped per frontend/backend/etc.).
- `how-to/` — step-by-step procedures, including AI workflow procedures under `how-to/ai/`.
- `overview/` — system descriptions and conceptual material.

Each scope subdirectory carries a `_scope.md` describing its purpose. Frontmatter follows the schema enforced by `@galanov-and-co/gco-docs-check`.

## Consuming this package

```ts
import { docsRoot } from '@galanov-and-co/gco-docs';
// docsRoot is an absolute filesystem path to the package root.
// Walk rules/, how-to/, overview/ from there.
```

`gco-mcp` does this directly; downstream consumers (a docs site, future tooling) can do the same.

## Versioning

Standard release-please conventional commits. `feat!:` or a `BREAKING CHANGE:` footer triggers a major bump. Conventions, frontmatter schema, and structural rules are versioned along with content.
