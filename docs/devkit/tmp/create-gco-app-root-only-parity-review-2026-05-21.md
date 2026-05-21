# create-gco-app Root-Only Parity Review (2026-05-21)

Scenario: root-only scaffold (`pnpm scaffold:dev -- --components none`).
Compared `tools/create-gco-app/.scaffolded-dev-app` ↔ `/Users/agalanov/Code/new-project-template`.

## Summary

Most prior gaps are fixed. Packaged CLIs (`start-stack`, `check-stale-overrides`,
`capture-animation`, `gco-doctor`) are in root devDeps and used via `pnpm exec`.
`release-please-config.json` is generated. Reusable workflows wire through `gco-devkit`.

Remaining gaps cluster around **dead scripts/hooks copied verbatim from legacy that don't
apply to root-only**, plus the unchanged pnpm version mismatch.

New finding this review: `lefthook.yml` is **hardcoded** in `src/create.ts:241-279`, not
rendered from `templates/root/lefthook.yml.eta`. The hardcoded version drops the
`gco-doctor` pre-push hook that the Eta template includes, and adds dead `utils/*` hooks.

## Findings

### 1. Lefthook hardcoded, drifts from template — drops `gco-doctor` pre-push, ships dead `utils/` hooks

Severity: High · Classification: Likely gap

- Source: `tools/create-gco-app/src/create.ts:241-279` (hardcoded string array)
- Unused: `tools/create-gco-app/templates/root/lefthook.yml.eta` (template has the right shape)
- Output: `.scaffolded-dev-app/lefthook.yml`

Two consequences:
- **No `gco-doctor` pre-push.** Template would emit `pre-push.commands.gco-doctor: pnpm exec gco-doctor`; hardcoded emits `commands: {}`. Generated apps push without running the readiness check, even though the binary is in devDeps and the CI workflow exists.
- **Dead `utils-format` / `utils-lint-code` / `utils-lint-tsc` hooks.** All scoped to `root: 'utils'`; no `utils/` directory exists in a root-only scaffold (see finding #2 — `utils/` is gone in the new model). Silent no-op today, misleading, fragile if user later creates an unrelated `utils/`.

**Resolution (decided 2026-05-21):** render `templates/root/lefthook.yml.eta` end-to-end; delete the hardcoded array in `src/create.ts:241-284`. Before flipping the switch, the Eta template needs a pass to confirm it is current and valid for root-only:

- Drop the unconditional `utils-format` / `utils-lint-code` / `utils-lint-tsc` block at the bottom of the template — `utils/` no longer exists in scaffolded projects.
- Confirm the `gco-doctor` pre-push hook renders correctly when no components are present (no preceding/trailing whitespace artifacts from Eta).
- Confirm component-conditional blocks still render correctly for non-root-only scenarios (smoke-test by scaffolding with `--components frontend:main,worker:api`).
- Drop the orphan `templates/root/lefthook.yml.eta` reference if the `add` command relies on a different shape; otherwise consolidate.

Likely owners: `tools/create-gco-app/src/create.ts:241-284`, `tools/create-gco-app/templates/root/lefthook.yml.eta`.

### 2. Scripts point at files the scaffold never creates

Severity: High · Classification: Likely gap (unresolved from prior review)

- `.scaffolded-dev-app/package.json:15,20` (template: `templates/root/package.json.eta:17,22`)

```json
"worktree": "tsx utils/worktree/create-worktree.ts",
"template:merge": "tsx utils/merge-template.ts"
```

Neither file is scaffolded. Both look like devkit-maintainer utilities that leaked into the
generated-app template. `pnpm worktree` / `pnpm template:merge` fail immediately.

Action: remove both from `templates/root/package.json.eta`. If equivalents are needed,
package them like the other migrated CLIs and add to devDeps.

### 3. `openapi:codegen` emitted unconditionally with broken resolution

Severity: Medium-High · Classification: Likely gap

- `.scaffolded-dev-app/package.json:6-7` (template: `templates/root/package.json.eta:6-7`)

```json
"openapi:codegen": "npx openapi-codegen",
"openapi:codegen:check": "npx openapi-codegen --check"
```

- Unconditional even though no OpenAPI spec exists in root-only (the lefthook template already gates `openapi-codegen-check` on `hasComponentType.worker || hasComponentType.go`).
- `@galanov-and-co/openapi-toolkit` is **not** in root devDeps. `npx openapi-codegen` (no scope) probes the public registry for a bin that doesn't exist publicly. Fails regardless of component count.

Action: gate the two scripts on `hasComponentType.worker || hasComponentType.go`, switch to `pnpm exec openapi-codegen`, and add `@galanov-and-co/openapi-toolkit` to devDeps under the same conditional.

### 4. `packageManager` hardcoded to `pnpm@11.1.2`, mismatches devkit's `pnpm@11.0.8`

Severity: Medium · Classification: Likely gap (unresolved from prior review)

- Template: `templates/root/package.json.eta:50`
- Devkit root: `package.json:6` → `pnpm@11.0.8`

Any pnpm command run inside `.scaffolded-dev-app` from the devkit Corepack environment fails the version precheck. Hardcoded sha512 also couples the template to a specific binary distribution.

Action: read `packageManager` from devkit root at scaffold time, or treat pnpm bumps as a coordinated change touching both files.

### 5. `db:generate` emitted with no `@d1/*` workspaces (low)

Severity: Low · Classification: Benign drift

`"db:generate": "pnpm --filter '@d1/*' run db:generate"` is unconditional. Filter matches nothing; pnpm exits clean. Same "dead script" cluster as #2/#3 — fold into the same conditional pass keyed on `databases.d1.length > 0`.

### 6. `.claude/settings.json` drops legacy `permissions.allow` block

Severity: Low · Classification: Needs decision

Legacy pre-approved `Bash(find:*)`, `Bash(grep:*)`, `Bash(pnpm *)`, `Bash(git status*)`, etc. New scaffold has no `permissions` block. Generated projects will prompt on routine commands until the user clicks "always allow". UX regression, not functional.

Action: confirm whether minimization was intentional. If not, restore the allowlist into `templates/root/.claude/settings.json`.

## Intentional Differences (Acceptable)

- `link:` overrides for `@galanov-and-co/*` in dev-mode scaffolds; catalog dep specs.
- `pnpm.onlyBuiltDependencies` → `allowBuilds:` in `pnpm-workspace.yaml` (pnpm 11 mechanism).
- Renovate replaces Dependabot (config shared via `gco-devkit//configs/renovate/default`).
- MCP migrated from `utils/mcp/start.sh` to packaged `@galanov-and-co/gco-mcp` via `npx -y`.
- `AGENTS.md` primary, `CLAUDE.md` symlinked (legacy inverted).
- `.npmrc` for `@galanov-and-co` GitHub Packages registry.
- Per-facet CI workflows / composite actions extracted to `gco-devkit/.github/workflows/common/*` and `gco-devkit/.github/actions/*` — byte-mirror confirmed.
- Empty `release-please-config.json` packages map; placeholder `test.skip` smoke test; Traefik-only `compose.yaml`; minor `.gitignore` reshuffle. All correct for root-only.

## Resolved Since 2026-05-14

- `deps:overrides:check`, `stack:up`, `capture:animation` → `pnpm exec` with packages in devDeps ✓
- `.github/release-please-config.json` generated ✓
- Renovate workflow + config wired ✓
- `gco-doctor` workflow + devDep + README ✓ (local pre-push hook still missing — see #1)

## Still Unresolved From Prior Review

- `packageManager` mismatch (#4)
- `worktree` / `template:merge` reference non-existent files (#2)
- `openapi:codegen` uses unqualified `npx` (#3, plus now-known unconditional emission)

## Open Decisions

- Single source of truth for `lefthook.yml`: hardcoded array vs Eta template?
- Should `worktree` and `template:merge` exist in generated projects at all?
- Should `.claude/settings.json` carry the legacy `permissions.allow` list?
- Should `db:generate` / `openapi:codegen` scripts be conditional on matching resources?

## Verification Commands

```bash
pnpm -C tools/create-gco-app scaffold:dev -- --components none
pnpm -C tools/create-gco-app dev check tools/create-gco-app/.scaffolded-dev-app
docker compose -f tools/create-gco-app/.scaffolded-dev-app/compose.yaml config

# Reproduce the dead-script failures
( cd tools/create-gco-app/.scaffolded-dev-app && pnpm install \
  && pnpm openapi:codegen ; pnpm worktree ; pnpm template:merge )

# Reproduce the packageManager mismatch
pnpm -C tools/create-gco-app/.scaffolded-dev-app exec gco-doctor
```
