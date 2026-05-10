---
description: "Frontend CI/CD pipeline rules and quality gate integration"
---
# Frontend CI/CD Rules

**Last Updated:** 2026-03-28
**Overview:** [CI/CD Overview](../../overview/frontend/cicd.md) — job execution strategy, deployment workflows, artifact lifecycle

---

Frontend-specific CI/CD constraints. For architectural principles, see [CI/CD Architecture](../devops/cicd.md).
For how current workflows are configured, see [CI/CD Overview](../../overview/frontend/cicd.md).

---

## 1. Reproducible Builds

Use pnpm with `--frozen-lockfile` in all CI workflows.

---

## 2. Deployment Mode Safety

Deploy workflows must detect the active frontend mode from `frontend/src/config/frontend-mode.ts` and dispatch to
the appropriate composite action (`deploy-static-pages` or `deploy-workers`). Unknown modes must cause a non-zero
exit with an `::error::` annotation.

**Required secrets:** `CLOUDFLARE_API_TOKEN` (repo-level). Static mode also requires `CLOUDFLARE_PAGES_PROJECT_NAME`.

---

## 3. Production Deployment Controls

Production deployment is manual promotion only — no automatic production deploys.

Production deploys require: release tag validation, SHA256 checksum verification, manual approval gate.
Use release archives from GitHub Releases only — no CI artifacts.
