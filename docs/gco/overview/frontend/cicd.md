---
description: "Frontend CI/CD pipeline stages, caching, and deployment"
---
# CI/CD Overview

**Last Updated:** 2026-02-24
**Rule:** [CI/CD Rules](../../rules/frontend/cicd.md)

---

## Job Execution Strategy

The CI pipeline is organized into two execution phases optimized for speed:

**Initial parallel execution phase** runs jobs that do not depend on build artifacts:

- Build job (produces artifacts for downstream jobs)
- Unit tests (independent of build artifacts)
- Integration tests (independent of build artifacts)
- License scanning

**Post-build execution phase** runs jobs that require build output:

- All lint checks (requires build artifacts for type checking)
- Performance validation
- Accessibility testing
- Visual regression testing
- E2E testing
- SEO validation

Parallel execution maximizes CI speed by running independent jobs concurrently. Post-build jobs are held until type
definitions and built artifacts are available. Conditional execution (non-draft PRs only for performance, accessibility,
VRT, and E2E; main branch only for SEO validation) reduces CI time for work-in-progress PRs while ensuring full
validation before merge.

See the generated frontend CI workflow, e.g. `.github/workflows/frontend-main-ci.yml`, for the current job dependency graph.

---

## Testing Tools and CI Integration

The CI pipeline uses the following testing tools:

- **Vitest** for unit and integration testing, with coverage reporting uploaded as artifacts
- **MSW** (Mock Service Worker) for API mocking in integration tests
- **Playwright** for E2E and visual regression tests, run against the production build
- **axe-core** via Playwright for accessibility validation against WCAG standards
- **Lighthouse CI** for performance budget enforcement and Core Web Vitals audits

See the generated frontend CI workflow, e.g. `.github/workflows/frontend-main-ci.yml`, for current test configurations and commands.

---

## Static Analysis and Vulnerability Scanning

**Semgrep** (`.github/workflows/semgrep.yml`) performs static code analysis to detect security vulnerabilities and code
quality issues. It uses diff-aware scanning for PRs, analyzing only changed code for faster feedback.

**OSV-Scanner** (`.github/workflows/osv-scan.yml`) identifies known vulnerabilities in dependencies by scanning the
frontend lockfile against Google's Open Source Vulnerability database. Configuration lives in `osv-scanner.toml`.

---

## Deployment Workflows

Frontend is deployed as **Workers Static Assets** via `wrangler deploy --env <env>`. Both staging and production
workflows use the `deploy-workers` composite action (`.github/actions/deploy-workers/`), which:

1. Verifies `dist/` exists and is non-empty (pre-flight check)
2. Runs `wrangler deploy --env <env>` via `cloudflare/wrangler-action@v3`
3. Publishes a deployment summary to the GitHub step summary

The `--env` parameter controls the target environment: `--env production` serves `your-domain.com`,
`--env staging` serves `staging.your-domain.com`.

**Required secrets:** `CLOUDFLARE_API_TOKEN` (repo-level, passed via `secrets: inherit` from `release.yml`).

### Staging Deployment Flow

The staging deployment workflow (`.github/workflows/fe-deploy-staging.yml`) is triggered automatically from the release
workflow or via manual dispatch.

Process:

1. Validates deployment inputs (release tag, environment)
2. Downloads versioned and checksummed release archives from the GitHub Release
3. Extracts artifact to `frontend/dist/`
4. Invokes `deploy-workers` composite action with `environment: staging` and `service-path: frontend`
5. Provides a deployment summary with version and environment details

### Production Deployment Flow

The production deployment workflow (`.github/workflows/fe-deploy-production.yml`) is triggered by manual promotion
only -- there are no automatic production deployments.

Process:

1. Validates the release tag against existing GitHub Releases
2. Downloads verified release archives with SHA256 checksums
3. Verifies artifact integrity (checksum validation)
4. Extracts artifact to `frontend/dist/`
5. Invokes `deploy-workers` composite action with `environment: production` and `service-path: frontend`

The manual approval gate ensures human verification before any production deployment. Only verified release archives (
not CI artifacts) are used for production deployments.

See [CI/CD Architecture](../../rules/devops/cicd.md) for project-level security principles.

---

## VRT Baseline Update Process

The VRT baseline workflow (`.github/workflows/fe-generate-vrt-baselines.yml`) updates visual regression test screenshots
when intentional visual changes are made.

Process:

1. Runs Playwright on Linux to ensure CI environment compatibility
2. Generates baseline screenshots for all VRT tests
3. Creates an automated PR with updated screenshots
4. Includes the Playwright version in the PR description for traceability

Baselines should be updated deliberately (manual dispatch only) to prevent accidental visual change acceptance.

---

## Artifact Lifecycle

Release artifacts follow a three-stage lifecycle:

1. **Release workflow** builds and packages artifacts into versioned archives with SHA256 checksums, uploaded to GitHub
   Releases
2. **Staging deployment** downloads release archives from the GitHub Release, ensuring the staging environment runs the
   exact same artifacts that will go to production
3. **Production deployment** downloads and verifies the same release archives with checksum validation before deployment

This ensures artifact integrity and consistency across environments. CI build artifacts (`frontend-dist`,
`frontend-astro-types`) are used only within CI pipeline jobs and are never deployed directly.

See [CI/CD Architecture](../../rules/devops/cicd.md) for artifact management principles.
