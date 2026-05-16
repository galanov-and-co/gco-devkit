# create-gco-app Root-Only Parity Review

Review date: 2026-05-14

Scenario: root-only scaffold, no components.

- New scaffold: `tools/create-gco-app/.scaffolded-dev-app`
- Legacy template: `/Users/agalanov/Code/new-project-template`

## Summary

The generated root-only scaffold is intentionally much smaller than the legacy template. Most of the missing legacy
surface appears to be explained by migration-era extraction: shared config packages, docs, MCP, CLIs, and reusable
GitHub workflows now live in `gco-devkit` packages instead of being copied into each project.

The main parity risks are not raw file count differences. They are root workflow mismatches:

- Several root scripts still advertise legacy-style local utilities or unqualified `npx` binaries that are not clearly
  installed in the scaffold.
- The generated `packageManager` pin can reject local pnpm commands when it differs from the devkit workspace pnpm.
- Renovate appears to replace Dependabot, which is likely intentional but should be called out as a product decision.

## Compact Inventory Diff

New-only meaningful files:

- `.gco.spec.json`
- `.npmrc`
- `AGENTS.md`
- `CLAUDE.md` as a symlink to `AGENTS.md`
- `renovate.json`
- `.github/workflows/gco-project-checks.yml`
- `.github/workflows/renovate.yml`
- `e2e/smoke.e2e.test.ts`

Legacy-only meaningful areas:

- Component trees: `frontend/`, `backend/`, `cloudflare/`
- In-repo shared packages: `packages/config-*`, `packages/eslint-local`, `packages/openapi-toolkit`,
  `packages/workers-logging`, `packages/license-check`
- In-repo utilities: `utils/**`, including setup, MCP, start-stack, worktree, template merge, stale override checks,
  animation capture
- Full docs corpus under `docs/core/**`, `docs/product/**`, and planning history
- Reusable GitHub actions under `.github/actions/**`
- Component CI/deploy workflows, `compose.server.yaml`, and `compose.cloudflare.yaml`
- Dependabot config: `.github/dependabot.yml`
- Legacy E2E page object/test: `e2e/page-objects/HomePage.ts`, `e2e/full-stack.e2e.test.ts`

| Legacy utility                                                 | New coverage                                                                                                                                                                                | Status                                                                                                        |
|----------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------|
| utils/mcp/**                                                   | @galanov-and-co/gco-mcp, wired via .mcp.json, .codex/config.toml, .ai/mcp/ mcp.json                                                                                                         | Covered                                                                                                       |
| utils/start-stack.ts                                           | @galanov-and-co/start-stack package exists; root script calls pnpm exec start-stack and root devDependencies include the package                                                            | Covered                                                                                                       |
| utils/check-stale-overrides.ts                                 | @galanov-and-co/check-stale-overrides package exists; root script calls pnpm exec check-stale-overrides and root devDependencies include the package                                        | Covered                                                                                                       |
| utils/capture-animation.ts                                     | @galanov-and-co/capture-animation package exists; root script calls pnpm exec capture-animation and root devDependencies include the package                                                | Covered                                                                                                       |
| utils/setup/**                                                 | Mostly replaced by create-gco-app create and create-gco-app check; old              setup:apply/setup:check intentionally removed                                                           | Covered as product change, not parity                                                                         |
| utils/worktree/create-worktree.ts                              | Root script still points to tsx utils/worktree/create-                              worktree.ts; no generated file/package found                                                            | Missing                                                                                                       |
| utils/merge-template.ts                                        | Root script still points to tsx utils/merge-template.ts; no                         generated file/package found                                                                            | Missing                                                                                                       |
| utils/delete-github-artifacts.sh, utils/delete-github-cache.sh | No generated file/package                                                           found                                                                                                   | Missing or intentionally dropped                                                                              |
| utils package configs/tests                                    | No utils/ package generated; pnpm-workspace.yaml no longer reserves utils                                                                         | Benign removed surface                                                                                        |

Main gap: tools/create-gco-app/templates/root/package.json.eta:16 advertises scripts for tools
that are either not installed or no longer scaffolded.

The packaged CLIs exist:

- @galanov-and-co/start-stack
- @galanov-and-co/check-stale-overrides
- @galanov-and-co/capture-animation

The root generated devDependencies now include the packaged CLIs above, and the root scripts use pnpm exec so they resolve from the local install.

The true missing decisions are worktree, template:merge, and delete GitHub artifact/cache utilities. Those look like
template-maintainer/devkit utilities, not generated-app utilities. I’d remove or gate those scripts unless generated
projects are expected to support template sync workflows.

Common root surfaces compared:

- `package.json`, `pnpm-workspace.yaml`, `.env.example`, `.gitignore`, `.dockerignore`, `.semgrepignore`
- `.mcp.json`, `.ai/mcp/mcp.json`, `.codex/*`, `.claude/settings.json`
- `commitlint.config.js`, `lefthook.yml`, release-please config/manifest
- README, docs index, E2E config, root workflows

## Findings

### 1. Root scripts reference missing or ambiguous tools

Classification: Likely gap

Where:

- New: `tools/create-gco-app/.scaffolded-dev-app/package.json`
- Legacy: `/Users/agalanov/Code/new-project-template/package.json`
- Template: `tools/create-gco-app/templates/root/package.json.eta`
- Catalog source: `tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml`

Difference:

Legacy scripts point to in-repo utilities:

- `tsx packages/openapi-toolkit/bin/openapi-codegen.ts`
- `tsx utils/check-stale-overrides.ts`
- `tsx utils/start-stack.ts`
- `tsx utils/capture-animation.ts`
- `tsx utils/worktree/create-worktree.ts`
- `tsx utils/merge-template.ts`

New root scripts point to package binaries or still reference missing local files:

- `npx openapi-codegen`
- `pnpm exec check-stale-overrides`
- `pnpm exec start-stack`
- `pnpm exec capture-animation`
- `tsx utils/worktree/create-worktree.ts`
- `tsx utils/merge-template.ts`

The scaffold does not contain `utils/` or `packages/`. Root `devDependencies` now include the packaged CLIs for
`check-stale-overrides`, `start-stack`, and `capture-animation`; `openapi:codegen`, `worktree`, and `template:merge`
still need separate decisions.

Impact:

Fresh generated projects can still advertise scripts that fail immediately or resolve the wrong package via `npx`.
This is especially risky for private scoped packages where the binary name is not the package name and where `.npmrc`
points `@galanov-and-co` to GitHub Packages.

Suggested action:

Update `templates/root/package.json.eta` so every root script has a real generated backing implementation.

Reasonable options:

- Add the relevant packaged CLIs as root `devDependencies` and use `pnpm exec <binary>`.
- Remove or gate scripts that are template-maintainer-only, such as `worktree` and `template:merge`.
- Avoid unqualified `npx <binary>` for private/internal tools unless the binary is guaranteed to resolve from an
  installed dependency.

Likely owners: `templates/root/package.json.eta` and `dependencies/pnpm/pnpm-workspace.yaml`.

### 2. Generated pnpm version can reject local commands

Classification: Likely gap

Where:

- New: `tools/create-gco-app/.scaffolded-dev-app/package.json`
- Devkit root: `package.json`
- Template: `tools/create-gco-app/templates/root/package.json.eta`

Difference:

The generated app pins `pnpm@11.1.2`, while this devkit workspace pins `pnpm@11.0.8`. During review,
`pnpm -C tools/create-gco-app/.scaffolded-dev-app exec ...` failed before command execution because the current pnpm
version did not match the generated `packageManager` field.

Impact:

This can make a fresh scaffold feel broken before users reach the intended tool behavior. It also makes dev-mode
scaffold verification noisy when the generator repo and generated output disagree on pnpm.

Suggested action:

Generate the `packageManager` field from the devkit/source package manager version, or make the version bump an explicit
dependency-source update that also updates the devkit root. If the newer version is intentional, document the required
pnpm/Corepack behavior in scaffold setup docs.

Likely owner: `templates/root/package.json.eta`.

### 3. Renovate replaces Dependabot

Classification: Needs decision

Where:

- New: `tools/create-gco-app/.scaffolded-dev-app/renovate.json`
- New: `tools/create-gco-app/.scaffolded-dev-app/.github/workflows/renovate.yml`
- Legacy: `/Users/agalanov/Code/new-project-template/.github/dependabot.yml`
- Template: `tools/create-gco-app/templates/root/renovate.json`
- Workflow template: `tools/create-gco-app/templates/.github/workflows/common/renovate.yml`

Difference:

The legacy template uses Dependabot. The new scaffold uses Renovate with a shared config:

```json
{
  "extends": [
    "local>galanov-and-co/gco-devkit//configs/renovate/default"
  ]
}
```

Impact:

This changes dependency update ownership, grouping, secret requirements, bot identity, and operational expectations. It
is likely an intentional migration-era improvement, but it is not legacy parity.

Suggested action:

Confirm Renovate is the intended standard for generated projects. If yes, document it as intentional and make sure
generated repositories clearly require `RENOVATE_TOKEN` or any other needed repository secret.

Likely owners: root Renovate template and common workflow template.

### 4. Root-only compose stack starts Traefik only

Classification: Benign drift

Where:

- New: `tools/create-gco-app/.scaffolded-dev-app/compose.yaml`
- Legacy: `/Users/agalanov/Code/new-project-template/compose.yaml`
- Template: `tools/create-gco-app/templates/root/compose.yaml.eta`

Difference:

The root-only scaffold renders `compose.yaml` with Traefik and an empty `include:` block. The legacy template includes
`compose.server.yaml`, `compose.cloudflare.yaml`, and a frontend service. `docker compose config` accepts the new file.

Impact:

This is valid for root-only, but the README still advertises `pnpm run stack:up` as a local dev stack command. In this
scenario it starts infrastructure only, not an app.

Suggested action:

Either keep this as acceptable root-only behavior or make README/dev-stack wording conditional when no app components
exist.

Likely owners: `templates/root/compose.yaml.eta` and `templates/root/README.md.eta`.

## Intentional Differences Observed

These appear acceptable unless a separate product decision says otherwise:

- Local `@galanov-and-co/*` `pnpm.overrides` in dev scaffold mode.
- Generated catalog dependency specs.
- Project identity values such as name, org, domain, version, and package manager metadata.
- Externalized shared docs/config/packages replacing copied legacy files.
- Shared GitHub workflow callers replacing large in-repo workflow/action implementations.
- Empty release-please package map for a no-component scaffold.
- New `AGENTS.md` adapter docs in generated projects, with `CLAUDE.md` symlinked to the same file.
- New `.npmrc` for the `@galanov-and-co` GitHub Packages registry.

## Open Decisions

- Should root-only scaffolds include any local dev stack command if no app service exists?
- Are `worktree` and `template:merge` meant for generated apps, or only for template/devkit maintainers?
- Is Renovate the permanent replacement for Dependabot?
- Should generated projects rely on packaged internal CLIs, copied local utility files, or both?

## Verification Notes

Commands run during review:

```bash
docker compose -f tools/create-gco-app/.scaffolded-dev-app/compose.yaml config
pnpm -C tools/create-gco-app dev check /Users/agalanov/Code/gco-devkit/tools/create-gco-app/.scaffolded-dev-app
```

Observed results:

- Docker Compose accepted the root-only `compose.yaml`.
- `create-gco-app check` reported `Checking project: dev-app (0 components)` and `All checks passed`.

Suggested next verification commands:

```bash
pnpm -C tools/create-gco-app exec vitest run src/create.integration.test.ts
pnpm -C tools/create-gco-app exec vitest run scripts/dev-scaffold.unit.test.ts
pnpm -C tools/create-gco-app scaffold:dev -- --components none
find tools/create-gco-app/.scaffolded-dev-app -maxdepth 3 -type f | sort
```
