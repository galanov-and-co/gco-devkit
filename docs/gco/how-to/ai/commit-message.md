---
description: "Generate a conventional commit message from current changes"
---

# Commit Message

**Last Updated:** 2026-03-28
**Rule:** [Git Workflow](../../rules/git.md)

---

## When to Use

When changes are staged and ready to commit.

## Workflow

### 1. Analyze Changes

```bash
git status
git diff --cached          # Staged changes
git log --oneline -5       # Recent commit style
```

### 2. Draft Message

Follow conventional commits format. Reference `commitlint.config.js` for allowed types.

### 3. Commit

```bash
git commit -m "<type>(<optional-scope>): <subject>"
```

## Constraints

- Use `!` only when a change is truly breaking
- Do not add AI agent co-author lines
- Scope should match the primary affected area (e.g., `frontend`, `workers`, `docs`)
