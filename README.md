# gco-devkit

Shared developer tooling packages for Galanov & Co projects. Published to GitHub Packages under the `@galanov-and-co` namespace.

## Packages

| Package | Path | Description |
|---------|------|-------------|
| `@galanov-and-co/config-typescript` | `configs/typescript/` | Shared TypeScript base configuration |
| `@galanov-and-co/config-eslint` | `configs/eslint/` | Shared ESLint configuration for strict TypeScript projects |
| `@galanov-and-co/config-prettier` | `configs/prettier/` | Shared Prettier configuration |
| `@galanov-and-co/config-playwright` | `configs/playwright/` | Shared Playwright configuration for E2E and VRT suites |

## Publishing Initial Versions

The release workflow (Release Please) handles subsequent releases automatically. For the **initial publish** of each package, run from the repo root:

```bash
# Authenticate with GitHub Packages first (requires NODE_AUTH_TOKEN or gh auth)
export NODE_AUTH_TOKEN=$(gh auth token)

# Publish each config package
pnpm --filter "@galanov-and-co/config-typescript" publish --no-git-checks
pnpm --filter "@galanov-and-co/config-eslint" publish --no-git-checks
pnpm --filter "@galanov-and-co/config-prettier" publish --no-git-checks
pnpm --filter "@galanov-and-co/config-playwright" publish --no-git-checks
```

Or from each individual package directory:

```bash
cd configs/typescript && pnpm publish --no-git-checks
cd configs/eslint && pnpm publish --no-git-checks
cd configs/prettier && pnpm publish --no-git-checks
cd configs/playwright && pnpm publish --no-git-checks
```

## Development

```bash
pnpm install
```

## Release Process

Releases are automated via Release Please. Merge conventional commits to `main` to trigger release PRs. Each package releases independently (`separate-pull-requests: true`).
