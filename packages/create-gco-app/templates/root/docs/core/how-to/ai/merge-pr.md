---
description: "Merge an approved pull request into main with the correct strategy"
---

# Merge PR

**Last Updated:** 2026-03-28
**Rule:** [Git Workflow](../../rules/git.md)

---

## When to Use

When a PR has passed review, CI checks, and is ready to merge.

## Workflow

### 1. Verify PR State

```bash
gh pr view <PR_NUMBER> --json state,reviews,statusCheckRollup
```

Confirm:

- All CI checks pass
- Required reviews are approved
- No merge conflicts

### 2. Choose Merge Strategy

**Template sync branches** (`chore/sync-template-*`): use a **merge commit** to preserve upstream history.
Squash-merging a sync branch destroys the shared commit ancestry, causing the next `git merge template/main`
to re-conflict on every previously synced change.

```bash
# Template sync — preserve history
gh pr merge <PR_NUMBER> --merge --delete-branch
```

**All other branches**: use **squash merge** for a clean main history.

```bash
# Feature / fix / refactor — squash
gh pr merge <PR_NUMBER> --squash --delete-branch
```

### 3. Verify

```bash
git checkout main && git pull
```

## Constraints

- Only merge PRs with passing CI and approved reviews. If checks fail for reasons outside the PR scope (infra outage,
  billing, flaky external service), ask the user how to proceed
- **Never squash-merge template sync branches** — this breaks future syncs
- Use squash merge for all other branches to keep a clean main history
- Delete the feature branch after merge
