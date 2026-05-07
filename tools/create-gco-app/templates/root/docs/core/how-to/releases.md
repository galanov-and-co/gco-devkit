---
description: "Release process, versioning, and changelog generation procedures"
---

# Releases How-To

**Last Updated:** 2026-03-30
**How-To:** [Deployment](./deploy.md) — staging and production deployment procedures
**Overview:** [Releases Overview](../overview/devops/releases.md)

---

## When to Use

When preparing a release, overriding version detection, or configuring Release Please for new packages.

## Release Flow

Releases are fully automated via Release Please:

1. Merge feature/fix PRs to `main` using conventional commits
2. Release Please automatically creates/updates a release PR per package (with changelog)
3. Review the release PR — verify version bump and changelog are correct
4. Merge the release PR — git tags and GitHub releases are created automatically
5. Staging deploy triggers automatically; production deploy is manual (`workflow_dispatch`)

No manual version bumping, tagging, or changelog editing required.

---

## Conventional Commits for Version Bumps

Follow the conventional commit format to trigger automatic version bumps:

- `fix:` → patch bump (0.1.0 → 0.1.1)
- `feat:` → minor bump (0.1.0 → 0.2.0)
- `feat!:` or `BREAKING CHANGE:` → major bump (0.1.0 → 1.0.0)

See [git-workflow.md](../rules/git.md) for complete conventional commit requirements.

---

## Manual Version Override

To override automatic version detection use `Release-As:` in commit messages or PR descriptions.

**In commit messages:**

```bash
# Force a specific version
git commit -m "feat: add new feature

Release-As: 2.0.0"

# Force a patch release for a feature
git commit -m "feat: small improvement

Release-As: patch"
```

**In PR descriptions:**

```markdown
## Summary

Add user profile management

Release-As: 1.5.0
```

---

## Release Please Configuration

Tracked packages are defined in `.github/release-please-config.json`. Each entry maps a workspace path
to its release type and component name:

```json
{
  "packages": {
    "frontend": { "release-type": "node", "component": "frontend-template" },
    "cloudflare/workers/api": { "release-type": "node", "component": "workers-api-template" },
    "backend/api": { "release-type": "go", "component": "backend-api-template" }
  }
}
```

Current versions are tracked in `.release-please-manifest.json`.

**Adding a new package:** add an entry to `packages` in the config, and add its path with version
`"0.0.0"` to the manifest.

