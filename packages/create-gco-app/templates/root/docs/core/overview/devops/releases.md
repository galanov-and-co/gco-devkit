---
description: "Release strategy, versioning scheme, and artifact management"
---
# Releases Overview

**Last Updated:** 2026-03-30
**How-To:** [Releases How-To](../../how-to/releases.md)
**How-To:** [Deployment How-To](../../how-to/deploy.md)
**Overview:** [CI/CD Overview](./cicd.md) — deployment pipeline architecture

---

## Release Workflow

**Release Please Workflow** (`.github/workflows/release.yml`):

- Triggers on `push` to `main`
- Creates/updates release PRs based on conventional commits
- On release PR merge: git tags and GitHub releases are created automatically
- Staging deploy is automatic; production deploy is manual (`workflow_dispatch`)

See [CI/CD Overview](./cicd.md) for the full deployment pipeline (artifact flow, composite actions, secrets).

---

## Changelog Automation

Changelogs are automatically generated from conventional commit messages by Release Please.

---

## Git Tag Naming

Tags use the `component` field from `release-please-config.json`: `{component}-v{version}`.

Examples: `frontend-template-v1.3.0`, `workers-api-template-v0.1.0`.

For new services, set the `component` in `release-please-config.json`.
