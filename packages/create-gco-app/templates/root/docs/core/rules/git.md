---
description: "Git workflow, branch naming, and commit message conventions"
project-guide-inline: true
---
# Git Workflow

**Last Updated:** 2026-02-01

---

## 1. Trunk-Based Development Model

Single protected trunk: `main` is always releasable.

---

## 2. Branch Naming Conventions

Use prefixes matching conventional commit types:

- `feat/<slug>` — new features
- `fix/<slug>` — bug fixes
- `perf/<slug>` — performance improvements
- `refactor/<slug>` — restructuring without behavior change
- `style/<slug>` — formatting, whitespace
- `test/<slug>` — adding/correcting tests
- `docs/<slug>` — documentation only
- `build/<slug>` — build system or dependencies
- `ci/<slug>` — CI/CD configuration
- `chore/<slug>` — maintenance, cleanup

Slugs: short, kebab-case, descriptive (`feat/user-login-ui`).

---

## 3. Commit Message Format

Follow conventional commits specification.

Reference: [commitlint.config.js](../../commitlint.config.js)

Use `[prefix]!:` or add `BREAKING CHANGE:` to footer in commit messages for breaking changes.

Don't specify AI agents as co-authors in commit messages.

More details in [releases.md](../how-to/releases.md)
