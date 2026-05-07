---
description: "Core technology choices, monorepo structure, and language constraints"
project-guide-inline: true
---
# Project Tech Stack

**Last Updated:** 2026-03-15

---

## 1. Monorepo Structure

pnpm workspaces with the following members:

| Workspace       | Path           | Purpose                                                      |
|-----------------|----------------|--------------------------------------------------------------|
| Frontend        | `frontend/`    | Static-first web application                                 |
| Backend         | `backend/*`    | Go services (not a pnpm member — uses Go toolchain directly) |
| Cloudflare      | `cloudflare/*` | Cloudflare resources (Workers, D1, etc.)                     |
| Shared Packages | `packages/*`   | Shared tooling and configurations                            |
| Full-Stack E2E  | `e2e/`         | Root-level Playwright E2E tests (full stack)                 |
| Utilities       | `utils/`       | Shared scripts and tooling                                   |

Workspace configuration: `pnpm-workspace.yaml`

---

## 2. Platform

Two compute layers (default stack includes both — projects may use either or both):

| Layer          | Runtime                    | Purpose                                                                                   |
|----------------|----------------------------|-------------------------------------------------------------------------------------------|
| **Go backend** | Go (net/http), self-hosted | Default primary compute — business logic, Postgres, API                                   |
| **Cloudflare** | Workers (Hono), edge       | Cloudflare platform services, D1, KV, R2 (or primary compute in Cloudflare-only projects) |

See [Backend Tech Stack](backend/tech-stack.md) and [Workers Tech Stack](workers/tech-stack.md) for per-facet rules.

---

## 3. Languages

| Language   | Scope                              | Constraints                                  |
|------------|------------------------------------|----------------------------------------------|
| TypeScript | Frontend, Workers, shared packages | Strict mode, no `any`, all exports typed     |
| Go         | Backend services                   | Latest stable, `golangci-lint`, stdlib-first |

---

## 4. Package Manager

pnpm — exclusive package manager. Use `workspace:*` protocol for internal package references within this repo.
External devkit packages (`@galanov-and-co/*`) use version ranges (`latest` or `^x.y.z`).

---

## 5. Shared Packages

Project-specific packages in `packages/` (e.g., `openapi/` for schema and generated client code).

Shared config and tooling packages are published externally via
[gco-devkit](https://github.com/galanov-and-co/gco-devkit) as `@galanov-and-co/*` on GitHub Packages.

See [Shared Packages](packages/shared-packages.md) for dependency model and consumption patterns.

---

## 6. Commit and Release Tooling

| Tool           | Role                              |
|----------------|-----------------------------------|
| Commitlint     | Conventional commit enforcement   |
| Lefthook       | Git hooks orchestration           |
| Release Please | Automated versioning and releases |

---

## 7. Facet Stacks

For detailed tooling per facet:

- [Frontend Tech Stack](frontend/tech-stack.md)
- [Backend Tech Stack](backend/tech-stack.md)
- [Workers Tech Stack](workers/tech-stack.md)
- Infrastructure rules: see the standalone infra repository
