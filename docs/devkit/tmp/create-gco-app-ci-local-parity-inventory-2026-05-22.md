# Scaffolded App — CI ↔ Local Check Parity: Inventory & Plan

**Date:** 2026-05-22 · **Scope:** every check/validation a `create-gco-app`-scaffolded
project runs, its CI ↔ local parity status, and the agreed remediation plan.

**Method:** static read of `tools/create-gco-app/templates/**` cross-referenced with the
reusable workflows in `gco-devkit/.github/workflows/common/**` (scaffolded workflows are
thin callers; the real `run:` steps live there).

**Status:** decisions in §C are **locked**; implementation **not started**. The inventory
in §B reflects current scaffolder state; rows carrying a decision are tagged `→ D#`.

---

## A. Governing rule

> **Every check must be automatically invoked in at least one place — CI *or* a git hook.**
> CI-only is acceptable where it makes sense (e.g. checks that need a deployed app).
> A check that runs *nowhere* automatically (manual-only) is a defect.

- `quality:local` is **intentionally a curated fast subset**, not a full CI mirror —
  absence of a check from it is **not** a gap.
- Parity = the *same check command* is invoked consistently wherever it runs (ideally a
  single script as the source of truth, called by both CI and local).

---

## B. Check inventory

| Status | Meaning |
|---|---|
| `CONSISTENT` | Same script/target runs in CI and is available locally; auto-invoked somewhere. |
| `CI-ONLY (intrinsic)` | Genuinely cannot run locally — needs a deployed/public app. |
| `BROKEN` | Check is wired but non-functional — confirmed defect. |
| `GAP` | Violates §A (runs nowhere automatically) or has no local path; carries a `→ D#`. |
| `N/A` | Deploy/release/automation — not a verification check. |

### 1. Project-level (root) aggregates

| Check | Local | CI | Status |
|---|---|---|---|
| `quality:local` | `pnpm quality:local` (recursive) | — | Intentional subset — see §A |
| `compliance:licenses` | `pnpm compliance:licenses` (recursive) | per-component jobs | `CONSISTENT` |
| `format:check` / `format:write` | recursive | per-component | `CONSISTENT` |
| `lint:all` | recursive | per-component lint jobs | `CONSISTENT` |
| `openapi:codegen:check` | root script (worker/go only) | `openapi/ci.yml` manifest-gate | `CONSISTENT` |
| `quality:<go>` | `pnpm quality:<name>` → `make quality` | `go/ci.yml` | `CONSISTENT` |
| `deps:overrides:check` | `pnpm deps:overrides:check` | `check-overrides.yml` | `CONSISTENT` |

### 2. Git-hook enforcement (lefthook)

pre-commit (per frontend): `format`, `lint-code`, `lint-css`, `lint-tsc`, `lint-astro`,
`test-unit`. pre-commit (per worker): `format`, `lint-code`, `lint-tsc`, `test-unit`.
pre-commit (project-wide): `openapi-codegen-check`. pre-push: `gco-doctor`,
`<fe>-performance-budgets`. commit-msg: `commitlint`. **No Go hook today → D8.**

### 3. Frontend component

| Check | Local | CI | Status |
|---|---|---|---|
| `build` (`astro build`) | `pnpm build`; pre-push hook | `build_frontend` job | `CONSISTENT` |
| `format:check` | script · `quality:local` | yes | `CONSISTENT` |
| `lint:css` / `lint:code` / `lint:tsc` / `lint:astro` | script · `lint:all` · `quality:local` · pre-commit hook | yes | `CONSISTENT` |
| `lint:react` | script | yes | **REMOVE → D2** (redundant with `lint:code`) |
| `test:unit` | script · `quality:local` · pre-commit hook | yes | `CONSISTENT` |
| `test:integration` | script · `quality:local` | yes | `CONSISTENT` |
| `compliance:licenses` | script (root recursive) | yes | `CONSISTENT` |
| `performance:build:budgets` | script · `quality:local` · pre-push hook | yes | `CONSISTENT` |
| `performance:lighthouse` | script (manual) | yes | `CONSISTENT` |
| `a11y` | script (manual) | yes | `CONSISTENT` |
| `vrt:check` | script (manual) | yes | `CONSISTENT` — env parity `→ D3` |
| `seo:check` | script (manual) | yes | `CONSISTENT` |
| `performance:psi` | script exists | `psi.yml` | `CI-ONLY (intrinsic)` — PSI needs a public URL |

### 4. Worker component

| Check | Local | CI | Status |
|---|---|---|---|
| `build` (`wrangler --dry-run`) | `pnpm build` | yes | `CONSISTENT` |
| `format:check` / `lint:code` / `lint:tsc` | script · `quality:local` · pre-commit hook | yes | `CONSISTENT` |
| `openapi:codegen:check` | script · `quality:local` · project-wide hook | yes | `CONSISTENT` |
| `test:unit` / `test:integration` | script · `quality:local` (`test-unit` also hooked) | yes | `CONSISTENT` |
| `bundle-size:check` | script · `quality:local` | yes | `CONSISTENT` |
| `compliance:licenses` | script · `quality:local` | yes | `CONSISTENT` |

### 5. Go component

| Check | Local | CI | Status |
|---|---|---|---|
| `make quality` = `fmt-check` + `lint` + `openapi-codegen-check` + `test-cover` + `build` | `make quality` / `pnpm quality:<name>` | `go/ci.yml` | `CONSISTENT` — no git hook `→ D8` |

### 6. D1 database

| Check | Local | CI | Status |
|---|---|---|---|
| `build` (`tsc` — compiles Drizzle schema → `dist/`, the artifact workers import) | `pnpm build` | none | `GAP → D9` |
| `db:check` (`d1-migrate check` → `drizzle-kit check` — migration-folder integrity, offline) | `pnpm db:check` | none | `GAP → D9` |

### 7. Postgres database

No build/lint/test/verification check defined — only `db:migrate:*` / `db:status` /
`db:new` (migration ops). Nothing to compare.

### 8. E2E

| Check | Local | CI | Status |
|---|---|---|---|
| `test:e2e` (Playwright, full stack) | `pnpm -F e2e test:e2e` (needs stack) | `e2e/ci.yml` | `CONSISTENT` |
| `format:check` / `lint:code` / `lint:tsc` | `quality:local` (e2e) | none | `GAP → D6` |

### 9. Cross-component / shared

| Check | Local | CI | Status |
|---|---|---|---|
| `gco-doctor` | pre-push hook · `pnpm exec gco-doctor` | `gco-doctor.yml` | `CONSISTENT` — pin `→ D10` |
| `openapi:codegen:check` (all consumers) | root script | `openapi/ci.yml` | `CONSISTENT` |
| `openapi-manifest-check` (service ↔ `config.yaml` coverage) | none | `openapi/ci.yml` | `GAP → D4` |
| openapi `format:check` + `build:check` (in `packages/openapi`) | none | `openapi/ci.yml` quality job | `BROKEN → D4` — `packages/openapi` has no `package.json` |
| `semgrep` (SAST) | none | `semgrep.yml` | `GAP → D5` |
| `osv-scan` (dependency CVEs) | none | `osv-scan.yml` | `GAP → D5` · config `→ D11` |

### 10. Automation & deploy (not verification checks)

`N/A`: `renovate.yml`, `cleanup-storage.yml`, `check-overrides.yml` (PR automation),
`generate-vrt-baselines.yml`, `release.yml` + `release/*`, `frontend/deploy-*`,
`go/deploy.yml`, `worker/deploy.yml`.

---

## C. Decisions & implementation plan

All locked. Implementation not yet started.

| ID | Decision | Why | Where |
|---|---|---|---|
| **D1** | Adopt the §A governing rule. `quality:local` stays an intentional fast subset. | Parity ≠ "everything in one local command"; parity = each check auto-invoked + same command everywhere. | doc / convention |
| **D2** | **Remove `lint:react`** — script + its CI step. | `lint:code` (`eslint .`) already applies the React/`jsx-a11y`/`react-hooks` rule block to every `.jsx/.tsx` via flat-config `files` globs; `lint:react` is a strict subset. | `templates/components/frontend/package.json.eta`; `common/frontend/ci.yml` (drop `lint:react` step) |
| **D3** | **Containerize VRT.** Run `vrt:check` + `vrt:update` inside a version-pinned `mcr.microsoft.com/playwright:vX.Y` image, locally and in CI → one `-linux` baseline set, identical rendering. Set `updateSnapshots: 'none'` so a missing baseline hard-fails; `vrt:update` keeps `--update-snapshots` as the only writer. | macOS vs Linux render differently; baselines aren't portable. Strict missing-baseline failure prevents silent auto-creation. | `playwright.vrt.config.ts`; frontend `package.json.eta` (vrt scripts); `common/frontend/ci.yml`; `generate-vrt-baselines.yml` |
| **D4** | **openapi:** scaffold `packages/openapi/package.json` wiring `@galanov-and-co/openapi-toolkit` bins — `openapi-build` → `build` / `build:check`, prettier → `format:check` / `format:write`. Add an `openapi:manifest:check` script invoked by both CI and local. | Fixes the `BROKEN` openapi quality job (no `package.json` today); gives `openapi-manifest-check` a local path. | `templates/root/packages/openapi/package.json.eta` (new); root `package.json.eta`; verify `common/openapi/ci.yml` |
| **D5** | **semgrep / osv:** add Docker-pinned wrapper scripts `scan:semgrep` and `scan:osv` (single source of truth); refactor the CI workflows to call them. CI keeps only presentation (summaries, PR comments, artifacts). | Pinned images = byte-identical tool versions local ↔ CI; logic moves out of workflow YAML. | root `package.json.eta`; `common/semgrep.yml`; `common/osv-scan.yml` |
| **D6** | **e2e in CI:** add a lint/format/typecheck step (or small job) for the `e2e/` package. | `e2e/` is a real workspace package with TS code; today its checks run only in manual `quality:local` — violates §A. | `common/e2e/ci.yml` |
| **D7** | **Lefthook single source:** move all per-component + project-wide hook definitions into `src/scaffold/project-files/lefthook.ts`; shrink `lefthook.yml.eta` to the static skeleton (empty `pre-commit`, `pre-push: gco-doctor`, `commit-msg: commitlint`). | Per-component hooks are currently duplicated in the `.eta` template *and* `lefthook.ts` → drift between `create`-time and `add`-time components. | `templates/root/lefthook.yml.eta`; `src/scaffold/project-files/lefthook.ts` |
| **D8** | **Go pre-push hook:** `updateLefthook` adds, per Go component, a pre-push hook running `make quality`, gated to fire only when that component's `*.go` files changed. | Go currently has zero local hook enforcement; pre-push (not pre-commit) suits the heavier `make quality`. | `src/scaffold/project-files/lefthook.ts` |
| **D9** | **D1 CI:** add a d1 CI workflow emitted per d1 component, running `pnpm build` (`tsc`) + `pnpm db:check` (`drizzle-kit check`). Both offline/cheap. | d1 `build`/`db:check` run nowhere automatically (§A violation); `build` output is also a hard dependency of worker typechecks. | `templates/.github/workflows/d1/ci.yml.eta` (new); `common/d1/ci.yml` (new); `src/scaffold/project-files/workflows.ts` |
| **D10** | **gco-doctor pin:** `gco-doctor.yml.eta` `uses: …@main` → `@v1`. | All other thin callers pin `@v1`; scaffolded projects should track stable releases, not devkit `main`. | `templates/.github/workflows/common/gco-doctor.yml.eta` |
| **D11** | **osv-scanner.toml:** scaffold a minimal, commented `osv-scanner.toml` (home for `[[IgnoredVulns]]`). | The osv caller passes `config-path: osv-scanner.toml`; a missing file errors. Same file feeds the D5 `scan:osv` script. | `templates/root/osv-scanner.toml` (new) |

**Deferred:** automated enforcement of the §A rule (a test that parses generated
workflows + `lefthook.yml` + `package.json` and fails if a check is referenced nowhere).
Revisit after §D lands.

---

## D. Part 2 — scaffold-and-execute test category

The decisions above fix today's gaps but nothing *keeps* them fixed. The scaffolder's
existing tests (`*.integration.test.ts`, `snapshot.test.ts`, `cli.e2e.test.ts`) only
assert generated **file content** — they never **execute** a scaffolded app's checks (the
lone exception: one frontend-only `tsc --noEmit` in `cli.e2e.test.ts`). A template can
emit a check that is well-formed yet broken, no-ops, or silently skips — false confidence.

**Plan:** add a new test category in `tools/create-gco-app` — `*.acceptance.test.ts`,
its own vitest project, `pnpm test:acceptance` — driven by the existing 13-scenario
matrix. Each test is a **two-phase pipeline, and both phases are asserted**:

**Phase 1 — generate the scaffold.** Invoke the scaffolder programmatically
(`createProject()` / `addComponent()`) into an **isolated per-scenario temp dir** (not
the shared `.scaffolded-dev-app/`), then `useLocalDeps` to link the current devkit
checkout so the test exercises *this* code, not published packages. A failure here is a
**generation bug**. (This extends — and partly subsumes — the existing generation-logic
tests, which stay as-is for fast structural coverage.)

**Phase 2 — run the scaffolded app's own checks** against that generated output and
assert they pass. A failure here is a **template/check bug** — the false-confidence class
the static audit cannot catch.

Tiered by cost — a tier is *how far into Phase 2 it goes*; every tier still does Phase 1:

- **T1 — structural** (seconds, no install): Phase 1 + assert no dangling file refs;
  assert every CI `run:` command maps to a scaffolded script/target (the §A rule);
  `docker compose config`.
- **T2 — install + typecheck** (minutes): Phase 1 + `pnpm install` → `tsc --noEmit`
  across **all** workspaces + `go build ./...`.
- **T3 — full execution** (slow; Go + Docker + browsers): Phase 1 + install + run the
  scaffolded app's own `quality:local` / `make quality` / lefthook hooks / `test:unit` /
  the scaffolded CI check commands.

This is what makes D2–D11 regression-proof. Build T1 + T2 first; T3 nightly/sharded.
Per-scenario temp dirs give isolation; clean up after each run.

---

## E. Intrinsic exception

One verification check genuinely cannot run locally and is correctly CI-only:

- **`performance:psi`** — PageSpeed Insights calls Google's API against a public URL.

Everything previously CI-only (`semgrep`, `osv-scan`, `openapi-manifest-check`) is
fixable and addressed by D4 / D5.
