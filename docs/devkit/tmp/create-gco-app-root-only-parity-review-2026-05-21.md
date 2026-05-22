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

- **No `gco-doctor` pre-push.** Template would emit `pre-push.commands.gco-doctor: pnpm exec gco-doctor`; hardcoded
  emits `commands: {}`. Generated apps push without running the readiness check, even though the binary is in devDeps
  and the CI workflow exists.
- **Dead `utils-format` / `utils-lint-code` / `utils-lint-tsc` hooks.** All scoped to `root: 'utils'`; no `utils/`
  directory exists in a root-only scaffold (see finding #2 — `utils/` is gone in the new model). Silent no-op today,
  misleading, fragile if user later creates an unrelated `utils/`.

**Resolution (decided 2026-05-21):** render `templates/root/lefthook.yml.eta` end-to-end; delete the hardcoded array in
`src/create.ts:241-284`. Before flipping the switch, the Eta template needs a pass to confirm it is current and valid
for root-only:

- Drop the unconditional `utils-format` / `utils-lint-code` / `utils-lint-tsc` block at the bottom of the template —
  `utils/` no longer exists in scaffolded projects.
- Confirm the `gco-doctor` pre-push hook renders correctly when no components are present (no preceding/trailing
  whitespace artifacts from Eta).
- Confirm component-conditional blocks still render correctly for non-root-only scenarios (smoke-test by scaffolding
  with `--components frontend:main,worker:api`).
- Drop the orphan `templates/root/lefthook.yml.eta` reference if the `add` command relies on a different shape;
  otherwise consolidate.

Likely owners: `tools/create-gco-app/src/create.ts:241-284`, `tools/create-gco-app/templates/root/lefthook.yml.eta`.

### 2. Scripts point at files the scaffold never creates

Severity: High · Classification: Likely gap (unresolved from prior review)

- `.scaffolded-dev-app/package.json:15,20` (template: `templates/root/package.json.eta:17,22`)

```json
"worktree": "tsx utils/worktree/create-worktree.ts",
"template:merge": "tsx utils/merge-template.ts"
```

Neither file is scaffolded — `utils/` doesn't exist in the new model. `pnpm worktree` and
`pnpm template:merge` fail immediately.

#### Legacy `utils/` → current `gco-devkit` coverage audit

| Legacy `utils/` item                        | Current equivalent                             | Status                                                                    |
|---------------------------------------------|------------------------------------------------|---------------------------------------------------------------------------|
| `capture-animation.ts`                      | `tools/capture-animation/`                     | ✓ covered                                                                 |
| `check-stale-overrides.ts`                  | `tools/check-stale-overrides/`                 | ✓ covered                                                                 |
| `start-stack.ts`                            | `tools/start-stack/`                           | ✓ covered                                                                 |
| `mcp/**` (MCP server)                       | `tools/gco-mcp/`                               | ✓ covered                                                                 |
| `setup/**` (coordinator, facets, readiness) | `create-gco-app create` / `check`              | ✓ covered (product change)                                                |
| `worktree/create-worktree.ts`               | **to be packaged** as `tools/create-worktree/` | Preserve — root-level dev workflow utility for parallel feature worktrees |
| `merge-template.ts`                         | **dropped**                                    | Obsolete — we no longer use the old template-repo model                   |
| `delete-github-artifacts.sh`                | **to be moved** to `tools/gh-cleanup/`         | Devkit/org-admin tooling, not per-project (raw scripts, not packaged)            |
| `delete-github-cache.sh`                    | **to be moved** to `tools/gh-cleanup/`         | Devkit/org-admin tooling, not per-project (raw scripts, not packaged)            |

**Resolution (decided 2026-05-21):**

- **`merge-template.ts`** — drop. The new model is "scaffold once, evolve independently"; the legacy script depended on
  a `template` git remote that we no longer maintain. Remove the `template:merge` script entry from
  `templates/root/package.json.eta:22`.
- **`create-worktree.ts`** — preserve via packaging. Create a new `tools/create-worktree/` package (mirror
  `tools/start-stack/` shape: `bin` entry, `catalog:` versioned devDep, `pnpm exec create-worktree` call site). Wire it
  into the scaffolded root so `pnpm worktree <branch>` works from project root for parallel feature work:
    - Add `@galanov-and-co/create-worktree` to root `devDependencies` in `templates/root/package.json.eta`.
    - Add the package to the catalog in `tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml`.
    - Add `@galanov-and-co/create-worktree` to the dev-mode `link:` overrides emitted by
      `tools/create-gco-app/src/dev/deps.ts`.
    - Update the script to `"worktree": "pnpm exec create-worktree"` in `templates/root/package.json.eta:17`.
    - Port `.env` copy behavior and `--idea` IntelliJ-open flag from the legacy script.
- **`delete-github-artifacts.sh` / `delete-github-cache.sh`** — move both into a new `tools/gh-cleanup/` directory in
  `gco-devkit`. Raw scripts only (no `package.json`, not publishable, no catalog entry). Devkit-maintainer/org-admin
  tooling, not referenced by any generated project — no change needed in scaffold output.

Likely owners:

- `tools/create-gco-app/templates/root/package.json.eta:17,22`
- New `tools/create-worktree/` package
- `tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml` (catalog entry)
- `tools/create-gco-app/src/dev/deps.ts` (dev-mode link override)

### 3. `openapi:codegen` emitted unconditionally with broken resolution

Severity: Medium-High · Classification: Likely gap

- `.scaffolded-dev-app/package.json:6-7` (template: `templates/root/package.json.eta:6-7`)

```json
"openapi:codegen": "npx openapi-codegen",
"openapi:codegen:check": "npx openapi-codegen --check"
```

- Unconditional even though no OpenAPI spec exists in root-only (the lefthook template already gates
  `openapi-codegen-check` on `hasComponentType.worker || hasComponentType.go`).
- `@galanov-and-co/openapi-toolkit` is **not** in root devDeps. `npx openapi-codegen` (no scope) probes the public
  registry for a bin that doesn't exist publicly. Fails regardless of component count.

**Resolution (decided 2026-05-21):** gate the two scripts on `hasComponentType.worker || hasComponentType.go`, switch
to `pnpm exec openapi-codegen`, and add `@galanov-and-co/openapi-toolkit` to root devDeps under the same conditional.

Likely owners:

- `tools/create-gco-app/templates/root/package.json.eta:6-7` (conditional script emission)
- `tools/create-gco-app/templates/root/package.json.eta` devDeps block (conditional devDep)
- `tools/create-gco-app/src/dev/deps.ts` (already has `@galanov-and-co/openapi-toolkit` link override — verify it still applies)

### 4. `packageManager` hardcoded to `pnpm@11.1.2`, mismatches devkit's `pnpm@11.0.8`

Severity: Medium · Classification: Likely gap (unresolved from prior review)

- Template: `templates/root/package.json.eta:50`
- Devkit root: `package.json:6` → `pnpm@11.0.8`

Any pnpm command run inside `.scaffolded-dev-app` from the devkit Corepack environment fails the version precheck.
Hardcoded sha512 also couples the template to a specific binary distribution.

**Resolution (decided 2026-05-21):** static alignment. Bump devkit root `package.json` from `pnpm@11.0.8` to
`pnpm@11.1.2+sha512.{hash}` to match the template. Future pnpm bumps are a coordinated two-file change. No
automation, no dynamic read at scaffold time.

Applied: `/Users/agalanov/Code/gco-devkit/package.json:6` updated to `pnpm@11.1.2+sha512.415a1cc...`.

### 5. `db:generate` at root level is obsolete under the new migration model

Severity: Low · Classification: Likely gap

- Output: `.scaffolded-dev-app/package.json:13`
- Template: `templates/root/package.json.eta:13`

Legacy script: `"db:generate": "pnpm --filter '@d1/*' run db:generate"` — fan-out to per-package `drizzle-kit generate`.

#### Validation: is the legacy approach still valid?

**Legacy model:** each `@d1/*` package's `db:generate` invoked `drizzle-kit generate` directly. The root script fanned
out via `pnpm --filter`.

**New model (see `tools/d1-migrate/`, `tools/postgres-migrate/`):** each database package exposes a per-package script
that delegates to the unified CLI. Generated D1 package (`templates/databases/d1/package.json.eta:14-19`) now wires:

```json
"db:generate": "d1-migrate generate",
"db:check": "d1-migrate check",
"db:migrate:local": "d1-migrate local",
"db:migrate:staging": "d1-migrate staging",
"db:migrate:production": "d1-migrate production",
"db:status": "d1-migrate status"
```

The `d1-migrate` CLI discovers compliant schema directories (`schema.ts` + `drizzle.config.ts` + `migrations/`) under
`cwd` and runs drizzle-kit / wrangler internally. `postgres-migrate` mirrors this with goose for Postgres.

Root-level fanout still mechanically works (it calls the per-package script, which delegates to `d1-migrate`), but the
new model is **per-package by design**:

- No root counterpart exists for `db:migrate:local`, `db:check`, `db:status`, etc. Having only `db:generate` at root is
  asymmetric and misleading.
- Discovery now happens inside `d1-migrate`, not via `pnpm --filter`.
- For root-only scaffolds the script is dead (no `@d1/*` packages exist).

**Resolution (decided 2026-05-21):** drop `db:generate` from `templates/root/package.json.eta:13`. No replacement at
root — users invoke migrations per-package (`pnpm --filter @d1/<name> run db:generate` if they want a one-off, or `cd`
into the package and run `pnpm db:generate`). The per-package scripts (already correctly wired in
`templates/databases/d1/package.json.eta`) remain the canonical interface.

Likely owner: `tools/create-gco-app/templates/root/package.json.eta:13`.

### 6. `.claude/settings.json` drops legacy `permissions.allow` block

Severity: Low · Classification: Needs decision

Legacy pre-approved `Bash(find:*)`, `Bash(grep:*)`, `Bash(pnpm *)`, `Bash(git status*)`, etc. New scaffold has no
`permissions` block. Generated projects will prompt on routine commands until the user clicks "always allow". UX
regression, not functional.

Action: confirm whether minimization was intentional. If not, restore the allowlist into
`templates/root/.claude/settings.json`.

**Resolution (decided 2026-05-21):** minimization was intentional

## Intentional Differences (Acceptable)

- `link:` overrides for `@galanov-and-co/*` in dev-mode scaffolds; catalog dep specs.
- `pnpm.onlyBuiltDependencies` → `allowBuilds:` in `pnpm-workspace.yaml` (pnpm 11 mechanism).
- Renovate replaces Dependabot (config shared via `gco-devkit//configs/renovate/default`).
- MCP migrated from `utils/mcp/start.sh` to packaged `@galanov-and-co/gco-mcp` via `npx -y`.
- `AGENTS.md` primary, `CLAUDE.md` symlinked (legacy inverted).
- `.npmrc` for `@galanov-and-co` GitHub Packages registry.
- Per-facet CI workflows / composite actions extracted to `gco-devkit/.github/workflows/common/*` and
  `gco-devkit/.github/actions/*` — byte-mirror confirmed.
- Empty `release-please-config.json` packages map; placeholder `test.skip` smoke test; Traefik-only `compose.yaml`;
  minor `.gitignore` reshuffle. All correct for root-only.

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
( cd tools/create-gco-app/.scaffolded-dev-app && pnpm install && pnpm exec gco-doctor )
docker compose -f tools/create-gco-app/.scaffolded-dev-app/compose.yaml config

# Reproduce the dead-script failures
( cd tools/create-gco-app/.scaffolded-dev-app && pnpm install \
  && pnpm openapi:codegen ; pnpm worktree ; pnpm template:merge )

# Reproduce the packageManager mismatch
pnpm -C tools/create-gco-app/.scaffolded-dev-app exec gco-doctor
```
