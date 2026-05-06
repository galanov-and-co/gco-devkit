---
description: "CI/CD pipeline rules, naming conventions, and security constraints"
---
# CI/CD Rules

**Last Updated:** 2026-05-04
**Overview:** [CI/CD Overview](../../overview/devops/cicd.md) — workflow file map, artifact flow, adding new services

---

**See Also:**

- [Frontend CI/CD Implementation](../frontend/cicd.md) — frontend-specific workflows, tools, and
  configurations

This document defines architectural principles for CI/CD that apply across all packages. For implementation details
specific to each facet, see the links above.

---

## 1. Package Naming Conventions

Package names follow npm naming conventions (lowercase, hyphens, dots).

Release tags use the `component` field from `release-please-config.json`: `{component}-v{version}`.

Artifact names: `{package-name}-{version}.tar.gz`.

---

## 2. Workflow Structure

Split workflows into focused jobs such as build, checks, deploy, etc.

Make jobs reusable and independently executable.

Enable job re-ordering without breaking dependencies.

---

## 3. Code Reuse

Package common setup as composite actions (e.g., Node.js setup, pnpm install, deploy-docker).

Use reusable workflows for shared CI patterns. Generic workflows live in `gco-devkit/.github/workflows/common/` (e.g., `go-ci.yml`, `workers-ci.yml`) and are referenced via `galanov-and-co/gco-devkit/.github/workflows/common/*.yml@actions/v1`. Project-specific CI keeps its own workflow files as thin callers.

---

## 4. Artifact Management

Generate SHA256 checksums for sensitive artifacts (e.g., release packages) requiring verification.

Reuse identical artifacts across different environments to ensure consistency.

Verify checksums before deployment.

### Retention Policy

Every `upload-artifact` step must specify an explicit `retention-days` value. Three tiers: 7, 14, and 30 days.

When adding a new artifact upload, choose the shortest tier that meets the artifact's review/debugging needs.

### Automated Storage Cleanup

A daily scheduled workflow (`.github/workflows/cleanup-storage.yml`) prevents storage quota exhaustion.

Artifacts and caches share the same GitHub Actions storage quota (500 MB free / 2 GB Pro).

---

## 5. Deterministic Builds

Pin tool versions in workflow files.

Use isolated working directories per job.

Match workflow tool versions with the package.json engines field.

---

## 6. Performance Optimization

Enable dependency caching.

Use job concurrency for parallel execution.

Auto-cancel outdated workflow runs on new pushes.

---

## 7. Security Requirements

Use least-privilege permissions (minimal scopes).

Protect production environments with required reviewers.

Verify all artifact integrity with checksums.

SSH-based deploy actions must use `StrictHostKeyChecking=accept-new` (not `no`), validate inputs before
remote execution, and clean up key material via `trap`.

---

## 8. Observability Rules

Persist test/coverage/lint reports as workflow artifacts.

Fail jobs on quality gate violations.

Upload reports for debugging and transparency.

---

## 9. Dependency Management

We use self-hosted Renovate for dependency management. Configuration: `renovate.json` at the repo root,
extending the shared preset from `gco-devkit`. Runner workflow: `.github/workflows/renovate.yml`.

Group minor and patch updates per package manager to reduce PR noise. Major updates arrive as separate PRs.

---

## 10. Multi-Package Architecture

`release.yml` triggers on `push` to `main` so adding new services does not require release workflow changes.

Service type detection is automatic: `go.mod` → Go pipeline (Docker build + GHCR push), `package.json` →
Node pipeline (build artifact + Workers deploy).

---

## 11. Docker Image Management

Go services are published to GHCR as `ghcr.io/{owner}/{repo}/{component}:{version}`.

Image tags must match the release version exactly (no `latest` tag in CI).

Deploy workflows must verify image existence via `docker manifest inspect` before deploying.

---

## 12. Deploy Concurrency

Deploy workflows must define a `concurrency` group keyed on service + environment to prevent parallel
deploys to the same target. Use `cancel-in-progress: false` — never cancel an in-progress deploy.
