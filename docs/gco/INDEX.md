# Documentation Index

**Last Updated:** 2026-05-17

Curated human entrypoint for the universal GCO documentation corpus. AI agents discover this corpus via `gco-mcp`'s `projectGuide()` and `docsIndex()`.

## Discovery Workflow

1. Read this index to identify relevant documents for your task.
2. Load universal rules: `rules/*.md` and scope-specific `rules/[scope]/*.md`.
3. Load project-specific rules from the project's own `docs/rules/` (project-specific takes precedence over universal).
4. Load how-tos on-demand when performing a specific task; load overviews on-demand when building system understanding.

## Rules

### Project-Wide

- [Tech Stack](./rules/tech-stack.md)
- [Code Style](./rules/code-style.md)
- [Git](./rules/git.md)
- [Documentation](./rules/documentation.md)

### Frontend

- [Tech Stack](./rules/frontend/tech-stack.md)
- [Styling](./rules/frontend/styling.md)
- [UI Patterns](./rules/frontend/ui-patterns.md)
- [Code Quality](./rules/frontend/code-quality.md)
- [Testing](./rules/frontend/testing.md)
- [Performance](./rules/frontend/performance.md)
- [Assets](./rules/frontend/assets.md)
- [SEO](./rules/frontend/seo.md)
- [Security](./rules/frontend/security.md)
- [Modulith](./rules/frontend/modulith.md)
- [Production Readiness](./rules/frontend/production-readiness.md)
- [CI/CD](./rules/frontend/cicd.md)

### Go

- [Tech Stack](./rules/go/tech-stack.md)
- [Code Quality](./rules/go/code-quality.md)
- [Testing](./rules/go/testing.md)
- [Modulith](./rules/go/modulith.md)

### Mobile

- [Tech Stack](./rules/mobile/tech-stack.md)
- [Code Quality](./rules/mobile/code-quality.md)
- [Testing](./rules/mobile/testing.md)
- [Security](./rules/mobile/security.md)

### Workers

- [Tech Stack](./rules/workers/tech-stack.md)
- [Logging](./rules/workers/logging.md)
- [D1](./rules/workers/d1.md)
- [Modulith](./rules/workers/modulith.md)

### DevOps

- [CI/CD](./rules/devops/cicd.md)

### Packages

- [Shared Packages](./rules/packages/shared-packages.md)
- [OpenAPI Package Rules](./rules/packages/openapi.md)

### AI

- [Workflow](./rules/ai/workflow.md)

## How-To

### Project-Wide

- [Add API Endpoint](./how-to/add-api-endpoint.md)
- [Add API Component](./how-to/add-api-component.md)
- [D1](./how-to/d1.md)
- [Deploy](./how-to/deploy.md)
- [Dev Stack](./how-to/dev-stack.md)
- [Releases & Versioning](./how-to/releases.md)
- [Scaffold a New Project](./how-to/scaffold.md)

### Frontend

- [Frontend Modes](./how-to/frontend/frontend-modes.md)

### Mobile

- [Dev Setup](./how-to/mobile/dev-setup.md)
- [Release](./how-to/mobile/release.md)
- [SDK Upgrade](./how-to/mobile/sdk-upgrade.md)

### AI

- [Bootstrap MVP](./how-to/ai/bootstrap-mvp.md)
- [Code Review](./how-to/ai/code-review.md)
- [Commit Message](./how-to/ai/commit-message.md)
- [Create PR](./how-to/ai/create-pr.md)
- [Execute Plan](./how-to/ai/execute-plan.md)
- [Merge PR](./how-to/ai/merge-pr.md)
- [Plan](./how-to/ai/plan.md)
- [Quality Check](./how-to/ai/quality-check.md)
- [Update Docs](./how-to/ai/update-docs.md)
- [Update Scaffold](./how-to/ai/update-scaffold.md)
- [Validate Animation](./how-to/ai/validate-animation.md)
- [Validate UI](./how-to/ai/validate-ui.md)

## Overview

### System

- [Local Dev MCP](./overview/local-dev-mcp.md)
- [Assistant Adapters](./overview/assistant-adapters.md)
- [Bootstrap MVP](./overview/bootstrap-mvp.md)

### DevOps

- [CI/CD](./overview/devops/cicd.md)
- [Dev Stack](./overview/devops/dev-stack.md)
- [Releases & Versioning](./overview/devops/releases.md)

### Edge

- [D1](./overview/edge/d1.md)
- [Logging](./overview/edge/logging.md)
- [Observability](./overview/edge/observability.md)
- [Workers Modulith](./overview/edge/workers-modulith.md)

### Frontend

- [CI/CD](./overview/frontend/cicd.md)
- [Frontend Modes](./overview/frontend/frontend-modes.md)
- [Performance](./overview/frontend/performance.md)
- [SEO](./overview/frontend/seo.md)
- [Styling](./overview/frontend/styling.md)
- [Testing](./overview/frontend/testing.md)

### Packages

- [OpenAPI](./overview/packages/openapi.md)

## Index Maintenance

When adding, removing, renaming, or moving any rule, how-to, or overview document, update this index in the same change. The validator (`gco-doctor`) does not enforce index entries against filesystem state — humans curate this index.
