# Fast Dev Iteration for `@galanov-and-co/*` Packages

**Created:** 2026-05-12
**Status:** Proposed
**Facets affected:** `tools/create-gco-app` (scaffold engine + CLI), devkit packages with build outputs

---

## Motivation

Today, when a developer changes a devkit package (e.g. `packages/openapi-toolkit`, `configs/typescript`), there is no
fast way to see the change take effect in a consumer:

- The in-repo `.dev-scaffold/dev-app` is generated from `pnpm scaffold:dev`, but every `@galanov-and-co/*` dep resolves
  through the generated app's `catalog:` entries to a **published version from GitHub Packages**, not to local devkit
  package directories such as `configs/typescript/` or `packages/workers-logging/`.
- Real external consumer projects (your product repos checked out as siblings to `gco-devkit`) have the same problem:
  they install from the registry, full stop.

The only way to test a devkit change today is to publish a new version and re-install it in the consumer. This is
unworkable for tight iteration.

## Goals

1. **Inner loop** — editing a devkit package and re-running type-check/tests in the in-repo scaffolded app should pick
   up the change with no publish step.
2. **External loop** — a developer working in a product repo next door to `gco-devkit` should be able to flip a switch,
   install once, and see local devkit edits without further intervention.
3. **Reversibility** — both loops must have a clean "off switch" that returns to published-version behavior, so the
   templates themselves remain pristine for end users.

## Non-goals

- Replacing the existing publish/release flow. Real releases still go through Release Please → GitHub Packages.
- Solving "fast publish" (dev channels, prereleases). Out of scope; covered separately.
- Replacing the generated project's catalog-based dependency model. End-user templates should continue to emit
  `catalog:` refs backed by real semver ranges in the generated `pnpm-workspace.yaml`.

## Approach

Two scoped changes:

- **Scope 1** — rename and flatten the dev-scaffold output directory from
  `tools/create-gco-app/.dev-scaffold/dev-app/` to `tools/create-gco-app/.scaffolded-dev-app/` (drops the unused
  multi-project nesting), keep it as its own generated pnpm workspace, and inject `pnpm.overrides` that point
  `@galanov-and-co/*` packages at local devkit package directories. Optional `--published` flag preserves today's
  behavior for parity testing.
- **Scope 2** — add `create-gco-app dev use-local-deps` / `use-published-deps` subcommands that inject and remove local
  dependency overrides in an external consumer's `package.json`, pointing each `@galanov-and-co/*` at the sibling devkit
  checkout.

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
  `@galanov-and-co/*` with `catalog:` refs. The generated `pnpm-workspace.yaml` catalog pins those internal devkit
  packages to published semver ranges such as `"^1.0.0"`.
- The root `gco-devkit` workspace globs (`configs/*`, `docs/gco`, `packages/*`, `tools/*`) do not reach into
  `.dev-scaffold/`.
- `.dev-scaffold/` is gitignored.

### Proposed changes

#### 1. Rename and flatten the dev-scaffold output directory

Today's path is `tools/create-gco-app/.dev-scaffold/dev-app/`. Move to a single fixed path
`tools/create-gco-app/.scaffolded-dev-app/` that directly holds the project files. Flattening removes the unused
multi-project nesting and makes link paths from the generated app to the devkit checkout simpler.

Concrete changes:

- Rename the parent directory: `.dev-scaffold/` → `.scaffolded-dev-app/`. Since it's gitignored and regenerated on
  demand, no content migration is needed; just delete the old directory and update references.
- Drop the project-name sub-directory: scaffold output is written directly into `.scaffolded-dev-app/`, not
  `.scaffolded-dev-app/<project-name>/`.
- In `scripts/dev-scaffold.ts`:
    - Remove the `--project-name` and `--out-dir` flags from `parseDevScaffoldArgs` and from help text. The output path
      is fixed.
    - Simplify `resolveDevOutDir` to return the fixed `SCAFFOLDED_DEV_APP` constant; keep an `isPathInside` check as
      defensive guard if any downstream code passes a relative path.
    - Rename internal constants (`DEV_SCAFFOLD_ROOT` → `SCAFFOLDED_DEV_APP`).
- Update `scripts/dev-scaffold.unit.test.ts`: remove tests for `--project-name` / `--out-dir`; add a test that confirms
  the fixed output path.
- Update `.gitignore`: replace the `.dev-scaffold` entry with `.scaffolded-dev-app`.
- Update `tools/create-gco-app/README.md`: any mention of `.dev-scaffold/dev-app/` becomes `.scaffolded-dev-app/`; drop
  the documented `--project-name` / `--out-dir` flags.
- Grep sweep: confirm no other code or docs reference `.dev-scaffold/dev-app/` (historical planning docs under
  `docs/gco/` may mention it but are immutable history — leave them).

#### 2. Keep the generated app as its own pnpm workspace

Do **not** add `.scaffolded-dev-app/**` to the root `gco-devkit` workspace. The generated app has its own
`pnpm-workspace.yaml` with the full scaffold dependency catalog; moving it into the outer workspace would make its
`catalog:` refs resolve against the devkit repo's smaller catalog instead.

Concrete behavior:

- Keep `.scaffolded-dev-app/pnpm-workspace.yaml` so generated component workspaces, `catalog:` refs, and internal generated
  package refs such as `@d1/main` keep the same shape as a real generated project.
- Keep `.scaffolded-dev-app/.npmrc` so `--published` parity and unlink/registry behavior remain identical to normal
  generated projects.
- Run `pnpm install` from inside `.scaffolded-dev-app/`, not from the devkit repo root.

#### 3. Post-process generated output in `scaffold:dev`

Add a final step to `tools/create-gco-app/scripts/dev-scaffold.ts`, after `createProject(...)` and before exit:

- **Write local devkit overrides** into `.scaffolded-dev-app/package.json`:
  ```jsonc
  {
    "pnpm": {
      "overrides": {
        "@galanov-and-co/workers-logging": "link:../../../packages/workers-logging",
        "@galanov-and-co/config-typescript": "link:../../../configs/typescript",
        // ... one per published devkit package
      }
    }
  }
  ```
- Preserve any existing non-`@galanov-and-co/*` overrides in the generated root `package.json`.
- Enumerate packages from the devkit checkout by walking `configs/*`, `docs/gco`, `packages/*`, and `tools/*`, reading
  `package.json`, and collecting names that start with `@galanov-and-co/`.
- Use `link:<relative-path-from-.scaffolded-dev-app-root>` values. From the flattened output directory, links to repo
  packages start with `../../../`.
- **Leave generated dependency specs untouched** — package templates still emit `catalog:` and the generated
  `pnpm-workspace.yaml` still owns published-version catalog ranges.
- **Internal generated refs** such as `@d1/main` stay in the generated workspace and continue to resolve normally.

#### 4. Pre-build devkit packages with build steps

Several linked devkit packages export `dist/` files or bins. For a linked consumer to import or execute them at
type-check/runtime, those outputs must exist.

Add a one-shot pre-build step to `scaffold:dev` before regeneration:

```ts
// Sketch — actual impl in scripts/dev-scaffold.ts
await execa('pnpm', [
    '-r',
    '--filter', './docs/gco',
    '--filter', './packages/*',
    '--filter', './configs/*',
    '--filter', './tools/*',
    'run', '--if-present', 'build',
]);
```

Only packages with a `build` script run. Config packages with no build are no-ops; `dist`-based packages such as
`@galanov-and-co/eslint-rules`, `@galanov-and-co/workers-logging`, `@galanov-and-co/gco-docs-check`, and CLI tools build
before the scaffolded app links to them.

This adds ~1–2s to `scaffold:dev` cold runs. For `--watch` mode, builds re-run when a package source changes —
acceptable for the workflow.

A follow-up (out of scope here) is to add `"source"` export conditions to dist-based packages so consumers that handle TS
natively can skip some builds.

#### 5. Optional `--published` flag for parity testing

When passed, skip step 3 (post-process) and step 4 (pre-build). The generated app then matches exactly what a real user
would get from `npx @galanov-and-co/create-gco-app create`. Useful before a release to validate the published artifact.

`--published` implies `pnpm install` happens against the registry — the script should print a hint reminding the
developer to `cd .scaffolded-dev-app && pnpm install` themselves (the script does not auto-install in either mode).

### Files touched

| File                                                     | Change                                                                                                                                                                                                                                                            |
|----------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `/.gitignore`                                            | Replace `.dev-scaffold` entry with `.scaffolded-dev-app`                                                                                                                                                                                                          |
| `tools/create-gco-app/scripts/dev-scaffold.ts`           | Drop `--project-name` / `--out-dir` flags; rename constants to `SCAFFOLDED_DEV_APP`; simplify `resolveDevOutDir`; add pre-build step; add `--published` flag; add post-process step that writes local `@galanov-and-co/*` `pnpm.overrides` links                  |
| `tools/create-gco-app/scripts/dev-scaffold.unit.test.ts` | Remove `--project-name` / `--out-dir` tests; add fixed-path test; add `--published` arg test; add post-process correctness test on a fixture                                                                                                                      |
| `tools/create-gco-app/README.md`                         | Replace `.dev-scaffold/dev-app/` paths with `.scaffolded-dev-app/`; remove `--project-name` / `--out-dir` documentation; document the loop: edit package → build devkit packages if needed → `pnpm install` in scaffolded app → checks see changes                |

### Validation

- `pnpm scaffold:dev` from `tools/create-gco-app/`.
- Output appears at `tools/create-gco-app/.scaffolded-dev-app/` (no nested `dev-app/` directory).
- `.scaffolded-dev-app/package.json` contains `pnpm.overrides` entries linking `@galanov-and-co/*` to local devkit paths.
- `cd .scaffolded-dev-app && pnpm install` — should symlink `@galanov-and-co/*` from generated app
  `node_modules/` trees to the devkit's actual package directories.
- Verify with `ls -la .scaffolded-dev-app/edge/workers/api/node_modules/@galanov-and-co/workers-logging` —
  should point at the devkit's `packages/workers-logging` (or the pnpm store equivalent).
- Edit a config file (e.g. add a rule to `configs/eslint/index.js`); re-run `eslint` from inside the scaffolded app →
  new rule applies without re-publishing.
- Edit `packages/workers-logging/src/index.ts`; re-run the package's `build`; re-run `tsc` inside the scaffolded app →
  changes visible.
- `pnpm scaffold:dev --published` regenerates a faithful published-style project; manual install against registry
  succeeds.

### Risks & open questions

- **Override collision.** The generated root already has non-devkit overrides. The post-process step must preserve them
  and only replace `@galanov-and-co/*` keys.
- **Build state in the devkit.** Linked packages with `dist/` exports or bins need fresh build output. The pre-build step
  handles the common path; docs should still note that source-only changes may require re-running a package build.
- **Published parity.** `--published` must skip overrides and pre-builds so the generated app remains a faithful
  registry-backed project.

---

## Scope 2 — External consumer repo (`dev use-local-deps` / `use-published-deps`)

### Current state

- `tools/create-gco-app/` ships a CLI with `create`, `add`, and `check` subcommands (see `src/commands/`).
- An external consumer project — generated by `npx @galanov-and-co/create-gco-app create …` and checked out as a sibling to
  `gco-devkit/` — installs `@galanov-and-co/*` from GitHub Packages.
- There's no supported way to point a consumer at a local devkit checkout.

### Proposed changes

Add two new CLI subcommands under a `dev` group:

```
create-gco-app dev use-local-deps     [--devkit-path <path>] [--dry-run] [--force]
create-gco-app dev use-published-deps [--dry-run]
```

#### `dev use-local-deps`

1. Resolve the consumer's root `package.json` — walk up from cwd until found, error if none.
2. Resolve the devkit path:
    - From `--devkit-path` if passed.
    - Else from `$GCO_DEVKIT_PATH` if set.
    - Else fail with a clear error that asks the user to pass `--devkit-path` or set `GCO_DEVKIT_PATH`.
    - Validate the path before writing anything. It must be a devkit root with `pnpm-workspace.yaml`,
      `tools/create-gco-app/`, and at least one package source directory from the expected published-package roots
      (`configs/*`, `docs/gco`, `packages/*`, `tools/*`). If the structure does not match, fail with a clear error.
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
   Linked 15 @galanov-and-co/* packages to ../gco-devkit
   Run `pnpm install` to materialize the symlinks.
   ```

`--dry-run` prints the planned diff without writing.

#### `dev use-published-deps`

Operates strictly on `@galanov-and-co/*` keys in `pnpm.overrides` — does not touch any other override entries.

1. Read the consumer's root `package.json`.
2. For every key in `pnpm.overrides` whose name starts with `@galanov-and-co/`, remove it.
3. If `pnpm.overrides` is then empty, remove the whole `pnpm.overrides` block.
4. Print: `Unlinked N packages. Run pnpm install to restore registry resolution.`

`--dry-run` prints the planned diff without writing.

No sentinel file needed: the scope rule (`@galanov-and-co/*` only) is itself the discriminator. If a user wants to keep
a manually-set `@galanov-and-co/*` override across an unlink cycle, they can re-add it after — but in practice no such
use case exists.

#### Documentation

- Add a "Local development" section to `tools/create-gco-app/README.md` covering:
    - Recommended directory layout: `gco-devkit/` and your product repo as siblings.
    - The `dev use-local-deps` / `dev use-published-deps` flow.
    - When to use this vs. publishing a dev channel.
- Add a `docs/gco/how-to/` doc if it doesn't already cover this workflow.

### Files touched

| File                                        | Change                                                                                                                                        |
|---------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------|
| `tools/create-gco-app/src/commands/dev.ts` | New file: registers `dev use-local-deps` and `dev use-published-deps` subcommands                                                                 |
| `tools/create-gco-app/src/dev/deps.ts`     | New: shared local/published dependency switching logic (resolve devkit, compute relative paths, write/remove `@galanov-and-co/*` overrides)        |
| `tools/create-gco-app/src/dev/deps.test.ts` | Unit tests for package discovery, fail-closed devkit validation, local override writing, and published dependency restore behavior                 |
| `tools/create-gco-app/src/index.ts`         | Register `dev` command group                                                                                                                  |
| `tools/create-gco-app/README.md`            | Document the loop                                                                                                                             |
| `docs/gco/how-to/local-dev-deps.md`         | Optional: detailed how-to                                                                                                                     |

### Validation

- Clone gco-devkit and a test consumer side-by-side.
- `cd consumer && npx @galanov-and-co/create-gco-app dev use-local-deps --devkit-path ../gco-devkit` — verify
  `pnpm.overrides` written and summary printed.
- `pnpm install` in the consumer — verify each `@galanov-and-co/*` in `node_modules` symlinks into the devkit checkout.
- Edit a devkit package; re-run tests/lint/typecheck in the consumer — changes visible without reinstall.
- `npx @galanov-and-co/create-gco-app dev use-published-deps` — verify `@galanov-and-co/*` overrides removed.
- `pnpm install` again — verify deps now resolve from registry (or fail in a useful way if the consumer doesn't have
  GitHub Packages auth, which is the existing baseline behavior).

### Risks & open questions

- **Token-less consumers.** A consumer that has never authenticated against GitHub Packages would have been broken on
  first install regardless of `use-local-deps`. The local-deps flow doesn't make that worse, but `use-published-deps`
  surfaces it: after restoring published dependencies, the consumer needs registry auth to install. Not a regression —
  just clarify in docs.
- **Devkit root required.** The command should not guess a checkout path. If neither `--devkit-path` nor
  `GCO_DEVKIT_PATH` is set, or if the resolved path does not have the expected devkit structure, fail before writing
  changes and tell the user how to provide a valid path.
- **Multiple consumers, one devkit.** Fully supported — each consumer has its own `pnpm.overrides`. No coordination
  needed.
- **Build state in the devkit.** If the consumer imports or executes a dist-based devkit package, the devkit's `dist/`
  output must exist. Document a one-liner:
  `cd ../gco-devkit && pnpm -r --filter './docs/gco' --filter './packages/*' --filter './configs/*' --filter './tools/*' run --if-present build`.
  Future work is to add a `--build` flag to `dev use-local-deps` that does it for you.

---

## Phased implementation

Two scopes are independent; can be tackled in either order. Suggested sequence:

### Phase A — Scope 1 (inner loop)

1. Land flattened output path + post-process override step + pre-build step.
2. Add `--published` flag.
3. Update README.
4. Validate end-to-end on a sample edit (e.g. add a console.log to `packages/workers-logging`; verify it shows up in
   scaffolded app's worker via `wrangler dev`).

### Phase B — Scope 2 (external loop)

5. Implement `dev use-local-deps` + `dev use-published-deps`.
6. Unit tests on a fixture.
7. Update README + add how-to.
8. Validate on a sample external consumer.

### Phase C — Polish (optional, follow-up)

9. Add `"source"` export conditions to dist-based packages where consumers can handle TypeScript directly.
10. Add `--build` flag to `dev use-local-deps` (runs the devkit package build sweep before linking).
11. Consider whether `dev use-local-deps` should detect drift when the linked devkit checkout moves and self-heal.

---

## Dependencies on other in-flight work

- **Template dependency catalog migration** (already landed): templates emit `catalog:` refs and generated
  `pnpm-workspace.yaml` pins `@galanov-and-co/*` to semver ranges. This plan preserves that model and layers local
  overrides on top only for dev iteration.
- **Renovate carve-out for `@galanov-and-co/*`** (already landed): orthogonal. Does not affect this plan.

## Out of scope

- Dev channels (`1.0.x-dev.<n>` prereleases on every commit).
- yalc / verdaccio integration.
- Hot-reloading source changes without rebuild (would require `"source"` export across all packages + tooling that
  handles TS at consumption time).
- Multi-machine sharing of a linked devkit (e.g. via a network mount or shared package cache).
