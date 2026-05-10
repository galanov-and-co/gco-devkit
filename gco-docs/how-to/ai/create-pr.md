---
description: "Create a pull request with quality gates, conventional title, and CI monitoring"
---
# Create PR

**Last Updated:** 2026-03-28
**Rule:** [Git Workflow](../../rules/git.md)

---

## When to Use

When changes on a feature branch are ready for review and merge.

## Workflow

### 1. Pre-flight Checks

Run in parallel:

```bash
git status                           # Check for untracked files
git diff                             # See staged and unstaged changes
git log --oneline main..HEAD         # Review commits on this branch
git diff main...HEAD                 # Full diff from branch point
```

Verify the branch tracks a remote and is up to date.

### 2. Analyze Changes

Review ALL commits on the branch (not just the latest). Draft:

- **PR title**: Under 70 characters, conventional commit prefix (feat, fix, etc.)
- **PR body**: Summary bullets, test plan checklist

### 3. Push and Create PR

```bash
git push -u origin <branch>
gh pr create --title "<title>" --body "<body>"
```

PR body format:

```markdown
## Summary
- <1-3 bullet points>
```

### 4. Monitor CI

```bash
gh pr checks <PR_NUMBER> --watch
```

If checks fail: diagnose, fix, push, re-check (max 2 cycles).

## Constraints

- Never force-push to main/master
- Do not commit files containing secrets (.env, credentials)
- Title must follow conventional commit format
- All quality gates must pass before the PR is considered ready
