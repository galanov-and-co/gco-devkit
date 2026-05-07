---
description: "Regenerate managed scaffold files when a new version of create-gco-app is released"
---

# Update Scaffold

**Last Updated:** 2026-05-06

## When to Use

When `@galanov-and-co/create-gco-app` releases a new version and you want to pull the latest managed
file updates (root configs, CI workflows, component boilerplate) into an existing project.

## Workflow

### 1. Pre-flight checks

1. Verify clean working tree: `git status --porcelain` — abort if dirty (stash or commit first)
2. Confirm the project has a scaffold manifest: root `package.json` must have a `gco-scaffold` field

### 2. Run the updater

From the project root:

```bash
npx @galanov-and-co/create-gco-app update
```

The command:
1. Reads the current scaffold version from `package.json#gco-scaffold.version`
2. Compares it against the installed create-gco-app version
3. If already current, exits with an informational message — no changes made
4. Creates branch `gco-update/<new-version>`
5. Regenerates all **managed files** (root configs, CI workflows, component scaffolds) from the new templates
6. Preserves all **developer-owned files** (your source code, product-specific configs)
7. Bumps `gco-scaffold.version` in `package.json`
8. Creates a commit with a summary of changed files

### 3. Review and merge

```bash
git diff main  # review what changed
```

Open a PR from `gco-update/<version>` into `main`. Review diffs — especially CI workflows and root configs
— to ensure no project customizations were overwritten. If conflicts exist, resolve manually.

## Constraints

- Working tree must be clean before running
- Only managed files are touched; developer-owned files are never modified
- Run from the project root (same directory as the root `package.json`)
