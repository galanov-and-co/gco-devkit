---
description: "How to deploy to staging and production — automated flow via GitHub Release and manual CLI fallback"
---

# Deployment How-To

**Last Updated:** 2026-03-30
**How-To:** [Releases](./releases.md) — versioning and release process
**Overview:** [Releases Overview](../overview/devops/releases.md) — artifact pipeline and CI architecture

---

## Automated Deployment (Primary)

Deployments are triggered by the release pipeline — no manual steps required.

| Environment             | Trigger                       | Workflow                             |
|-------------------------|-------------------------------|--------------------------------------|
| Staging                 | Automatic on release PR merge | `release.yml` → `deploy-staging` job |
| Production (frontend)   | Manual `workflow_dispatch`    | `fe-deploy-production.yml`           |
| Production (workers)    | Manual `workflow_dispatch`    | `worker-deploy.yml`                  |
| Production (Go backend) | Manual `workflow_dispatch`    | `backend-deploy.yml`                 |

Production workflows require a version number — they download the matching artifact from GitHub Releases
and deploy it.

---

## Manual CLI Deployment (Fallback)

Use when CI is unavailable. Runs the same `wrangler` commands as CI.

**Prerequisites:** `wrangler login`

| Package       | Staging                   | Production                   |
|---------------|---------------------------|------------------------------|
| Workers API   | `pnpm deploy:staging`     | `pnpm deploy:production`     |
| Frontend      | `pnpm deploy:staging`     | `pnpm deploy:production`     |
| D1 Migrations | `pnpm db:migrate:staging` | `pnpm db:migrate:production` |

Run from each package's directory (`cloudflare/workers/api/`, `frontend/`, `cloudflare/d1/main/`).

**Typical staging sequence:**

```bash
cd cloudflare/d1/main && pnpm db:migrate:staging
cd cloudflare/workers/api && pnpm build && pnpm deploy:staging
cd frontend && pnpm build && pnpm deploy:staging
```
