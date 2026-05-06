---
description: "CI/CD pipeline architecture, job structure, and deployment flow"
---
# CI/CD Overview

**Last Updated:** 2026-05-04
**Rule:** [CI/CD Architecture](../../rules/devops/cicd.md)

---

## Workflow File Map

- Frontend CI: `.github/workflows/fe-ci.yml`
- Frontend deployment: `.github/workflows/fe-deploy-staging.yml`, `.github/workflows/fe-deploy-production.yml`
- Workers API CI: `.github/workflows/workers-api-ci.yml` (thin trigger calling reusable workflow)
- Reusable Workers CI: `galanov-and-co/gco-devkit/.github/workflows/common/workers/ci.yml@actions/v1`
- Workers manual deploy: `.github/workflows/workers-deploy.yml` (generic manual deploy for any Workers service)
- Go backend CI: `.github/workflows/backend-api-ci.yml` (thin trigger calling reusable workflow)
- Reusable Go CI: `galanov-and-co/gco-devkit/.github/workflows/common/go/ci.yml@actions/v1`
- Go manual deploy: `.github/workflows/go-deploy.yml` (generic manual deploy for any Go service)
- Storage cleanup: `.github/workflows/cleanup-storage.yml`
- Composite actions: live in `galanov-and-co/gco-devkit/.github/actions/` (deploy-workers, deploy-docker,
  deploy-static-pages, apply-d1-migrations, setup-node-pnpm, verify-artifact-integrity), referenced via
  `@actions/v1` tag. Frontend-specific actions remain in `.github/actions/` (see `docs/core/rules/frontend/cicd.md`).

**Naming conventions:**

- `service-path` = filesystem path to service (e.g., `cloudflare/workers/api`)
- `service-name` = path with `/` replaced by `-` (e.g., `cloudflare-workers-api`), used for CI artifact naming and workflow filenames

**Configuration:**

- Renovate: `renovate.json` + `.github/workflows/renovate.yml`

---

## Code Reuse Patterns

Workers services call `common/workers/ci.yml@actions/v1` (in gco-devkit) via thin trigger workflows.
Go services call `common/go/ci.yml@actions/v1` (in gco-devkit) similarly.
Frontend keeps its own explicit CI workflow (frontend-specific jobs like a11y, VRT, Lighthouse).

Workers deployment uses the `deploy-workers` composite action (in gco-devkit), shared by automatic staging deploys
and manual deploys via `workers-deploy.yml`.

Go service deployment uses the `deploy-docker` composite action (in gco-devkit), which SSHs to the target VPS and
runs the pre-provisioned `deploy.sh` script for blue-green Docker deployment. Shared by automatic staging deploys in
`release.yml` and manual deploys via `go-deploy.yml`.

Frontend deployment uses the same `deploy-workers` composite action (in gco-devkit), shared by both
`fe-deploy-staging.yml` and `fe-deploy-production.yml`. It deploys to Workers Static Assets via
`wrangler deploy --env <env>`.

---

## Artifact-Driven Deployment Flow

Frontend and Workers services follow artifact-driven deployment: CI builds produce `dist/` artifacts, release workflows
archive them with SHA256 checksums to GitHub Releases, and deploy jobs download pre-built artifacts rather than
rebuilding from source. These services deploy with `wrangler deploy --env <env>` via the `deploy-workers` composite
action.

Go services follow image-driven deployment: CI builds Docker images and pushes them to GHCR. Deploy jobs SSH to the
target VPS and invoke the pre-provisioned `deploy.sh` script, which pulls the image from GHCR and performs blue-green
container swap with health checks and automatic rollback. No infra repo dependency -- `deploy.sh` is already on the
server from infra provisioning.

---

## Required Secrets

All deployment secrets are repo-level (GitHub Environments are not available on free plan -- `environment:` annotations
in workflows serve as labels only).

| Secret | Used By | Purpose |
|--------|---------|---------|
| `CLOUDFLARE_API_TOKEN` | `deploy-workers`, `apply-d1-migrations` | Authenticates wrangler CLI with Cloudflare API |
| `DEPLOY_SSH_KEY` | `deploy-docker` | SSH private key for VPS deployment |
| `STAGING_VPS_HOST` | `release.yml` staging deploy | Staging VPS hostname (repo secret) |

Environment-scoped variables (via `vars.*`): `VPS_HOST` is set per GitHub Environment (staging/production) and used by
`go-deploy.yml` manual deploys.

Secrets flow from `release.yml` to deploy workflows via `secrets: inherit`.

---

## Multi-Package Release Architecture

Dynamic staging deploy uses the `paths_released` matrix from release-please. Service type is auto-detected
(`go.mod` -> Go, `package.json` -> Node). Node services deploy via `deploy-workers`; Go services deploy via
`deploy-docker`. All run in a single `deploy-staging` matrix job.

Manual deploys: Workers use `workers-deploy.yml`, Go services use `go-deploy.yml`, frontend uses
`fe-deploy-staging.yml` and `fe-deploy-production.yml`.

See [releases.md](releases.md) for release workflow details.

---

## Adding a New Service

**Workers service** (e.g., `cloudflare/workers/auth/`):

1. Create service directory under `cloudflare/workers/` (copy from `cloudflare/workers/api/` as template)
2. Add entry to `.github/release-please-config.json` (~4 lines)
3. Add version to `.release-please-manifest.json` (~1 line)
4. Create thin CI trigger workflow (e.g., `.github/workflows/workers-auth-ci.yml`, ~25 lines, calls
   `galanov-and-co/gco-devkit/.github/workflows/common/workers/ci.yml@actions/v1`)
5. No dependency management config needed — Renovate auto-discovers package managers
6. Add Lefthook hooks to `lefthook.yml`

**Go service** (e.g., `backend/worker/`):

1. Create `backend/worker/` with `go.mod`, `Makefile` (same targets), `Dockerfile`, `version.txt`
2. Add entry to `.github/release-please-config.json`: `"backend/worker": { "release-type": "go", "component": "backend-worker" }`
3. Add version to `.release-please-manifest.json`: `"backend/worker": "0.0.1"`
4. Create thin CI trigger workflow (e.g., `.github/workflows/backend-worker-ci.yml`, calls
   `galanov-and-co/gco-devkit/.github/workflows/common/go/ci.yml@actions/v1`)

No changes needed to `release.yml`, staging deploy, production deploy, or artifact upload workflows for either type.
