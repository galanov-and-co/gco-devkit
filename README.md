# gco-devkit

Shared developer tooling packages, presets, and automation for Galanov & Co projects. Published npm packages use the
`@galanov-and-co` namespace.

## Structure

See [Repository Structure](docs/devkit/overview/repository-structure.md) for where configs, reusable packages, tools, GitHub
automation, and devkit docs belong.

> **Docs frozen — moved to gco-wiki.** The `docs/gco` corpus and the `docs/devkit` docs have been migrated to the
> centralized [`galanov-and-co/gco-wiki`](https://github.com/galanov-and-co/gco-wiki) knowledge hub and are **frozen**
> here pending removal in the migration's cleanup phase. Make knowledge edits in `gco-wiki`, not in these directories.

## Published Packages

| Package                                  | Path                             | Description                                                |
|------------------------------------------|----------------------------------|------------------------------------------------------------|
| `@galanov-and-co/config-typescript`      | `configs/typescript/`            | Shared TypeScript base configuration                       |
| `@galanov-and-co/config-eslint`          | `configs/eslint/`                | Shared ESLint configuration for strict TypeScript projects |
| `@galanov-and-co/config-prettier`        | `configs/prettier/`              | Shared Prettier configuration                              |
| `@galanov-and-co/config-playwright`      | `configs/playwright/`            | Shared Playwright configuration for E2E and VRT suites     |
| `@galanov-and-co/eslint-rules`           | `packages/eslint-rules/`         | Custom ESLint plugin for project-specific rules            |
| `@galanov-and-co/openapi-toolkit`        | `packages/openapi-toolkit/`      | OpenAPI codegen and client helpers                         |
| `@galanov-and-co/workers-logging`        | `packages/workers-logging/`      | Structured logging helper for Cloudflare Workers           |
| `@galanov-and-co/create-gco-app`         | `tools/create-gco-app/`          | Scaffold generator CLI                                     |
| `@galanov-and-co/license-check`          | `tools/license-check/`           | License compliance checker                                 |
| `@galanov-and-co/start-stack`            | `tools/start-stack/`             | Docker Compose stack orchestration                         |
| `@galanov-and-co/check-stale-overrides`  | `tools/check-stale-overrides/`   | Stale pnpm override checker                                |
| `@galanov-and-co/capture-animation`      | `tools/capture-animation/`       | Browser animation capture utility                          |
| `@galanov-and-co/gco-mcp`                | `tools/gco-mcp/`                 | Local MCP server for project documentation                 |
| `@galanov-and-co/gco-doctor`             | `tools/gco-doctor/`              | Project compliance and production-readiness checker        |
| `@galanov-and-co/gco-docs`               | `docs/gco/`                      | Universal GCO documentation corpus                         |

## Publishing Initial Versions

The release workflow (Release Please) handles subsequent releases automatically. For the **initial publish** of each
package, run from the repo root:

```bash
# Authenticate with GitHub Packages first (requires NODE_AUTH_TOKEN or gh auth)
export NODE_AUTH_TOKEN=$(gh auth token)

# Examples
pnpm --filter "@galanov-and-co/config-typescript" publish --no-git-checks
pnpm --filter "@galanov-and-co/create-gco-app" publish --no-git-checks
```

Or from each individual package directory:

```bash
cd tools/create-gco-app && pnpm publish --no-git-checks
```

## Development

```bash
pnpm install
```

## Release Process

Releases are automated via Release Please. Merge conventional commits to `main` to trigger release PRs. Each package
releases independently (`separate-pull-requests: true`).
