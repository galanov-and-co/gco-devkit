# GCO Wiki Hub Migration

**Created:** 2026-07-07
**Status:** Executed — all 7 phases implemented & reviewed; PRs open (gco-wiki #1 CI-green, gco-devkit #53). Pending:
merge, post-merge `npm deprecate` of gco-docs/gco-mcp, and plan/strategy relocation to `wiki/devkit/planning/`.
**Facets Affected:** docs corpus (`docs/gco`), gco-mcp, gco-doctor, create-gco-app templates, devkit CI/release config,
new `gco-wiki` repository

---

## Executive Summary

The adopted knowledge-base strategy
([20260707-knowledge-base-strategy/strategy.md](../20260707-knowledge-base-strategy/strategy.md)) centralizes all GCO
knowledge in a new `gco-wiki` repository under the `~/Code/gco/` workspace root: universal standards (`core/`), one section
per portfolio member (`devkit/`, `<project>/`…), the `gco-mcp` server, and the docs-structure validation — while
project repos keep code only. This plan executes that migration: create and populate the wiki, move and refactor
`gco-mcp` for the single-root model (republishing it as `gco-wiki-mcp`), relocate docs validation, rewrite drifted
docs, clean up the devkit, and update the scaffold templates. Six implementation phases plus a mandatory final review.

**Prerequisite:** the in-flight `feat/20260705-react-native-template` branch touches `docs/gco` and the scaffold
templates; it must merge to `main` before Phase 1 starts to avoid migrating stale content.

## Change Overview

- **New repo `gco-wiki`** (local path `~/Code/gco/gco-wiki`; GitHub `galanov-and-co/gco-wiki`, private): two top-level dirs separating knowledge from code —
  **`wiki/`** (the corpus: `wiki/core/{rules,how-to,overview}` + `wiki/<name>/{rules,how-to,overview,planning}`,
  plus `wiki/INDEX.md` portfolio map and `wiki/backlog.md`) and **`wiki-mcp/`** (MCP server code + docs validator).
  Repo root remains the `@galanov-and-co/gco-wiki-mcp` npm package bundling the corpus snapshot (planning dirs
  excluded from the tarball).
- **gco-mcp → gco-wiki-mcp** (renamed as part of the move): two-root (core npm package + `<cwd>/docs`) model replaced
  by a single **corpus root** (`<checkout>/wiki`, or `<pkg>/wiki` in snapshot mode) with resolution chain
  *workspace walk-up → `GCO_WIKI_PATH` env → bundled snapshot*; explicit corpus-relative paths
  (`core/rules/git.md`, `<name>/how-to/x.md`) with **no bare-path fallback**; path-based precedence (`<name>/x`
  overrides `core/x`); project identity from `.gco.spec.json` `name` (directory-name fallback); `state-reader` scans
  wiki `<name>/planning/`.
- **Docs validation**: gco-doctor's docs rules (and their tests) copied into `wiki-mcp/` (sharing the server's
  scanner), rewritten for the `wiki/<section>/<category>` layout, exposed as a `gco-wiki-mcp validate` subcommand,
  and gated by a `wiki/**`-scoped lefthook pre-commit plus CI backstop; devkit originals removed in Phase 6.
- **Content**: `documentation.md` and `local-dev-mcp.md` rewritten (fixes live drift — both describe the rejected
  legacy `docs/{core,product}/` layout); corpus-wide `docs([...])` re-pathing to `core/`-prefixed form; `workflow.md`,
  `plan.md`, `execute-plan.md`, `update-docs.md` path/precedence updates; `assistant-adapters.md` symlink fix.
- **Devkit**: `docs/gco` and `tools/gco-mcp` removed; `@galanov-and-co/gco-docs` **and `@galanov-and-co/gco-mcp`**
  packages retired (superseded by `@galanov-and-co/gco-wiki-mcp`); gco-doctor drops
  docs rules, enforces the `name` manifest field, and gains a project-profile rule; release config and README updated.
- **Scaffold templates**: no `docs/` skeleton; `name` field in `.gco.spec.json`; scaffold seeds the project's wiki
  section; MCP registration renamed to `gco-wiki-mcp` across all four assistant config surfaces;
  `additionalDirectories` / Codex sandbox root for `../gco-wiki`; session-start wiki-checkout check;
  `AGENTS.md` fallback rewritten; acceptance suite updated in lockstep.

## Phases

*Knowledge & Skills paths below reference the current (pre-migration) devkit corpus locations. From Phase 3 onward,
load the wiki copies instead (`core/`-prefixed, or the relevant section such as `devkit/how-to/...`).*

### Phase 1: Create gco-wiki and migrate content

**Scope:** Stand up the `gco-wiki` repository with the target taxonomy and migrate the corpus and devkit docs into it.
Devkit copies are left in place (frozen) until Phase 6.

**Knowledge & Skills:**

- `rules/documentation.md` — corpus conventions to preserve during migration (frontmatter, `_scope.md`, INDEX
  discipline)
- `rules/git.md` — repo setup and commit conventions
- `overview/local-dev-mcp.md` — current two-root model (context for what changes)

| Step | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Status  |
|------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------|
| 1.1  | The repo already exists at `~/Code/gco/gco-wiki` (private `galanov-and-co/gco-wiki`, cloned empty — no commits yet); **populate** it (no repo creation) with the two top-level dirs: `wiki/` (corpus) and `wiki-mcp/` (server code — populated in Phase 2); add `README.md`, `AGENTS.md` (+ `CLAUDE.md` symlink) describing wiki purpose and editing conventions, `.gitignore` covering `wiki/**/planning/*/execution-state.json` **and `.idea/`** (JetBrains project files already present in the checkout); make the initial commit                                                                                                                                                                                     | pending |
| 1.2  | Migrate `docs/gco/{rules,how-to,overview}` → `wiki/core/` (content dirs only; package scaffolding — `package.json`, `src/`, `dist/` — is retired, superseded by Phase 2 bundling)                                                                                                                                                                                                                                                                                                          | pending |
| 1.3  | Migrate `docs/devkit/` → `wiki/devkit/`: `overview/` and `planning/` as-is, `prompts/` folded into `wiki/devkit/how-to/`; copy from the working tree so untracked content (e.g. `planning/20260705-observability-strategy/`) is included; **exclude** this active plan directory and `planning/20260707-knowledge-base-strategy/` (both relocated post-completion — see Decisions); `docs/devkit/tmp/` is not migrated (historical scratch — deleted in Phase 6, preserved in git history) | pending |
| 1.4  | Seed `wiki/INDEX.md` (portfolio map: section per member — `core`, `devkit` — with description + repo URL) and `wiki/backlog.md` (absorbs `docs/devkit/planning/backlog.md`)                                                                                                                                                                                                                                                                                                                | pending |
| 1.5  | Scan migrated files for relative links that break at the new locations (e.g. devkit docs referencing `../../tools/...`, links into the folded `prompts/` dir) and fix them — including **bare (non-link) path strings** to the folded dir (e.g. `docs/devkit/prompts/update-acceptance-suite.md` in `planning/20260705-react-native-template/plan.md` → `devkit/how-to/...`)                                                                                                               | pending |
| 1.6  | Commit migration; record in devkit `README.md` that the corpus/devkit docs are frozen pending Phase 6 removal, with a pointer to the wiki                                                                                                                                                                                                                                                                                                                                                  | pending |

**Definition of Done:**

- [ ] `gco-wiki` repo exists at `~/Code/gco/gco-wiki` with `wiki/core/` and `wiki/devkit/` sections whose content matches
  the devkit working tree (verified by recursive diff, modulo intentional link fixes and the prompts→how-to fold)
- [ ] `wiki/INDEX.md` and `wiki/backlog.md` exist and are accurate
- [ ] `.gitignore` prevents committing `execution-state.json`
- [ ] This plan's directory and the strategy directory remain only in the devkit

**Quality Assurance:**

- [ ] `diff -r` between source and migrated trees shows only intended differences
- [ ] Manual link-check pass over migrated docs (formal validation lands in Phase 3)

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-08
  Re-approved after amendments (gco-wiki-mcp rename; wiki/ + wiki-mcp/ two-dir layout; validation gating via
  shared-scanner validator + lefthook/CI): all amendment-review findings fixed; CLEAN verdict.
- [x] Implemented
  `impl-agent` + orchestrator — 2026-07-08
  Wiki corpus migrated (`wiki/core` + `wiki/devkit`), INDEX/backlog seeded, README/AGENTS + CLAUDE symlink, links and
  folded-prompts bare-paths fixed, devkit README frozen. Recursive diffs clean; 18 `docs([...])` refs deferred to 3.6.
  Commit `7c4b6bd` (wiki).
- [x] Reviewed
  `review-agent` — 2026-07-08
  PASS — no Must/Should Fix. Carry-forward: **(3.6)** add frontmatter to `wiki/devkit/how-to/update-acceptance-suite.md`
  **and** `wiki/devkit/overview/repository-structure.md` (both lack it); **(4.7)** extend the stale-ref sweep to include
  `docs/gco` (historical bare strings in devkit planning artifacts).

### Phase 2: Move gco-mcp into the wiki and refactor to single-root model

**Scope:** Relocate the `gco-mcp` package into the wiki repo's `wiki-mcp/` directory — renaming it **`gco-wiki-mcp`**
— and replace the hardcoded two-source model with corpus-root resolution, explicit paths, path-based precedence, and
project-identity mapping.

**Knowledge & Skills:**

- `overview/local-dev-mcp.md` — current architecture being replaced
- `rules/code-style.md` — TypeScript conventions
- `how-to/releases.md` — release-please wiring for the wiki repo

| Step | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Status  |
|------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------|
| 2.1  | Copy `tools/gco-mcp` into the wiki repo under `wiki-mcp/` (clean copy, no git history): server code at `wiki-mcp/src/`, build output at `wiki-mcp/dist/`; `package.json` stays at the **repo root** as `@galanov-and-co/gco-wiki-mcp` (bin `gco-wiki-mcp` → `./wiki-mcp/dist/server.js`) so `files` can list both `wiki-mcp/dist` and per-section **category** dirs (`wiki/core/rules`, `wiki/core/how-to`, `wiki/core/overview`, `wiki/devkit/rules`, …) — npm's `files` allowlist cannot be pruned by `.npmignore`, so `planning/` (project state, not reference knowledge) is excluded by never being listed; the wiki validator checks `files` completeness when sections are added | pending |
| 2.2  | Implement corpus-root resolution chain in `docs-scanner`: walk up from `cwd` looking for a sibling/ancestor `gco-wiki` checkout (corpus root = `<checkout>/wiki`) → `GCO_WIKI_PATH` env override (points directly at the corpus root) → bundled snapshot (corpus root = `<package>/wiki`); remove `getCoreRoot`/`getProjectDocsRoot` and the `@galanov-and-co/gco-docs` dependency                                                                                                                                                                                                                                                                                                      | pending |
| 2.3  | Replace the `Source`/`Catalog` core+project pair with wiki sections: catalog groups = `core`, the current project's section, and remaining sections (full listing; relevance filtering deferred per strategy §5.1); rework both root-derivation sites in `project-guide.ts` — `buildProjectGuide()` and the `collectInlineFiles()` core-vs-project root ternary                                                                                                                                                                                                                                                                                                                         | pending |
| 2.4  | Switch `docs()`/`docsIndex()` to explicit corpus-relative paths (`core/rules/git.md`, `<name>/how-to/x.md`); **no bare-path fallback** — unprefixed category paths (`rules/...`) return a warning naming the expected `core/`-prefixed form; `planning/` valid only inside non-core sections; drop the dual-resolution "return both copies" behavior; precedence = `<name>/x` overrides `core/x` for `projectGuide()` inline rules                                                                                                                                                                                                                                                      | pending |
| 2.5  | Implement project-identity mapping: `name` from `<cwd>/.gco.spec.json`, falling back to the cwd directory name; used by `projectGuide()` and `state-reader`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | pending |
| 2.6  | Point `state-reader` at `<corpusRoot>/<name>/planning/*/execution-state.json` (corpus root = `<checkout>/wiki` — must not drop the `wiki/` segment)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | pending |
| 2.7  | Update `server.ts` identity and strings: the three tool descriptions, the MCP `serverInfo` `name: 'gco-mcp'` → `'gco-wiki-mcp'` (`server.ts:11`), and the stdio startup log line (`server.ts:79`); update the precedence sentence in `project-guide.ts`; delete dead `start.sh`; update package `README.md`                                                                                                                                                                                                                                                                                                                                                                             | pending |
| 2.8  | Adapt the vitest suite (fixtures + `VITEST_*` env overrides) to the single-root model, identity mapping, and new path scheme; add tests for each resolution-chain branch and the bare-path warning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | pending |
| 2.9  | Wire release-please + publish workflow in the wiki repo for `@galanov-and-co/gco-wiki-mcp`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | pending |

**Definition of Done:**

- [ ] Server launched from a sample project under `~/Code/gco/` resolves the wiki via walk-up; `GCO_WIKI_PATH` override and
  bundled-snapshot fallback (no checkout present) both work
- [ ] `projectGuide()`, `docsIndex()`, `docs()` serve the new path scheme; bare category paths warn with the corrected
  form; project-section rules override core in `projectGuide()`; `planning/` rejected under `core/`
- [ ] In-progress plan detection works against wiki `<name>/planning/`
- [ ] No dependency on `@galanov-and-co/gco-docs` remains; `start.sh` is gone
- [ ] Unit tests cover resolution chain, identity fallback, precedence, bare-path warning, and planning restrictions

**Quality Assurance:**

- [ ] Run the package quality gates (lint, typecheck, vitest) at the repo root
- [ ] Manual MCP smoke test: launch the server from a sample project directory (under `~/Code/gco/`) and exercise all
  three tools
- [ ] From a checkout **outside** the root (e.g. the devkit at `~/Code/gco-devkit` before it is relocated),
  `GCO_WIKI_PATH=~/Code/gco/gco-wiki/wiki` must make resolution succeed — walk-up alone cannot reach the nested wiki
- [ ] `npm pack` + install the tarball into a scratch project without a wiki checkout; confirm the bundled snapshot
  serves content and contains no `planning/` dirs

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-08
  Re-approved after amendments (gco-wiki-mcp rename; wiki/ + wiki-mcp/ two-dir layout; validation gating via
  shared-scanner validator + lefthook/CI): all amendment-review findings fixed; CLEAN verdict.
- [x] Implemented
  `impl-agent` + orchestrator — 2026-07-08
  gco-mcp → `wiki-mcp/src` as `@galanov-and-co/gco-wiki-mcp` (root package.json). Corpus-root resolution (walk-up →
  `GCO_WIKI_PATH` → snapshot), section-prefixed paths, no bare-path fallback (warns), `<name>`-over-core precedence,
  `.gco.spec.json` identity, state-reader over `<name>/planning`, `gco-docs` dep + `start.sh` removed, release-please
  wired. 60 vitest tests; `npm pack` clean (no `planning/`). Commit `677f43b` (wiki).
- [x] Reviewed
  `review-agent` — 2026-07-08
  PASS — no Must/Should Fix; independently re-ran tsc/build/60 tests/lint + real pack→extract→resolve (bundled-snapshot
  path math verified). Suggestions for end-of-run triage: (a) stderr-warn on a non-existent `GCO_WIKI_PATH`
  (`docs-scanner.ts`); (b) drop vestigial `eslint-plugin-import`; (c) INDEX/backlog absent from tarball (benign).

### Phase 3: Docs validation as wiki self-check

**Scope:** Copy gco-doctor's docs-structure validation into the wiki repo (under `wiki-mcp/`, validating the `wiki/`
corpus), rewrite it for the wiki taxonomy, and gate wiki commits (lefthook pre-commit) and CI on it. Devkit originals
stay frozen until Phase 6 (freeze-then-remove).

**Knowledge & Skills:**

- `rules/documentation.md` — the conventions the validator enforces
- `rules/devops/cicd.md` — CI workflow conventions

| Step | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Status  |
|------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------|
| 3.1  | **Copy** `tools/gco-doctor/src/rules/docs/` (schema, validate, walk logic) **and its test suite (`tools/gco-doctor/tests/docs.unit.test.ts`)** into the wiki repo under `wiki-mcp/` (e.g. `wiki-mcp/src/validator/`) as its validator, targeting the `wiki/` corpus — **sharing the server's docs-scanner internals** (frontmatter parsing, corpus walk) so server and validator cannot disagree on the corpus model; exposed as a `gco-wiki-mcp validate` subcommand via argv dispatch in the bin entry (`validate` → validator, no args → MCP server; runnable via `npx` on any box) and wired to `pnpm test` at the repo root. Unification note: the two scanners differ today (mcp: regex frontmatter, no schema; doctor: gray-matter + Zod + token budgets + kebab checks) — factor a common walk/parse layer and layer validation on top, ensuring it supports the validator's richer needs. Devkit originals are removed in Phase 6, not here | pending |
| 3.2  | Rewrite the structure profile for the `wiki/<section>/<category>` layout (validator rooted at `wiki/`): remove the `FORBIDDEN_WRAPPER_DIRS` root check (`core/` becomes a first-class section), rework the category walk (`walkCategories`/`walkCategoryDir`/`checkCategorySmoke`) to iterate sections first; categories `{rules,how-to,overview}` in every section plus `planning` in non-core sections; keep `_scope.md`, frontmatter schema, kebab-case, and one-scope-depth rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                | pending |
| 3.3  | Update cross-reference integrity for corpus-relative paths (`related:` frontmatter, relative links, `docs([...])` call references); raise unresolved `docs([...])` references from warn to **error**, and extend the check into fenced code blocks (with an explicit opt-out convention for illustrative placeholder paths)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | pending |
| 3.4  | Rewrite the copied test suite for the new model — it asserts the old one (forbidden `core/` wrapper at root, single-level categories, warn-level `docs([...])` refs, package-name `allowPlanning` sniff) and needs substantive rewriting (~355 lines), not re-homing: cover the two-level layout, `core/` as a first-class section, per-section planning rules, and error-level `docs([...])` refs incl. fenced blocks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | pending |
| 3.5  | Add validation triggers: wire lefthook into the wiki repo itself (devDep + `lefthook.yml` + install — the fresh repo has none) with a `wiki/**`-scoped pre-commit hook running the validator (enforcement travels with the repo — any session committing to the wiki checkout hits it), plus a wiki CI workflow on push/PR as backstop                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | pending |
| 3.6  | Fix all violations the validator surfaces on the migrated content — including the corpus-wide re-pathing of all `docs([...])` references (~18 sites; e.g. `how-to/ai/bootstrap-mvp.md`, `validate-ui.md`, `validate-animation.md`) to `core/`-prefixed form, forced by the error-level check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | pending |

**Definition of Done:**

- [ ] Validator passes on the full wiki corpus in CI
- [ ] `gco-wiki-mcp validate`, `pnpm test`, the lefthook hook, and CI all invoke the same validator entry point
- [ ] `planning/` under `core/` is a hard error; under member sections it validates
- [ ] Unresolved `docs([...])` references fail the check (error severity), including inside fenced code blocks
- [ ] Introducing a deliberate violation (bad frontmatter, broken link, top-level category dir) fails the check

**Quality Assurance:**

- [ ] Run the validator locally (clean pass) and with injected violations (fails)
- [ ] A commit introducing a violation under `wiki/` is rejected by the lefthook pre-commit hook
- [ ] Validator's own unit tests pass at the repo root
- [ ] Wiki CI run is green on the migration branch

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-08
  Re-approved after amendments (gco-wiki-mcp rename; wiki/ + wiki-mcp/ two-dir layout; validation gating via
  shared-scanner validator + lefthook/CI): all amendment-review findings fixed; CLEAN verdict.
- [x] Implemented
  `impl-agent` + orchestrator — 2026-07-08
  Validator brought into `wiki-mcp/src/validator` sharing the scanner (unified gray-matter parse; 60 server tests
  intact). Two-level structure profile (core first-class; planning-under-core = error); `docs([...])` → error in prose
  + fenced blocks with `<!-- docs-validate-ignore -->` opt-out; `gco-wiki-mcp validate` subcommand; `wiki/**` lefthook
  + CI. 3.6: 15 refs re-pathed, 3 opted out, frontmatter added to the two devkit docs. 99 tests. Commit `b2186d6`
  (wiki) — pre-commit validator ran live on this commit and passed.
- [x] Reviewed
  `review-agent` — 2026-07-08
  PASS — no Must/Should Fix; re-ran 99 tests + validate + injected-violation + lefthook + adversarial opt-out probe.
  Suggestions for triage: (a) `validate.ts` unresolved-ref hint says `core/core/...` for already-prefixed typo'd refs;
  (b) opt-out block-edge hardening; (c) add eslint/prettier to wiki CI; (d) exempt `## Table of Contents` from the
  rules-heading heuristic (the 6 advisory warns). 6 advisory warnings deferred to Phase 4.

### Phase 4: Content rewrites and drift fixes

**Scope:** Update the migrated `core/` docs that describe the knowledge system itself so they match the wiki model,
fixing the known drift, and verify no stale references are (re)introduced — the corpus-wide `docs([...])` re-pathing
itself happens in Phase 3 (step 3.6). Runs after Phase 2 so docs describe implemented behavior.

**Knowledge & Skills:**

- `rules/documentation.md` — authoring conventions (also itself a rewrite target)
- `how-to/ai/update-docs.md` — doc-update checklist and report format

| Step | Description                                                                                                                                                                                                                                              | Status  |
|------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------|
| 4.1  | Rewrite `core/rules/documentation.md`: wiki taxonomy and placement rules (knowledge vs state; link-don't-restate; which section owns a fact), replacing the legacy `docs/{core,product}` model; keep the lean-docs guard and type boundaries             | pending |
| 4.2  | Rewrite `core/overview/local-dev-mcp.md`: the `wiki/` + `wiki-mcp/` two-dir repo layout, corpus-root resolution chain, identity mapping, snapshot fallback, new path scheme — naming the server `gco-wiki-mcp` throughout (do not reintroduce `gco-mcp`) | pending |
| 4.3  | Update `core/rules/ai/workflow.md`: documentation-maintenance step points at the wiki write path; precedence wording (`<name>/` over `core/`)                                                                                                            | pending |
| 4.4  | Update `core/how-to/ai/plan.md`, `execute-plan.md`, `update-docs.md`: plan placement becomes wiki `<name>/planning/YYYYMMDD-plan-name/`; `docs()` path examples use corpus-relative paths; INDEX guidance points at the wiki `INDEX.md`                  | pending |
| 4.5  | Fix `core/overview/assistant-adapters.md`: symlink direction is `CLAUDE.md -> AGENTS.md` (currently stated backwards)                                                                                                                                    | pending |
| 4.6  | Verify and fix any `docs([...])` / cross-link residuals introduced by the 4.1-4.5 rewrites (the corpus-wide re-pathing itself was completed in step 3.6)                                                                                                 | pending |
| 4.7  | Grep sweep across the wiki for stale references: `docs/core`, `docs/product`, `docs/planning`, `gco-docs`, `<cwd>/docs`, and unprefixed `docs(["rules/`-style calls (`docs\(\["(rules\|how-to\|overview)/`)                                              | pending |

**Definition of Done:**

- [ ] No wiki doc references the legacy layout, the retired `gco-docs` package, or in-project `docs/` paths
- [ ] Every `docs([...])` reference in the corpus resolves under the Phase 3 validator (error severity, fenced blocks
  included)
- [ ] Rewritten docs accurately describe the Phase 2/3 implementation
- [ ] Validator still passes

**Quality Assurance:**

- [ ] Wiki validator run (clean)
- [ ] Grep sweep from step 4.7 returns no unintended hits
- [ ] Fresh-context read-through: docs describe the system without contradiction (per `update-docs.md` checklist)

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-07
  Approved in holistic plan review after 3 cycles: 2 Must Fix + 10 Should Fix fixed across cycles (accuracy verified
  against both repos' code); DoD/QA confirmed concrete and achievable.
- [x] Implemented
  `impl-agent` + orchestrator — 2026-07-08 (1 review-fix cycle)
  Rewrote the 7 knowledge-system docs to the implemented model (`gco-wiki-mcp` throughout; assistant-adapters symlink
  fixed to `CLAUDE.md -> AGENTS.md`). Review FAILed the first pass on DoD "no in-project docs/ paths"; fix cycle
  re-pathed 3 residual groups in non-target `core/` docs: frontend-aesthetics → `<name>/rules/`, MVP spec+plan →
  `<name>/planning/YYYYMMDD-mvp-<slug>/` (mvp-spec co-located; `planning/` is the only frontmatter-exempt category).
  Validator 0 errors; 4.7 sweep clean; 99 tests. Commit `3d00f1a` (wiki).
- [x] Reviewed
  `review-agent` — 2026-07-08
  Part A (7 rewrites) PASS on first review; Part B flagged 3 Must-Fix residual groups → fixed + orchestrator-verified
  (sweep clean, validator green, pre-commit hook re-validated on commit). `local-dev-deps.md:40` (`--filter
  ./docs/gco`) and `repository-structure.md` correctly deferred to Phase 6.

### Phase 5: Scaffold template updates

**Scope:** Update `create-gco-app` so freshly scaffolded projects are wiki-native: no local docs corpus, wiki wiring in
assistant configs, identity in the manifest, and a seeded wiki section. Includes gco-doctor's `name` enforcement,
which lands in the same phase as the scaffolder change that emits it. Devkit cleanup (removals + package deprecations)
then runs last, in Phase 6.

**Knowledge & Skills:**

- `how-to/scaffold.md` — scaffolder behavior and check mode
- `overview/assistant-adapters.md` — the four assistant config surfaces being edited
- `devkit/how-to/update-acceptance-suite.md` (wiki path after the Phase 1 prompts fold) — mandatory methodology for
  acceptance-suite changes

| Step | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Status  |
|------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------|
| 5.1  | Remove `templates/root/docs/` skeleton (INDEX.md + category dirs) from the template and generator wiring                                                                                                                                                                                                                                                                                                                                                                                            | pending |
| 5.2  | Add `name` to `.gco.spec.json` generation: `src/create.ts` (`writeRootManifest`), `src/manifest/read.ts`, and `src/manifest/write.ts` — note `writeManifest` re-emits a fixed shape and would silently strip `name` unless updated; scaffolded value defaults to the project directory name                                                                                                                                                                                                         | pending |
| 5.3  | gco-doctor: enforce the `name` field as a hard error in `src/manifest.ts` (currently silent-coercing), with unit tests — same phase as 5.2 so enforcement never precedes emission                                                                                                                                                                                                                                                                                                                   | pending |
| 5.4  | When a `gco-wiki` checkout is reachable at scaffold time (workspace walk-up), seed the project's wiki section with minimal **validator-passing** content (e.g. `wiki/<name>/overview/` with a stub doc carrying valid frontmatter — not bare `.gitkeep` dirs, which trip the empty-category warning) plus a `wiki/INDEX.md` entry; otherwise print setup instructions                                                                                                                               | pending |
| 5.5  | Template assistant configs: rename the MCP registration `gco-mcp` → `gco-wiki-mcp` (`npx -y @galanov-and-co/gco-wiki-mcp`) across all four surfaces — `.mcp.json`, `.ai/mcp/mcp.json`, `.claude/settings.json` (`enabledMcpjsonServers`), `.codex/config.toml` (`[mcp_servers.*]`); add `additionalDirectories: ["../gco-wiki"]` in `.claude/settings.json`; equivalent writable root in `.codex/config.toml`; session-start hooks warn (with clone instructions) when the wiki checkout is missing | pending |
| 5.6  | Rewrite `templates/root/AGENTS.md`: MCP-first guidance unchanged but server name references updated to `gco-wiki-mcp`; MCP-unavailable fallback now points at the on-disk paths `../gco-wiki/wiki/INDEX.md` and `../gco-wiki/wiki/core/rules/ai/workflow.md` (repo-relative — the corpus lives under the `wiki/` dir); remove references to project `docs/INDEX.md`                                                                                                                                 | pending |
| 5.7  | Sweep templates for `docs/` references (workflow templates incl. `gco-doctor.yml.eta`, lefthook config, READMEs) and update                                                                                                                                                                                                                                                                                                                                                                         | pending |
| 5.8  | Update unit/integration tests and the acceptance suite per `update-acceptance-suite.md` (generate → positive no-op proof → negative mutation)                                                                                                                                                                                                                                                                                                                                                       | pending |

**Definition of Done:**

- [ ] Freshly scaffolded project contains no `docs/` directory and has `name` in `.gco.spec.json` (surviving a
  `writeManifest` round-trip)
- [ ] gco-doctor hard-errors on a manifest missing `name` and passes against a freshly scaffolded project
- [ ] Scaffolding under a workspace with a wiki checkout seeds a validator-passing wiki section; without one,
  instructions are printed
- [ ] Wiki wiring present and consistent across all four assistant config surfaces, including the renamed
  `gco-wiki-mcp` registration (no `gco-mcp` references remain in templates)
- [ ] Scaffolded project's `AGENTS.md` fallback path resolves in a `~/Code/gco/` workspace
- [ ] Acceptance suite updated and green

**Quality Assurance:**

- [ ] Run create-gco-app quality gates (lint, typecheck, unit + integration tests)
- [ ] Run the acceptance suite
- [ ] Manual smoke: scaffold into a temp dir under a fake `gco/` root with a wiki checkout; verify the wiki section is
  seeded, the session-start hook passes, `gco-wiki-mcp` resolves the wiki from the scaffolded project, and
  `gco-doctor` passes against it

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-08
  Re-approved after amendments (gco-wiki-mcp rename; wiki/ + wiki-mcp/ two-dir layout; validation gating via
  shared-scanner validator + lefthook/CI): all amendment-review findings fixed; CLEAN verdict.
- [x] Implemented
  `impl-agent` + orchestrator — 2026-07-09 (1 review-fix cycle)
  Wiki-native scaffolder: `docs/` skeleton removed, `name` in `.gco.spec.json` (round-trip safe), wiki-section seeding
  on walk-up, all four assistant configs on `gco-wiki-mcp` + `../gco-wiki` roots (codex `workspace-write`), warn-not-fail
  session hooks, gco-doctor `name` hard-error from spec. Phase-ordering risk was a non-issue (docs rule already returns
  `[]` when `docs/` absent — verified). Fix cycle: GCO_WIKI_PATH test isolation (real-corpus pollution eliminated,
  verified clean), seed write-failure downgraded to warning, frontend-template `docs/` sweep completed, seeder
  precedence aligned to server, codex `sandbox_mode`. Commit `3b3eecb`.
- [x] Reviewed
  `review-agent` — 2026-07-09
  PASS. **Part B acceptance methodology confirmed compliant** (structural facts → T1; gco-doctor negative is the
  documented unit-test exemption). 3 Should-Fix batched + fixed. Gates green: create-gco-app lint/tsc + 282 tests
  (1 pre-existing mobile Expo-pin fail, outside diff), gco-doctor 37 tests. Acceptance suite's 6 frontend format/VRT
  failures independently confirmed pre-existing/environment (diff touches zero frontend files). Carry-forward to Phase
  6: `scripts/dev-scaffold.ts` can seed `dev-app` into the corpus under `GCO_WIKI_PATH` — fold a no-seed guard into the
  6.6 dev-scaffold edit.

### Phase 6: Devkit cleanup

**Scope:** Remove migrated assets from the devkit and repoint everything that referenced them. Runs last — executed
immediately once the migrated system (through Phase 5) is confirmed working, per the resolved deprecation-timing question.

**Knowledge & Skills:**

- `how-to/releases.md` — release-please manifest/config editing
- `rules/git.md` — conventional commits for removals

| Step | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Status  |
|------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------|
| 6.1  | Remove `docs/gco/`, `tools/gco-mcp/`, and the migrated `docs/devkit/` content — everything except the retained `planning/20260707-gco-wiki-migration/` and `planning/20260707-knowledge-base-strategy/` dirs (relocated post-completion), and including the unmigrated `docs/devkit/tmp/` scratch; drop the explicit `docs/gco` entry from `pnpm-workspace.yaml` (`tools/gco-mcp` is covered by the `tools/*` glob)                                                                                                                                                           | pending |
| 6.2  | gco-doctor: remove the docs rule and **all** its wiring — `src/rules/docs.ts`, `src/rules/docs/`, the `docsRule` import + rules-array entry in `src/runner.ts`, the `--docs-path` parsing / `ruleName === 'docs'` synthetic-manifest fallback / usage text in `src/cli.ts`, the dead `docsPath` field in `src/types.ts`, and `tests/docs.unit.test.ts` (already copied to the wiki in 3.1)                                                                                                                                                                                    | pending |
| 6.3  | gco-doctor: add a project-profile rule with **all checks at warn severity** (advisory by design — existing pre-wiki projects and the devkit itself still have `docs/` and no wiki wiring and must not hard-fail): no `docs/` directory expected; `gco-wiki` checkout and project wiki section present; `additionalDirectories` wiring present — **with unit tests**, so the package retains a test suite after 6.2. (`name` enforcement landed earlier — Phase 5 step 5.3 — alongside the scaffolder that emits it, so enforcement never precedes emission)            | pending |
| 6.4  | Update `.release-please-manifest.json` and `.github/release-please-config.json` to drop `gco-mcp` and `gco-docs`; update the root `README.md` package table (both rows)                                                                                                                                                                                                                                                                                                                                                                                                       | pending |
| 6.5  | Deprecate `@galanov-and-co/gco-docs` **and `@galanov-and-co/gco-mcp`** on the registry with pointers to `@galanov-and-co/gco-wiki-mcp` (manual `npm deprecate`) — immediately once the migration is confirmed working (see Open Questions)                                                                                                                                                                                                                                                                                                                                                                                                               | pending |
| 6.6  | Repo-wide sweep for references to `docs/gco`, `gco-mcp`, `gco-docs`, **and `docs/devkit` paths** — including functional couplings, not just strings: `tools/create-gco-app/src/dev/deps.ts` (`DEVKIT_SINGLE_PACKAGE_PATHS`, error message) and `src/dev/deps.test.ts` assertions, `tools/create-gco-app/scripts/dev-scaffold.ts` (`--filter ./docs/gco`), the devkit `README.md:8` link to `docs/devkit/overview/repository-structure.md` (reword to name the wiki — a relative link can't reach it), plus the migrated `devkit/overview/repository-structure.md` in the wiki | pending |

**Definition of Done:**

- [ ] Devkit installs, builds, lints, and tests green without the removed packages
- [ ] gco-doctor no longer advertises a docs rule; project-profile rule active; the package retains a passing test
  suite
- [ ] No dangling references remain (verified by sweep, including the named functional couplings)

**Quality Assurance:**

- [ ] `pnpm install` from clean state; run lint + tests across the workspace
- [ ] Run `gco-doctor` against a scaffolded fixture project (existing tests/fixtures) — passes without docs rule

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-08
  Re-approved after amendments (gco-wiki-mcp rename; wiki/ + wiki-mcp/ two-dir layout; validation gating via
  shared-scanner validator + lefthook/CI): all amendment-review findings fixed; CLEAN verdict.
- [x] Implemented
  `impl-agent` + orchestrator — 2026-07-09
  Removed `docs/gco`, `tools/gco-mcp`, migrated `docs/devkit` (kept only the 2 active planning dirs); dropped `docs/gco`
  from `pnpm-workspace.yaml`. gco-doctor: docs rule + all wiring + unused `gray-matter`/`zod` removed; warn-only
  `project-profile` rule added (8 tests). release-please + README drop `gco-mcp`/`gco-docs`. Swept couplings (dev deps,
  dev-scaffold `--filter`, README link) + `seedWiki:false` guard (Phase-5 carry-forward). Commit `0826ec9`. **6.5
  (`npm deprecate`) DEFERRED** to post-merge (needs npm auth + gco-wiki-mcp publish); exact commands captured.
- [x] Reviewed
  `review-agent` — 2026-07-09
  PASS — no Must/Should Fix. Verified: no dead code after docs-rule + dep removal (`tsc` clean), project-profile
  all-warn by construction, `seedWiki` guard prevents corpus pollution, release config valid, no functional dangling
  refs (only a benign README historical note), both retained planning dirs intact. Build green across 16 packages;
  gco-doctor 19 tests, `--list` shows `project-profile` not `docs`. Only red: pre-existing mobile Expo-pin
  (`57.0.2`-vs-`57.0.1`) — reconcile in Phase 7 Boy-Scout triage so the devkit PR CI is green.

### Phase 7: Final Review

**Scope:** Comprehensive review of all changes across Phases 1-6, spanning both repositories. Review-only — plan/
strategy relocation happens post-completion (see Decisions).

| Step | Description                                                                                                                                                                                                                | Status  |
|------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------|
| 7.1  | Review all changes across phases 1-6 in both repos (diff against pre-plan state)                                                                                                                                           | pending |
| 7.2  | End-to-end walkthrough: scaffold a project under `~/Code/gco/`, start a session, verify `projectGuide()`/`docs()`/`docsIndex()` serve wiki content, create a plan in the wiki `<name>/planning/`, confirm in-progress detection | pending |

**Definition of Done:**

- [ ] All quality gates pass in both repos (devkit workspace; wiki validator + mcp tests)
- [ ] End-to-end walkthrough succeeds
- [ ] No Must Fix or Should Fix items remain
- [ ] Out-of-scope improvements documented as Suggestions

**Quality Assurance:**

- [ ] Devkit: workspace-wide lint + tests; acceptance suite
- [ ] Wiki: validator + mcp vitest suite + `npm pack` fallback check
- [ ] Cross-phase consistency check (docs describe implemented behavior; template wiring matches mcp resolution)

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-07
  Approved in holistic plan review after 3 cycles: 2 Must Fix + 10 Should Fix fixed across cycles (accuracy verified
  against both repos' code); DoD/QA confirmed concrete and achievable.
- [x] Implemented
  orchestrator + `final-review-agent` — 2026-07-09
  Comprehensive cross-repo review + live E2E walkthrough (scaffold → `gco-wiki-mcp` serves projectGuide/docs/docsIndex
  with the seeded section → in-progress plan detection → validate 0/0 → gco-doctor exit 0, no docs rule). Boy-Scout
  triage landed (mobile Expo fix → devkit CI green; wiki GCO_WIKI_PATH warn, ref-hint, ToC heuristic → validate 0/0;
  wiki CI lint step). Two final-review Should-Fix (stale `docs/gco` in `local-dev-deps.md` + `repository-structure.md`)
  fixed in wiki `e108f3a`.
- [x] Reviewed
  `final-review-agent` + orchestrator — 2026-07-09
  PASS — no Must Fix; live E2E all 5 steps pass. **Wiki PR #1 CI green** after a min-release-age lockfile fix (regenerate
  under pnpm 11 + mirror the org `.npmrc`; commit `bccd5b6`). **Devkit PR #53 CI red on PRE-EXISTING/environmental
  failures only** — `main` fails the identical create-gco-app e2e/integration tests (`go mod tidy` Go-toolchain + a 401
  fetching private `@galanov-and-co` packages with no CI registry auth); the migration introduced no CI regression (my
  branch: 4 fails/280 pass vs main's 5/265 — the mobile Expo fix removed one). Residual: 6.5 `npm deprecate` deferred to
  post-merge (npm auth + gco-wiki-mcp publish); plan/strategy relocation is the post-completion step.

## Decisions

*Architectural decisions for the target design live in
[20260707-knowledge-base-strategy/strategy.md](../20260707-knowledge-base-strategy/strategy.md). Below are
plan-execution decisions only.*

### Repo layout: `wiki/` corpus + `wiki-mcp/` server, package.json at repo root

**Context:** Knowledge and code share one repo. Docs must stay browsable without code noise, and the published
package must bundle the corpus snapshot.

**Options Considered:**

| Option                                                 | Pros                                                                                                                                       | Cons                                                                                                  |
|--------------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------|
| Flat root (corpus sections + `src/` interleaved)       | Shortest paths                                                                                                                             | Knowledge and code mix at top level; corpus dirs sit beside tooling files                             |
| `wiki/` + `wiki-mcp/`, package.json inside `wiki-mcp/` | Conventional package layout                                                                                                                | npm `files` cannot reach `../wiki` — forces a prepack corpus copy (two corpus locations at pack time) |
| `wiki/` + `wiki-mcp/`, package.json at **repo root**   | Clean separation AND direct bundling — `files` lists `wiki-mcp/dist` + `wiki/<section>/<category>` dirs; zero copy steps; one release line | Unconventional (repo = single package); `files` needs updating as sections are added                  |

**Decision:** `wiki/` + `wiki-mcp/` with package.json at the repo root. All resolution uses the **corpus root**
(`<checkout>/wiki`, or `<pkg>/wiki` in snapshot mode); `docs()` paths remain corpus-relative (`core/rules/git.md`).
`files` lists per-section **category** dirs — npm's `files` allowlist cannot be pruned by `.npmignore`, so
`planning/` (project state, not reference knowledge) is excluded by never being listed. Adding a section costs a few
`files` lines, which the wiki validator checks for completeness; Phase 2's `npm pack` QA is the backstop.

### Workspace root `~/Code/gco/` and portfolio relocation

**Context:** The wiki is cloned at `~/Code/gco/gco-wiki`, under a new `~/Code/gco/` root. The existing portfolio repos
(`gco-devkit`, `gco-iam`, `gco-infra`, `gco-platform`) currently sit one level up at `~/Code/`. Walk-up resolution
(Phase 2) and the scaffold's relative wiring (`../gco-wiki`, steps 5.5/5.6) both assume a project is a **sibling of
`gco-wiki` under the root**.

**Decision:** `~/Code/gco/` is the workspace root; wiki-native projects live under it beside `gco-wiki`. Portfolio
repos relocate under the root as a follow-up — **wiki first** (it is already there); the others move later, outside this
plan's scope. No resolution-logic change is needed: the nested location is intentional and consistent with the relative
wiring. Until a given checkout is relocated — including the devkit itself, from which the tools are developed/tested
during Phases 2-6 — `GCO_WIKI_PATH=~/Code/gco/gco-wiki/wiki` bridges the walk-up gap for the local dev loop.

### Rename the server package to `gco-wiki-mcp`

**Context:** The package published from the wiki repo is no longer just the MCP server — it *is* the wiki (server +
bundled corpus), and its behavior changes incompatibly (single-root paths, no bare-path fallback).

**Options Considered:**

| Option                                   | Pros                                                                                                                                         | Cons                                                                                                               |
|------------------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------------------------------|
| Keep `@galanov-and-co/gco-mcp`           | No template re-registration; existing projects pick up the new major transparently                                                           | Name misrepresents scope; incompatible in-place republish muddies the cutover; old and new behavior share one name |
| Rename to `@galanov-and-co/gco-wiki-mcp` | Name matches what the package is; clean cutover — old package deprecated alongside `gco-docs`; no ambiguity about which model a project runs | Templates must re-register the server (all four config surfaces); one more deprecation                             |

**Decision:** Rename. A clean break with an explicit deprecation beats an in-place mutation under an increasingly
wrong name (matches the no-backward-compat preference). Template re-registration lands in step 5.5; deprecations in
step 6.5.

### Validation gating: pre-commit hook first, CI as backstop

**Context:** In the direct-edit model, agents commit straight to the wiki (often to main); validation that only runs
in CI reports violations after they've landed and the session has moved on.

**Decision:** The validator is built into `wiki-mcp` sharing the server's scanner (server and validator agree on the
corpus model by construction; `npx`-runnable on any box) and gated primarily by a `wiki/**`-scoped lefthook
pre-commit in the wiki repo — hooks travel with the repo, so the gate fires regardless of which session or machine
makes the commit. CI on push/PR is the backstop for hook bypasses; `pnpm test` is the dev loop. All triggers invoke
the same entry point.

### Freeze-then-remove transition window

**Context:** Corpus, gco-mcp, and the docs validator exist in the devkit until cleanup; two copies during Phases 1-5.

**Options Considered:**

| Option                                       | Pros                                         | Cons                                                                                                                                                      |
|----------------------------------------------|----------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------|
| Delete from devkit as each phase migrates it | No dual copies                               | Devkit CI/tooling breaks until all downstream phases land (e.g. removing the validator in Phase 3 breaks `docs/gco`'s test script and gco-doctor's suite) |
| Freeze in Phase 1, remove in Phase 6         | Devkit stays green throughout; clean cutover | Short window where stale edits to devkit copies are possible                                                                                              |

**Decision:** Freeze-then-remove. The wiki is authoritative from the end of Phase 1; devkit copies are frozen
(README note) and deleted in Phase 6. All migration steps **copy** (never move) — removals happen only in Phase 6.

### No bare-path fallback in docs()

**Context:** Pre-migration paths are category-relative (`rules/git.md`); post-migration they are corpus-relative
(`core/rules/git.md`). A silent bare→`core/` fallback would mask stale references.

**Decision:** Clean break: bare paths return a warning naming the expected prefixed form. Stale references surface
loudly (and the Phase 3 validator makes unresolved `docs([...])` references an error), instead of resolving by luck.

### Clean copy without git history

**Context:** `docs/gco` and `tools/gco-mcp` move to a new repo.

**Decision:** Plain copy; history stays in the devkit. `git filter-repo` grafting rejected — no consumer of the
history exists, and the no-backward-compat preference favors the simple cut.

### Active plan and strategy docs stay in the devkit until completion

**Context:** Phase 1 migrates `docs/devkit/planning/`, which contains this plan and the strategy doc it links
(Executive Summary, Decisions, References). Moving the plan mid-execution breaks execution resumption (the
orchestrator re-reads plan.md by path); moving only the strategy would dangle this plan's links.

**Decision:** Exclude both directories from Phase 1. Relocate them to wiki `devkit/planning/` as a **post-completion
follow-up** after the plan status is set to Completed — outside Phase 7, which is review-only per the plan spec.

## Open Questions

_Both former open questions are resolved:_

- **Wiki repo (was: org/repo name + visibility):** `galanov-and-co/gco-wiki`, **private**, already created and cloned
  empty at `~/Code/gco/gco-wiki` (no commits yet). Phase 1 populates the existing checkout — it does not create the repo.
- **Deprecation timing:** deprecate `@galanov-and-co/gco-docs` and `@galanov-and-co/gco-mcp` on the registry
  **immediately once the migration is confirmed working** (within the cleanup phase) — not deferred until the first
  `gco-wiki-mcp` release proves out.

## References

- [Knowledge Base Strategy](../20260707-knowledge-base-strategy/strategy.md) — adopted target design and rationale
- `how-to/ai/plan.md` — this plan's format specification
- `overview/local-dev-mcp.md` — current MCP architecture (pre-migration)
- `docs/devkit/prompts/update-acceptance-suite.md` — acceptance-suite methodology for Phase 5 (becomes
  `devkit/how-to/update-acceptance-suite.md` in the wiki after Phase 1)
- Repository Structure (`devkit/overview/repository-structure.md` in the `gco-wiki` repo) — devkit layout slimmed in Phase 6
