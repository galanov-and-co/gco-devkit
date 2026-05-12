# Fast Dev Iteration for `@galanov-and-co/*` Packages

**Created:** 2026-05-12
**Status:** Proposed
**Facets affected:** root `pnpm-workspace.yaml`, `tools/create-gco-app` (scaffold engine + CLI),
`packages/workers-logging`

---

## Motivation

Today, when a developer changes a devkit package (e.g. `packages/openapi-toolkit`, `configs/typescript`), there is no
fast way to see the change take effect in a consumer:

- The in-repo `.dev-scaffold/dev-app` is generated from `pnpm scaffold:dev`, but every `@galanov-and-co/*` dep resolves
  to a **published version from GitHub Packages** (the templates pin `"latest"`, so
  `dev-app/node_modules/@galanov-and-co/config-typescript` is a real symlink to
  `.pnpm/@galanov-and-co+config-typescript@1.0.0_…`, **not** to `configs/typescript/`).
- Real external consumer projects (your product repos checked out as siblings to `gco-devkit`) have the same problem:
  they install from the registry, full stop.

The only way to test a devkit change today is to publish a new version, wait past `min-release-age`, and re-install.
This is unworkable for tight iteration.

## Goals

1. **Inner loop** — editing a devkit package and re-running type-check/tests in the in-repo scaffolded app should pick up
   the change with no publish step.
2. **External loop** — a developer working in a product repo next door to `gco-devkit` should be able to flip a switch,
   install once, and see local devkit edits without further intervention.
3. **Reversibility** — both loops must have a clean "off switch" that returns to published-version behavior, so the
   templates themselves remain pristine for end users.

## Non-goals

- Replacing the existing publish/release flow. Real releases still go through Release Please → GitHub Packages.
- Solving "fast publish" (dev channels, prereleases). Out of scope; covered separately.
- Solving the `"latest"` → semver range migration. Tracked under the separate "Consolidate template dependency specs"
  task.

## Approach

Two scoped changes:

- **Scope 1** — rename and flatten the dev-scaffold output directory from
  `tools/create-gco-app/.dev-scaffold/dev-app/` to `tools/create-gco-app/.scaffolded-dev-app/` (drops the unused
  multi-project nesting), make it a workspace member of the outer (`gco-devkit`) workspace, rewrite its
  `@galanov-and-co/*` deps to `workspace:*`, and strip its inner registry config. Optional `--published` flag preserves
  today's behavior for parity testing.
- **Scope 2** — add `create-gco-app dev link` / `dev unlink` subcommands that inject and remove a `pnpm.overrides` block
  in an external consumer's `package.json`, pointing each `@galanov-and-co/*` at the sibling devkit checkout.

---

## Scope 1 — Inner loop (devkit dev → `.scaffolded-dev-app/`)

### Current state

- `pnpm scaffold:dev` (in `tools/create-gco-app/scripts/dev-scaffold.ts`) runs
  `createProject({install: false, git: false})` and emits a full project tree under
  `tools/create-gco-app/.dev-scaffold/dev-app/`.
- The script supports `--project-name <name>` and `--out-dir <path>` flags to allow side-by-side previews under
  `.dev-scaffold/`, but in practice only the default `dev-app` is ever generated. The nesting (`.dev-scaffold/dev-app/`)
  exists solely to support that unused multi-project capability.
- That tree includes its own `pnpm-workspace.yaml`, its own `.npmrc` (with
  `@galanov-and-co:registry=https://npm.pkg.github.com`), and component packages whose `package.json` files reference
  `@galanov-and-co/*` with `"latest"` (or, after the consolidation task, a real range like `"^1.0.0"`).
- The root `gco-devkit` workspace globs (`configs/*`, `docs/gco`, `packages/*`, `tools/*`) do not reach into
  `.dev-scaffold/`.
- `.dev-scaffold/` is gitignored.

### Proposed changes

#### 1. Rename and flatten the dev-scaffold output directory

Today's path is `tools/create-gco-app/.dev-scaffold/dev-app/`. Move to a single fixed path
`tools/create-gco-app/.scaffolded-dev-app/` that directly holds the project files. This is a prerequisite for the
workspace-glob change in step 2 — without flattening, every glob would need an extra `/*/` layer to walk through the
unused project-name directory.

Concrete changes:

- Rename the parent directory: `.dev-scaffold/` → `.scaffolded-dev-app/`. Since it's gitignored and regenerated on
  demand, no content migration is needed; just delete the old directory and update references.
- Drop the project-name sub-directory: scaffold output is written directly into `.scaffolded-dev-app/`, not
  `.scaffolded-dev-app/<project-name>/`.
- In `scripts/dev-scaffold.ts`:
  - Remove the `--project-name` and `--out-dir` flags from `parseDevScaffoldArgs` and from help text. The output path is
    fixed.
  - Simplify `resolveDevOutDir` to return the fixed `SCAFFOLDED_DEV_APP` constant; keep an `isPathInside` check as
    defensive guard if any downstream code passes a relative path.
  - Rename internal constants (`DEV_SCAFFOLD_ROOT` → `SCAFFOLDED_DEV_APP`).
- Update `scripts/dev-scaffold.unit.test.ts`: remove tests for `--project-name` / `--out-dir`; add a test that confirms
  the fixed output path.
- Update `.gitignore`: replace the `.dev-scaffold` entry with `.scaffolded-dev-app`.
- Update `tools/create-gco-app/README.md`: any mention of `.dev-scaffold/dev-app/` becomes `.scaffolded-dev-app/`; drop
  the documented `--project-name` / `--out-dir` flags.
- Grep sweep: confirm no other code or docs reference `.dev-scaffold/dev-app/` (historical planning docs under
  `docs/devkit/planning/` may mention it but are immutable history — leave them).

#### 2. Make `.scaffolded-dev-app/**` a workspace member

Extend root `pnpm-workspace.yaml`:

```yaml
packages:
  - "configs/*"
  - "docs/gco"
  - "packages/*"
  - "tools/*"
  # Dev-scaffold preview tree — gitignored output of `pnpm scaffold:dev`.
  # Membership lets generated component packages resolve `@galanov-and-co/*`
  # via `workspace:*` instead of the registry.
  - "tools/create-gco-app/.scaffolded-dev-app"
  - "tools/create-gco-app/.scaffolded-dev-app/frontend/*"
  - "tools/create-gco-app/.scaffolded-dev-app/cloudflare/workers/*"
  - "tools/create-gco-app/.scaffolded-dev-app/cloudflare/d1/*"
  - "tools/create-gco-app/.scaffolded-dev-app/e2e"
```

These globs are intentionally specific to the layouts the scaffold generates. A `**` recursive glob would also pick up
`node_modules` and other noise.

#### 3. Post-process generated output in `scaffold:dev`

Add a final step to `tools/create-gco-app/scripts/dev-scaffold.ts`, after `createProject(...)` and before exit:

- **Delete** `.scaffolded-dev-app/pnpm-workspace.yaml` — pnpm does not support nested workspaces; the outer workspace
  now owns everything.
- **Delete** `.scaffolded-dev-app/.npmrc` — no registry queries should happen for `@galanov-and-co/*`; they resolve as
  workspace siblings.
- **Rewrite `@galanov-and-co/*` deps to `workspace:*`** in every `package.json` under `.scaffolded-dev-app/`. Walk the
  tree (root + each component) and for each dep entry whose key starts with `@galanov-and-co/`, replace the value with
  `"workspace:*"`.
- **Leave non-`@galanov-and-co/*` deps untouched** — those still resolve from the registry as normal.
- **Internal `@d1/main` etc. `workspace:*` refs** continue to work — they're now siblings in the outer workspace too.

#### 4. Pre-build devkit packages with build steps

`packages/workers-logging` exports `dist/index.js` (no `"source"` condition). For a `workspace:*` consumer to import it
at type-check or runtime, `dist/` must exist.

Add a one-shot pre-build step to `scaffold:dev` before regeneration:

```ts
// Sketch — actual impl in scripts/dev-scaffold.ts
await execa('pnpm', [
    '-r',
    '--filter', './packages/*',
    '--filter', './configs/*',
    'run', '--if-present', 'build',
]);
```

Only packages with a `build` script run; `configs/*` (no build) are no-ops; `packages/workers-logging` builds;
`packages/openapi-toolkit` exports source directly via its existing `"./src/*"` exports map, so the build is a no-op for
it too.

This adds ~1–2s to `scaffold:dev` cold runs. For `--watch` mode, builds re-run when a package source changes —
acceptable for the workflow.

A follow-up (out of scope here) is to add a `"source"` export condition to `workers-logging` so consumers that handle TS
natively (vitest, vite, wrangler) skip the build entirely.

#### 5. Optional `--published` flag for parity testing

When passed, skip step 3 (post-process) and step 4 (pre-build). The generated app then matches exactly what a real user
would get from `npx create-gco-app create`. Useful before a release to validate the published artifact.

`--published` implies `pnpm install` happens against the registry — the script should print a hint reminding the
developer to `cd .scaffolded-dev-app && pnpm install` themselves (the script does not auto-install in either mode).

### Files touched

| File                                                     | Change                                                                                                                                                                                                                                          |
|----------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `/pnpm-workspace.yaml`                                   | Add `.scaffolded-dev-app` and nested component globs                                                                                                                                                                                            |
| `/.gitignore`                                            | Replace `.dev-scaffold` entry with `.scaffolded-dev-app`                                                                                                                                                                                        |
| `tools/create-gco-app/scripts/dev-scaffold.ts`           | Drop `--project-name` / `--out-dir` flags; rename constants to `SCAFFOLDED_DEV_APP`; simplify `resolveDevOutDir`; add pre-build step; add `--published` flag; add post-process step (delete workspace.yaml + .npmrc, rewrite `@galanov-and-co/*` → `workspace:*`) |
| `tools/create-gco-app/scripts/dev-scaffold.unit.test.ts` | Remove `--project-name` / `--out-dir` tests; add fixed-path test; add `--published` arg test; add post-process correctness test on a fixture                                                                                                    |
| `tools/create-gco-app/README.md`                         | Replace `.dev-scaffold/dev-app/` paths with `.scaffolded-dev-app/`; remove `--project-name` / `--out-dir` documentation; document the loop: edit package → `pnpm install` from repo root → `tsc` in scaffolded app sees changes                  |

### Validation

- `pnpm scaffold:dev` from `tools/create-gco-app/`.
- Output appears at `tools/create-gco-app/.scaffolded-dev-app/` (no nested `dev-app/` directory).
- `pnpm install` from repo root — should symlink `@galanov-and-co/*` from
  `.scaffolded-dev-app/**/node_modules/` to the devkit's actual package directories.
- Verify with `ls -la .scaffolded-dev-app/cloudflare/workers/api/node_modules/@galanov-and-co/workers-logging` —
  should point at the devkit's `packages/workers-logging` (or the pnpm store equivalent).
- Edit a config file (e.g. add a rule to `configs/eslint/index.js`); re-run `eslint` from inside the scaffolded app →
  new rule applies without re-publishing.
- Edit `packages/workers-logging/src/index.ts`; re-run the package's `build`; re-run `tsc` inside the scaffolded app →
  changes visible.
- `pnpm scaffold:dev --published` regenerates a faithful published-style project; manual install against registry
  succeeds.

### Risks & open questions

- **Nested workspace warnings.** Some pnpm versions warn (or error) if a directory inside the workspace contains its own
  `pnpm-workspace.yaml`. The post-process step deletes the inner one, so this should be fine; verify on pnpm 11.
- **Generated lockfile churn.** Adding `.scaffolded-dev-app` as workspace members means the root `pnpm-lock.yaml` now
  includes all scaffolded-app deps. This bloats the lockfile and may cause noise on every `scaffold:dev` regenerate.
  Mitigation: ignore the scaffolded app's transitive deps' churn — `pnpm-lock.yaml` is regenerated frequently anyway.
  If this becomes a problem, fallback is Scope-1 Approach B below.
- **CI**: CI must continue to install with `--frozen-lockfile`. The scaffolded app is gitignored, so its content never
  reaches CI — the lockfile won't reference it on a clean checkout. Verify: run `pnpm install --frozen-lockfile` from
  a clean checkout without `.scaffolded-dev-app/` and confirm it succeeds.

### Approach B (fallback)

If the workspace-membership approach hits unforeseen pnpm issues (e.g. lockfile churn unmanageable, nested workspace
errors persist), fall back to **pnpm overrides**:

- Don't touch root `pnpm-workspace.yaml`.
- In the post-process step, write `pnpm.overrides` into the scaffolded app's root `package.json`:
  ```jsonc
  {
    "pnpm": {
      "overrides": {
        "@galanov-and-co/workers-logging": "link:../../../packages/workers-logging",
        "@galanov-and-co/config-typescript": "link:../../../configs/typescript",
        // ... one per published internal package
      }
    }
  }
  ```
- Keep the scaffolded app's `pnpm-workspace.yaml` and `.npmrc` as-is.
- Run `pnpm install` from inside `.scaffolded-dev-app` to materialize the links.

Note: the relative paths above shrink by one level vs. the pre-flatten layout, because `.scaffolded-dev-app/` sits one
level higher than `.dev-scaffold/dev-app/` did.

This is the same mechanism as Scope 2, just applied to the in-repo scaffolded app. Slightly less first-class (overrides
feel like overrides), but no impact on the outer workspace.

---

## Scope 2 — External consumer repo (`dev link` / `dev unlink`)

### Current state

- `tools/create-gco-app/` ships a CLI with `create`, `add`, `check`, `update` subcommands (see `src/commands/`).
- An external consumer project — generated by `npx create-gco-app create …` and checked out as a sibling to
  `gco-devkit/` — installs `@galanov-and-co/*` from GitHub Packages.
- There's no supported way to point a consumer at a local devkit checkout.

### Proposed changes

Add two new CLI subcommands under a `dev` group:

```
create-gco-app dev link   [--devkit-path <path>] [--dry-run]
create-gco-app dev unlink [--dry-run]
```

#### `dev link`

1. Resolve the consumer's root `package.json` — walk up from cwd until found, error if none.
2. Resolve the devkit path:
    - From `--devkit-path` if passed.
    - Else from `$GCO_DEVKIT_PATH` if set.
    - Else default to `../gco-devkit` relative to the consumer root.
    - Validate the path: must contain a `pnpm-workspace.yaml` AND a `tools/create-gco-app/` directory.
3. Enumerate published packages: walk the devkit's `packages/*`, `configs/*`, `docs/gco`, and `tools/*` directories,
   read each `package.json`, and collect every name starting with `@galanov-and-co/`. (This is the same set as the
   README's "Published Packages" table.)
4. Read the consumer's root `package.json`. If a `pnpm.overrides` block exists, preserve it; otherwise create it.
5. For each enumerated `@galanov-and-co/<name>` package, set:
   ```
   pnpm.overrides["@galanov-and-co/<name>"] = "link:<relative-path-from-consumer-root>"
   ```
   The relative path resolves to the devkit package's directory.
6. If any `@galanov-and-co/<name>` key already exists in `pnpm.overrides` (rare — users have no reason to override
   internal packages manually), warn and abort unless `--force` is passed. This protects the unusual case where someone
   deliberately pinned an internal override.
7. Print a summary and the next-step hint:
   ```
   Linked 14 @galanov-and-co/* packages to ../gco-devkit
   Run `pnpm install` to materialize the symlinks.
   ```

`--dry-run` prints the planned diff without writing.

#### `dev unlink`

Operates strictly on `@galanov-and-co/*` keys in `pnpm.overrides` — does not touch any other override entries.

1. Read the consumer's root `package.json`.
2. For every key in `pnpm.overrides` whose name starts with `@galanov-and-co/`, remove it.
3. If `pnpm.overrides` is then empty, remove the whole `pnpm.overrides` block.
4. Print: `Unlinked N packages. Run `pnpm install` to restore registry resolution.`

`--dry-run` prints the planned diff without writing.

No sentinel file needed: the scope rule (`@galanov-and-co/*` only) is itself the discriminator. If a user wants to keep
a manually-set `@galanov-and-co/*` override across an unlink cycle, they can re-add it after — but in practice no such
use case exists.

#### Documentation

- Add a "Local development" section to `tools/create-gco-app/README.md` covering:
    - Recommended directory layout: `gco-devkit/` and your product repo as siblings.
    - The `dev link` / `dev unlink` flow.
    - When to use this vs. publishing a dev channel.
- Add a `docs/devkit/how-to/` doc if it doesn't already cover this workflow.

### Files touched

| File                                        | Change                                                                                                                                        |
|---------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------|
| `tools/create-gco-app/src/commands/dev.ts`  | New file: registers `dev link` and `dev unlink` subcommands                                                                                   |
| `tools/create-gco-app/src/dev/link.ts`      | New: link logic (resolve devkit, compute relative paths, write `@galanov-and-co/*` overrides; warn on pre-existing override unless `--force`) |
| `tools/create-gco-app/src/dev/unlink.ts`    | New: unlink logic (strip every `@galanov-and-co/*` key from `pnpm.overrides`; remove the block if empty)                                      |
| `tools/create-gco-app/src/dev/link.test.ts` | Unit tests on a fixture project (no network)                                                                                                  |
| `tools/create-gco-app/src/index.ts`         | Register `dev` command group                                                                                                                  |
| `tools/create-gco-app/README.md`            | Document the loop                                                                                                                             |
| `docs/devkit/how-to/local-dev-link.md`      | Optional: detailed how-to                                                                                                                     |

### Validation

- Clone gco-devkit and a test consumer side-by-side.
- `cd consumer && npx create-gco-app dev link` — verify `pnpm.overrides` written, sentinel created, summary printed.
- `pnpm install` in the consumer — verify each `@galanov-and-co/*` in `node_modules` symlinks into the devkit checkout.
- Edit a devkit package; re-run tests/lint/typecheck in the consumer — changes visible without reinstall.
- `npx create-gco-app dev unlink` — verify overrides removed, sentinel gone.
- `pnpm install` again — verify deps now resolve from registry (or fail in a useful way if the consumer doesn't have
  GitHub Packages auth, which is the existing baseline behavior).

### Risks & open questions

- **Token-less consumers.** A consumer that has never authenticated against GitHub Packages would have been broken on
  first install regardless of `dev link`. The link flow doesn't make that worse, but the unlink flow surfaces it: after
  unlink, the consumer needs registry auth to install. Not a regression — just clarify in docs.
- **Devkit auto-detect.** Falling back to `../gco-devkit` assumes a directory convention. If the user's checkout is
  named differently, they must pass `--devkit-path`. Document the convention; error message on validation failure should
  suggest `--devkit-path`.
- **Multiple consumers, one devkit.** Fully supported — each consumer has its own `pnpm.overrides`. No coordination
  needed.
- **Build state in the devkit.** If the consumer imports `@galanov-and-co/workers-logging` (which only exports `dist/`),
  the devkit's `dist/` must exist. Document a one-liner: `cd ../gco-devkit && pnpm -r --filter './packages/*' build`. Or
  recommend running it once on link; future work is to add a `--build` flag to `dev link` that does it for you.

---

## Phased implementation

Two scopes are independent; can be tackled in either order. Suggested sequence:

### Phase A — Scope 1 (inner loop)

1. Land workspace glob extension + post-process step + pre-build step.
2. Add `--published` flag.
3. Update README.
4. Validate end-to-end on a sample edit (e.g. add a console.log to `packages/workers-logging`; verify it shows up in
   scaffolded app's worker via `wrangler dev`).

### Phase B — Scope 2 (external loop)

5. Implement `dev link` + `dev unlink`.
6. Unit tests on a fixture.
7. Update README + add how-to.
8. Validate on a sample external consumer.

### Phase C — Polish (optional, follow-up)

9. Add `"source"` export condition to `packages/workers-logging` (eliminates the pre-build step).
10. Add `--build` flag to `dev link` (runs `pnpm -r --filter './packages/*' build` in the devkit before linking).
11. Consider whether `dev link` should detect drift (devkit moved, sentinel stale) and self-heal.

---

## Dependencies on other in-flight work

- **"Consolidate template dependency specs"** (separate task, prompt drafted): replaces `"latest"` with `npmVersion()` /
  `"catalog:"` refs in templates. This plan does not block on that; both can land independently. After both land, the
  post-process step in Scope 1 still works (it just rewrites whatever value the template emits, including catalog refs,
  to `workspace:*`).
- **Renovate carve-out for `@galanov-and-co/*`** (already landed): orthogonal. Does not affect this plan.

## Out of scope

- Dev channels (`1.0.x-dev.<n>` prereleases on every commit).
- yalc / verdaccio integration.
- Hot-reloading source changes without rebuild (would require `"source"` export across all packages + tooling that
  handles TS at consumption time).
- Multi-machine sharing of a linked devkit (e.g. via a network mount or shared package cache).
