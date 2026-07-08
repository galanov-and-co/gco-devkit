# React Native Mobile Component Type — Execution Plan

**Created:** 2026-07-05
**Status:** Planned
**Facets Affected:** create-gco-app (CLI + templates), devkit `.github` workflows, configs/renovate, docs/gco, gco-doctor, acceptance suite, `packages/openapi-toolkit` (added Phase 4 — per-component react-query client mode, §5.8 Path B)

---

## Executive Summary

The approved design ([design.md](./design.md), decisions locked 2026-07-05) defines a `mobile` component type
(Expo/React Native) matching the existing guardrail baseline. This plan implements it end to end: scaffolder
plumbing, the mobile template subtree, testing toolchain, CI/CD with EAS (free-tier posture, store-first
releases), OpenAPI client codegen, dependency governance (Renovate Expo freeze), docs corpus, gco-doctor
checks, and acceptance-suite coverage. Six implementation phases ordered by dependency, then a mandatory
final review. Design rationale is NOT restated here — each phase references its design.md sections.

## Change Overview

- **create-gco-app**: new component type `mobile` (`mobile/<name>` path, no DB binding, compose opt-out,
  pnpm workspace member), full template subtree, lefthook hooks, per-instance CI workflow rendering
- **Devkit `.github`**: new reusable mobile CI workflow under `workflows/common/`
- **configs/renovate**: Expo-coupled package freeze in shared preset + devkit-local re-enable/group override
- **docs/gco**: `rules/mobile/` + `how-to/mobile/` (lean, per documentation.md) + INDEX update
- **gco-doctor**: mobile placeholder/assets checks
- **Acceptance**: `mobile-only` scenario, mobile ×2 in `full-multi-stack`, T1/T2/T3 coverage per design §9
- **Intentionally unchanged**: root `AGENTS.md`/`CLAUDE.md`/`.claude/settings.json` (design §5.18), root `e2e/` package (web-Playwright, no per-type enumeration), `gco-doctor.yml` workflow (repo-wide, picks mobile up automatically)

## Phases

### Phase 1: Scaffolder plumbing + core mobile template

**Scope:** `mobile` becomes an end-to-end scaffoldable component type: CLI wiring, cross-cutting updaters,
and the core template subtree (app skeleton, type safety, lint/format, Metro/pnpm wiring). Starts with an
empirical de-risk spike. Design refs: §4, §5.1, §5.2, §5.7 (theme tokens), §5.9, §5.17, §9.

**Knowledge & Skills:**

- [design.md](./design.md) §5.1/§5.2 — fact-checked tsconfig extends order + ESLint composition contract (do not deviate)
- `docs/gco/rules/tech-stack.md` — monorepo layout conventions the scaffold must respect
- `tools/create-gco-app/src/add.ts` + `src/create.ts` — the create/add symmetry contract (`afterAdd` dispatch)

| Step | Description | Status |
|------|-------------|--------|
| 1.1 | **Spike (throwaway, timeboxed to ~half a day):** hand-build a minimal Expo SDK app in scratch space inside a pnpm workspace; empirically verify tsconfig extends order compiles, ESLint composition loads without `Cannot redefine plugin`, Metro resolves through pnpm symlinks, `jest-expo` runs. Record deltas against design §5.1/§5.2/§5.17 in this plan's Open Questions before proceeding | pending |
| 1.2 | Pin mobile deps in `tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml` catalog: `expo` (current SDK), `react-native`, `expo-router`, `eslint-config-expo`, `jest-expo`, `jest`, `@testing-library/react-native`, `msw`, `@sentry/react-native`, supporting types | pending |
| 1.3 | CLI wiring: `Component['type']` union (`src/engine/template.ts`), `COMPONENT_TYPES` (`src/commands/add.ts`), `--mobile` flag + multiselect + default name (`src/commands/create.ts`), `resolveComponentPath` → `mobile/<name>`, `bindableDbType('mobile') → none` (`src/add.ts`), shell completion + help text (`src/commands/complete.ts`, `help.ts`) | pending |
| 1.4 | Cross-cutting updaters: `workspace.ts` (join), `compose.ts` (explicit no-op case + comment), `release-please.ts` (`node` release type) — verify create/add symmetry via the `afterAdd` dispatch table | pending |
| 1.5 | **Silent-gate audit:** the fixed-shape `hasComponentType: {frontend, worker, go}` literals (`add.ts:365`, `create.ts:231`, `create.ts:458`, `workflows.ts:95`) and `.eta` `c.type === '...'` filters do NOT fail typecheck when `mobile` is absent — mobile-gated root rendering would silently no-op. Audit every such surface; decide explicitly whether mobile joins `hasComponentType` or stays components-array-driven, and record the decision in this plan | pending |
| 1.6 | Template subtree `templates/components/mobile/`: `package.json.eta` (catalog deps; scripts: `dev`, `format:*`, `lint:all/code/tsc`, `test:unit/integration/e2e`, `quality:local`, `compliance:licenses`, `prebuild:check`), `app.config.ts.eta` (identity: name/slug/scheme/bundle ID from org+project, `version` from package.json, placeholder markers for doctor), `tsconfig.json` (§5.1 extends order + typed-routes include), `eslint.config.js.eta` (§5.2 composition — no re-registration of Expo-provided plugins), `prettier.config.cjs`, `metro.config.js` (pnpm monorepo wiring), `babel.config.js`, `expo-env.d.ts`, `.env.example` (EXPO_PUBLIC_* + LAN-IP note), placeholder icon/splash assets (hash-known for doctor), `src/` skeleton: `app/` (thin Expo Router routes), `src/modules/.gitkeep`, `src/theme/` typed tokens module, `src/utils/` | pending |
| 1.7 | Scaffolder unit tests: path resolution, manifest write, template render output for `create` and `add`, compose absence, release-please entry, and the 1.5 audit outcomes (mobile-gated surfaces render/skip as decided) | pending |

**Definition of Done:**

- [ ] `create-gco-app create --mobile app ...` and `add mobile app` both produce the same on-disk shape (manifest, workspace, no compose service)
- [ ] In a scaffolded project: `pnpm install`, `lint:all`, `lint:tsc` all pass inside the mobile package
- [ ] Spike deltas (if any) recorded as plan amendments in Open Questions; any delta contradicting a locked design decision is escalated to the user BEFORE design.md is touched
- [ ] Scaffolder unit tests green

**Quality Assurance:**

- [ ] `pnpm -C tools/create-gco-app build && pnpm -C tools/create-gco-app test`
- [ ] Manual: scaffold mobile+worker project to a temp dir with `dev use-local-deps`, run the mobile package's quality scripts
- [ ] Existing T1 acceptance still green (`GCO_SKIP_SHARED_SCAFFOLDS=1` fast loop)

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-05
  Holistic plan review (all phases together): APPROVE after 1 fix cycle — 4 Should Fix (workflow path convention, Phase 6 parallel-safe, silent-gate audit step 1.5, locked-design escalation guard) + 6 suggestions applied and delta-verified.
- [x] Implemented
  `impl-p1` — 2026-07-06
  Steps 1.2–1.7 (1.1 spike done separately). CLI union + updaters + `templates/components/mobile/` (22 files) + named `catalogs.mobile` (Expo pins + ESLint 9). Gates: create-gco-app unit 258/258 (incl. new `mobile.integration.test.ts`), tsc+eslint clean, scaffolded mobile pkg `pnpm install`/`lint:tsc`/`lint:all` green. 1.5 audit → mobile stays array-driven. Bundle-ID resolved to `co.galanov.<project>.<component>`. T1 lone suite-fail confirmed component-agnostic (`GCO_SKIP_SHARED_SCAFFOLDS=1` setup throw, verified in `harness/shared-scaffolds.ts`).
- [x] Reviewed
  `review-p1` — 2026-07-06
  Independent review: CHANGES REQUESTED (no Must Fix; 2 Should Fix + 3 cleanups) → fix cycle 1 by `impl-p1` → **APPROVE**. Verified create/add parity, §5.1/§5.2 conformance, 1.5 audit soundness, bundle-ID retarget + digit-guard, dead-template revert, `@eslint/js` drop, D1 ungated-`unrs-resolver` (necessary for `add mobile` symmetry — reviewer withdrew its initial gating claim). Gates re-run independently: 258/258, tsc/eslint clean.

### Phase 2: Testing toolchain + git hooks

**Scope:** Jest (unit + integration) with RNTL and MSW, coverage gates, architecture fitness test, Maestro
smoke flows, lefthook mobile hooks. Design refs: §5.3, §5.4, §5.5, §5.10.

**Knowledge & Skills:**

- [design.md](./design.md) §5.3–§5.5, §5.10
- `templates/components/worker/tests/architecture.unit.test.ts.eta` — the fitness-test pattern to port
- `src/scaffold/project-files/lefthook.ts` — hook builder pattern (`buildWorkerHooks` as the shape to mirror)

| Step | Description | Status |
|------|-------------|--------|
| 2.1 | Jest configs (thin, per design principle 5): `jest.config.js` on `jest-expo` preset; unit/integration split honoring `*.unit.test.tsx` / `*.integration.test.ts` filename convention; coverage 90/90/90/90 scoped to `src/modules/**` + `src/utils/**`, excluding `app/` routes and generated code | pending |
| 2.2 | Seed tests: theme-tokens unit test (real coverage of the one shipped logic module), RNTL render smoke test, MSW self-proof integration test (`msw/native`, mirrors frontend's `msw-setup` pattern) | pending |
| 2.3 | Architecture fitness test ported from worker (Jest flavor): no cross-module deep imports, no circular module deps; passes trivially at zero modules | pending |
| 2.4 | `.maestro/smoke.yaml` launch-happy-path flow + `test:e2e` script (Maestro CLI assumed on PATH; documented in how-to, Phase 5) | pending |
| 2.5 | `buildMobileHooks()` in `lefthook.ts` (pre-commit: format, lint-code, lint-tsc, test-unit; glob-scoped to the component; no pre-push) + wire into updater switch + unit tests for both create and add paths | pending |
| 2.6 | Verify `local/test-filename-pattern` + `local/module-boundary` fire in the scaffolded app (wired in Phase 1 eslint config; assert via unit test fixture) | pending |

**Definition of Done:**

- [ ] `test:unit` and `test:integration` pass in a scaffolded app with >0 tests each
- [ ] Coverage gate fails when a covered file drops below threshold (spot-check by mutation)
- [ ] Hooks appear in generated `lefthook.yml` identically for create and add flows

**Quality Assurance:**

- [ ] `pnpm -C tools/create-gco-app build && pnpm -C tools/create-gco-app test`
- [ ] Manual: commit in a scaffolded repo triggers mobile pre-commit hooks; non-mobile file commit skips them

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-05
  Holistic plan review (all phases together): APPROVE after 1 fix cycle — 4 Should Fix (workflow path convention, Phase 6 parallel-safe, silent-gate audit step 1.5, locked-design escalation guard) + 6 suggestions applied and delta-verified.
- [x] Implemented
  `impl-p1` — 2026-07-06
  Steps 2.1–2.6. `buildMobileHooks()` (pre-commit format/lint-code/lint-tsc/test-unit, glob-scoped, no pre-push); thin split jest configs (`jest.base.config.cjs` + unit/integration) on `jest-expo`, coverage 90/90/90/90 scoped to `src/modules/**`+`src/utils/**`; seed tests (theme, RNTL smoke, `msw/native` integration, Jest-ported architecture fitness); `.maestro/smoke.yaml`. Gates: CLI 260/260, tsc/eslint clean; scaffold `test:unit`(+coverage-bite proof)/`test:integration` green; lefthook create/add parity unit-tested + real-commit gating verified.
- [x] Reviewed
  `review-p1` — 2026-07-06
  Independent review: APPROVE, no Must Fix; 1 Should Fix (jest base-config filename didn't match the eslint `*.config.*` node glob) → fixed via rename to `jest.base.config.cjs`. Orchestrator additionally caught a template-source defect (two `consistent-indexed-object-style` violations in `css.d.ts`/`colors.ts` were masked by `lint:code --fix`) → fixed at source to `Readonly<Record<…>>`; bare no-`--fix` `eslint .` now clean on a fresh scaffold. Verified: coverage-gate bites, thin configs (principle 5), real seed tests, create/add hook parity, contained `test-filename-pattern` widening (no shared-package edit), `module-boundary` enabled. Gates re-run: CLI 260/260, tsc/eslint clean.

### Phase 3: CI/CD, release, OTA, Sentry

**Scope:** Reusable mobile CI workflow in devkit, per-instance thin-caller CI template, manual deploy
workflow (EAS build/submit, store-first posture, OTA lane), nightly Android E2E job, `eas.json`, Sentry
wiring (SDK init, breadcrumb log wrapper, release + sourcemap steps). Design refs: §5.11–§5.14, §5.16, §10.

**Knowledge & Skills:**

- [design.md](./design.md) §5.11–§5.14, §5.16 + [observability strategy](../20260705-observability-strategy/strategy.md) (Phase 1 scope only)
- `docs/gco/rules/devops/cicd.md` — reusable-workflow architecture, artifact/concurrency conventions
- `src/scaffold/project-files/workflows.ts` — `COMPONENT_WORKFLOW_TYPES` per-instance rendering mechanics
- `.github/workflows/common/` in this repo — existing reusable workflow patterns to match

| Step | Description | Status |
|------|-------------|--------|
| 3.1 | Reusable workflow `gco-devkit/.github/workflows/common/mobile/ci.yml` (per-type subdirectory convention, matching `common/{frontend,workers,go}/ci.yml`): install → `lint:all` → `test:unit` → `test:integration` → `expo-doctor` — all on `ubuntu-latest`; inputs mirror existing `service-path`/`service-name` convention | pending |
| 3.2 | Template thin callers `templates/.github/workflows/mobile/ci.yml.eta` (per instance, paths-filtered) + register `mobile` in `COMPONENT_WORKFLOW_TYPES`; audit `common/*` templates for mobile impact (release.yml deploy matrix stays frontend-only; e2e-ci matrix unchanged) | pending |
| 3.3 | `templates/.github/workflows/mobile/e2e-android.yml.eta`: nightly + manual trigger, non-blocking; KVM emulator action, APK built on-runner via prebuild + Gradle (no EAS quota), Maestro flows; Gradle caching | pending |
| 3.4 | `templates/.github/workflows/mobile/deploy.yml.eta` (per type, manual-only): staging → EAS build `preview` profile + internal distribution; production → `production` profile + `--auto-submit`; separate OTA-publish job (explicit opt-in input, per store-first decision §10.3) with Sentry sourcemap upload step; Sentry release created from release-please tag | pending |
| 3.5 | `eas.json.eta` (development / preview / production profiles, `autoIncrement: true`), `expo-updates` config in `app.config.ts` (channels, `runtimeVersion: appVersion` policy) | pending |
| 3.6 | Sentry in template app: `@sentry/react-native` + Expo config plugin, init with release/environment, DSN-unset = disabled, breadcrumb log wrapper module (`src/utils/log.ts`), EAS Build sourcemap auto-upload config | pending |

**Definition of Done:**

- [ ] Two mobile instances render two `mobile-<name>-ci.yml` files + one `mobile-deploy.yml`
- [ ] All rendered workflow YAML parses (unit-test the rendered output; no live CI run required)
- [ ] Scaffolded app boots with DSN unset (no Sentry network activity) and initializes Sentry when set
- [ ] Deploy workflow structure enforces manual trigger + store-first (OTA is an explicit input, not default)

**Quality Assurance:**

- [ ] `pnpm -C tools/create-gco-app build && pnpm -C tools/create-gco-app test` (workflow render unit tests included)
- [ ] actionlint / YAML-parse validation of the hand-written reusable workflow (not covered by acceptance, which exercises scaffolded thin callers only)
- [ ] Manual: `expo-doctor` passes in scaffolded app; `eas build --profile development --local --platform android` succeeds (verifies eas.json + credentials-free local path)
- [ ] Verify EAS Submit free-tier allowance (design open item) — record outcome in Decisions

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-05
  Holistic plan review (all phases together): APPROVE after 1 fix cycle — 4 Should Fix (workflow path convention, Phase 6 parallel-safe, silent-gate audit step 1.5, locked-design escalation guard) + 6 suggestions applied and delta-verified.
- [x] Implemented
  `impl-p1` — 2026-07-06
  Steps 3.1–3.6. Reusable `common/mobile/ci.yml` (lint/unit/integration/expo-doctor/license, ubuntu-latest); per-instance `mobile/ci.yml.eta` + `e2e-android.yml.eta` (nightly+manual, on-runner APK, no EAS quota) + per-type `deploy.yml.eta` (manual-only, store-first, OTA behind default-false `publish-ota` boolean); `COMPONENT_WORKFLOW_TYPES += mobile`; release.yml mobile-path exclusion (3.2 audit); `eas.json` (dev/preview/production, autoIncrement); Sentry (`src/utils/sentry.ts` DSN-unset=disabled, `log.ts` breadcrumb wrapper, EAS-Update sourcemap upload); `expo-updates` (runtimeVersion appVersion). Gates: CLI 266/266, tsc/eslint/format clean; scaffold lint/tsc/format/test:unit(+coverage)/test:integration green; workflows render+parse; Sentry DSN-unset no-network unit-proven. Account-gated checks → Phase 9. (Correction: mobile CI runs `lint:code`=--fix like worker, not check-only — Phase 8 converts all types.)
- [x] Reviewed
  `review-p1` — 2026-07-07
  Independent review: CHANGES REQUESTED (no Must Fix) → 2 Should Fix on account-gated CI paths → fixed by `impl-p2` (impl-p1 was offline) → **APPROVE**. Fix 1: `common/mobile/ci.yml` `pnpm exec expo-doctor` (command-not-found, undeclared bin) → `pnpm dlx expo-doctor` (standalone CLI, not an SDK-locked catalog dep). Fix 2: `deploy.yml.eta` deprecated `sentry-expo upload-sourcemaps` → `pnpm exec sentry-expo-upload-sourcemaps dist` (version-matched bundled bin for `@sentry/react-native@~7.2.0`; ≥8.9.0 would use `@sentry/expo-upload-sourcemaps`). Verified: reusable-workflow structure, release.yml mobile exclusion, thin callers, Sentry DSN-unset no-network, `env.d.ts` dot-access, eas.json; flake confirmed pre-existing (not Phase-3). Gates re-run: 266/266. Suggestion (deferred to §6/triage): pin the two command strings via `toContain` guards.
- [ ] Committed

### Phase 4: OpenAPI client + dependency governance + security integration

**Scope:** Mobile consumes the shared OpenAPI spec via orval react-query client; Renovate Expo-freeze
(shared preset) + devkit re-enable/group override; Semgrep path coverage. Design refs: §5.8, §5.15.

**Knowledge & Skills:**

- [design.md](./design.md) §5.8, §5.15 (fact-checked Renovate mechanics — preset layering, catalog dedupe constraint)
- `docs/gco/rules/packages/openapi.md` — component-graph (`calls:`) contract
- `templates/components/worker/orval.config.ts.eta` + `scripts/generate-check.mjs` — codegen + drift-check pattern to adapt

| Step | Description | Status |
|------|-------------|--------|
| 4.1 | OpenAPI wiring: mobile declares `calls:` in `packages/openapi/config.yaml.eta` rendering; `orval.config.ts.eta` in mobile template (react-query client mode + zod), `openapi:codegen` + `openapi:codegen:check` scripts, `src/generated/**` excluded from lint/coverage; openapi package emission rules unchanged (mobile alone ≠ spec owner — mobile-only projects get no openapi package) | pending |
| 4.2 | Root updater audit: mobile addition triggers `openapi-package.ts` config re-render when a worker/go surface exists; `update-root-package-json.ts` gating reviewed (mobile is consumer-only) | pending |
| 4.3 | Renovate shared preset (`configs/renovate/default.json`): packageRule freezing Expo-coupled set (`expo`, `expo-*`, `@expo/*`, `react`, `react-native`, Expo-managed native community packages) — grouped, `enabled: false` for majors per design §5.15 | pending |
| 4.4 | Devkit-local `renovate.json` override: re-enable + group the same set into one `expo-sdk` PR (targets the template dependency catalog) | pending |
| 4.5 | Semgrep: extend scanned paths to `mobile/**` in `semgrep.yml.eta` (3 hardcoded `frontend\|\|worker` spots); fill the reserved mobile section in `.semgrepignore` with committed paths only (generated client, `.maestro` fixtures — CNG native `ios/`/`android/` dirs are uncommitted, no entries needed) | pending |
| 4.6 | Add `tanstack-query`/orval deps to catalog; confirm `compliance:licenses` covers the mobile package (root aggregate) | pending |

**Definition of Done:**

- [ ] mobile+worker scaffold: `openapi:codegen` produces a typed client; `openapi:codegen:check` fails on drift (verified by mutation)
- [ ] mobile-only scaffold: no openapi package emitted
- [ ] `renovate-config-validator` passes on both preset and devkit override
- [ ] Semgrep scaffold run scans mobile paths (>0 files)

**Quality Assurance:**

- [ ] `pnpm -C tools/create-gco-app build && pnpm -C tools/create-gco-app test`
- [ ] Manual: full codegen round-trip in temp scaffold (spec edit → regen → client compiles)

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-05
  Holistic plan review (all phases together): APPROVE after 1 fix cycle — 4 Should Fix (workflow path convention, Phase 6 parallel-safe, silent-gate audit step 1.5, locked-design escalation guard) + 6 suggestions applied and delta-verified.
- [x] Implemented
  `impl-p2` — 2026-07-07
  4.1 via **Path B** (user-decided): `openapi-toolkit` opt-in per-component `clientMode` (`fetch`|`react-query`, default fetch) — `config-types`/`config-parser`/`create-orval-config`/`generate-client-codegen(-lib)` + 8 toolkit tests; mobile `config.yaml.eta` renders `clientMode: react-query` + `calls:`; mobile is a pure central-runner consumer like frontend (NO local codegen scripts — a local config would double-generate/orphan-conflict); `src/generated/` un-gitignored so the client commits (central `:check` diffs it), lint/coverage still exclude it. 4.2 audit (no code change); 4.3 Renovate freeze; 4.4 devkit `expo-sdk` override; 4.5 Semgrep + pre-existing scan-paths bug fix; 4.6 catalog. Evidence: **real orval react-query round-trip** (TanStack hooks + customInstance, clean-pass + drift-FAIL), generated client tsc-compiles vs `@tanstack/react-query@5`; no-regression (frontend/worker byte-identical fetch); toolkit tests green; create-gco-app 269; `renovate-config-validator` clean on both. Live RN scaffold-install e2e → Phase 9. Two plan-literal deviations (no mobile-local scripts; committed client) under review.
- [x] Reviewed
  `review-p1` — 2026-07-07
  Independent review: **APPROVE**, no Must/Should. Both deviations confirmed correct-by-frontend-parity (frontend is also a pure consumer: no local openapi scripts/config, commits its generated client; mobile matches exactly). Verified: toolkit opt-in `clientMode` (fetch default = pure param-default → byte-identical no-regression, test-proven), react-query orval config valid (customInstance mutator = HTTP layer), config.yaml render, Renovate depType targeting (`pnpm.catalog.mobile` frozen; frontend default-catalog react untouched), Semgrep mobile paths + scan-paths bug fix, catalog placement. Gates re-run: openapi-toolkit 201/11-skip (real-orval integration env-gated), create-gco-app 269, `renovate-config-validator` clean on both. Non-blocking obs: real-orval hook output exercised in the Phase-9 e2e; pre-existing `customManagers` `fileMatch`→`managerFilePatterns` renovate deprecation (out of scope).

### Phase 5: Docs corpus + gco-doctor

<!-- parallel-safe -->

**Scope:** Lean mobile docs in the gco corpus; gco-doctor mobile checks. Depends on Phases 1–4 conventions
being final. Design refs: §5.18, §10; strict compliance with documentation.md (lean guard — no rationale
migration from design.md).

**Knowledge & Skills:**

- `docs/gco/rules/documentation.md` — layers, types, lean guard, header/frontmatter formats (MANDATORY)
- [design.md](./design.md) §5.18 — agreed doc set and rule/how-to split
- `tools/gco-doctor/src/rules/` — scaffold/assets rule mechanics to extend

| Step | Description | Status |
|------|-------------|--------|
| 5.1 | `docs/gco/rules/mobile/`: `tech-stack.md`, `code-quality.md`, `testing.md`, `security.md` — directives/constraints/thresholds only; nothing restating template configs; frontmatter descriptions | pending |
| 5.2 | `docs/gco/how-to/mobile/`: `release.md` (store release + OTA publish + rollback procedure), `sdk-upgrade.md` (`expo install expo@latest` → `--fix` → `expo-doctor`, Renovate expo-sdk PR flow), `dev-setup.md` (Xcode/Android Studio/Maestro/EAS onboarding) | pending |
| 5.3 | `docs/gco/INDEX.md` updated in the same change; scoped-rule loading verified via gco-mcp catalog build | pending |
| 5.4 | gco-doctor: `scaffold` rule flags placeholder bundle ID / EAS project ID in `app.config.ts`; `assets` rule hash-checks placeholder icon/splash; unit tests (positive: clean pass; negative: placeholders detected) | pending |

**Definition of Done:**

- [ ] Every new doc passes the corpus's own doc conventions (gco-doctor `docs` rule)
- [ ] Doctor detects an unconfigured mobile scaffold and passes a customized one (unit-tested both ways)
- [ ] No rule doc sentence fails the documentation.md conciseness test (reviewer-checked)

**Quality Assurance:**

- [ ] `pnpm -C tools/gco-doctor build && pnpm -C tools/gco-doctor test`
- [ ] `pnpm -C docs/gco build` (catalog build) if applicable

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-05
  Holistic plan review (all phases together): APPROVE after 1 fix cycle — 4 Should Fix (workflow path convention, Phase 6 parallel-safe, silent-gate audit step 1.5, locked-design escalation guard) + 6 suggestions applied and delta-verified.
- [x] Implemented
  `impl-p2` — 2026-07-07
  Steps 5.1–5.4. `docs/gco/rules/mobile/` (`_scope` + tech-stack/code-quality/testing/security — lean/directive-only, versions referenced to `catalog:mobile` not hardcoded); `docs/gco/how-to/mobile/` (`_scope` + release/sdk-upgrade/dev-setup); `INDEX.md` updated same change. gco-doctor: `manifest` type += mobile; `scaffold` flags `REPLACE_WITH_*` markers (EAS projectId, updates.url, Sentry org/project); `assets` sha256-checks icon+splash vs placeholder hash. **Bundle-ID correctly NOT flagged** (derived final value §5.9, not a placeholder — orchestrator-confirmed; my brief's "placeholder bundle ID" wording was stale). Gates: gco-doctor `quality:local` exit 0 (32 tests incl. 6 new mobile, both-ways), `docs/gco build` exit 0, `validateDocs` 0 mobile errors. (gco-mcp absent in devkit → scoped-loading verified via the doctor's own `validateDocs` — accepted substitution.)
- [x] Reviewed
  `review-p1` — 2026-07-07
  Independent review: CHANGES REQUESTED (no Must Fix; 1 Should Fix — broken `pnpm exec eas` in dev-setup.md, EAS CLI is a global prereq) + 2 lean-guard trims (config-restatements in code-quality.md) → fixed by impl-p2 → clean. Verified: gco-doctor scaffold/assets mobile branches correct + real both-ways tests (bundle-ID correctly NOT flagged, §5.9), doc set matches §5.18, INDEX updated, `_scope.md` convention, sdk-upgrade covers the full flow. Gates re-run: gco-doctor 32/32, `docs/gco build` clean, `validateDocs` 0 mobile-scope issues.

### Phase 6: Acceptance suite

<!-- parallel-safe -->

**Scope:** Lockstep acceptance coverage for everything Phases 1–4 emit, per design §9 table and the
acceptance prompt doc. Independent of Phase 5 (runs in parallel with it; both depend on Phases 1–4 only).
No coverage of native builds / Maestro E2E / store operations (documented exemptions).

**Knowledge & Skills:**

- `docs/devkit/prompts/update-acceptance-suite.md` — MANDATORY protocol (three-phase, no-op proofs, tiering, anti-patterns)
- `docs/devkit/tmp/create-gco-app-execution-plan-2026-05-22.md` §6 — authoritative spec
- `acceptance/harness/` — `positiveCheck`/`negativeCheck`/`withMutatedCopy` API
- [design.md](./design.md) §9 acceptance table

| Step | Description | Status |
|------|-------------|--------|
| 6.1 | `scenarios.ts`: add `mobile-only`; add mobile ×2 to `full-multi-stack` | pending |
| 6.2 | T1: extend structural assertions — compose opt-out, lefthook glob sanity, per-instance CI mapping, release-please entries, workspace membership, app-identity substitution; all scenarios | pending |
| 6.3 | T2: `workItemsFor()` row (install + `tsc --noEmit`; no-op proof: >0 source files; Phase 3 mutation: one-line type error) | pending |
| 6.4 | Harness: check whether the existing `countTotalTests` parses Jest `--json` output (both runners expose top-level `numTotalTests`) — add a Jest-specific counter to `harness/t3.ts` only if it doesn't; mobile mutations in `harness/t3-mutations.ts` (lint violation, failing test, filename violation) | pending |
| 6.5 | `t3-mobile-checks.acceptance.test.ts`: `format:check`, `lint:code` (no-op proof: >0 files), `test:unit` (no-op proof: >0 Jest tests) — Phase 2+3 pairs each; per-instance describe block (§6.7) | pending |
| 6.6 | `t3-lefthook`: 4 mobile hook entries × §6.5 protocol (clean/violating/skip payloads, fixable-restage for the 2 `--fix` hooks), create AND add modes | pending |
| 6.7 | Decide + document the `expo-doctor` exemption (network-dependent: capability-gate or §6.4-style exemption); document native-build/Maestro/store exemptions alongside the existing three | pending |
| 6.8 | Verify `t3-ci-execution` §6.6 mapping picks up mobile scripts; add prereq setup to `beforeAll` if needed | pending |

**Definition of Done:**

- [ ] T1 green across all scenarios including `mobile-only`
- [ ] T2 green on both shared scaffolds (now including 2 mobile instances)
- [ ] `t3-mobile-checks` + `t3-lefthook` green; every check has Phase 2 + no-op proof + Phase 3
- [ ] All new exemptions documented with rationale (no silent skips)

**Quality Assurance:**

- [ ] Full T1 + T2 + targeted T3 files locally; full T3 suite green before phase close
- [ ] No shared-scaffold mutation (read-only contract respected)

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-05
  Holistic plan review (all phases together): APPROVE after 1 fix cycle — 4 Should Fix (workflow path convention, Phase 6 parallel-safe, silent-gate audit step 1.5, locked-design escalation guard) + 6 suggestions applied and delta-verified.
- [x] Implemented
  `impl-p3` — 2026-07-07/08
  Steps 6.1–6.8. `mobile-only` scenario + mobile ×2 (rider/driver) in `full-multi-stack`; `t1-mobile-structural` (compose opt-out, no-openapi, per-instance CI, release-please node, workspace, distinct bundle IDs, lefthook glob — create+add); T2 mobile `workItemsFor` row (lint:tsc, no-op proof + Phase-3 type-error mutation); `t3-mobile-checks` (format/lint/test:unit triads × 2 instances); `t3-lefthook` mobile (4 hooks × §6.5, create+add); harness fixes (ci-mapping mobile-has-no-`pnpm build` exclusion; throwaway-only maturity-gate relax; existing Jest counter reused). §6.7 exemptions documented in the acceptance-prompt registry + test headers (expo-doctor→documented-exemption per osv-scan precedent; native-build/Maestro/store→Phase 9). CI-lint asserted at CURRENT reality (`lint:code`), Phase 8 updates it. Gates (orchestrator-run, impl agents session-limited): T1 100 pass (14 docker-skip covered by non-docker cross-check); unit 269; **heavy tiers green — T2+t3-mobile-checks+t3-lefthook = 48 mobile tests passed, 0 fail** (`-t mobile`, both shared scaffolds built). `full-multi-stack` grew only (superset preserved); update-acceptance-suite.md edit = registry-only.
- [x] Reviewed
  `review-p1` — 2026-07-08
  Independent assertion-quality audit: **APPROVE**, no Must/Should. Confirmed every emitted mobile check has a real non-vacuous triad (format/lint/test:unit no-op proofs fire — incl. the §5.2 "composition loads / no Cannot-redefine-plugin" proof via `countEslintFiles>0`, and the test-filename-vacuity guard; mutations assert non-zero); NO existing assertion weakened (t2 inventory threshold RAISED 7→9; `t1-compose-config` exact-set-equality makes mobile omission the opt-out guard); harness fixes sound (ci-mapping matches real release.yml mobile exclusion; `relaxMaturityGate` throwaway-only, can't leak; Jest `numTotalTests` counter valid); exemptions documented (update-acceptance-suite.md edit = registry-only); lefthook 4 hooks × §6.5 create+add; read-only contract respected (`withMutatedCopy`). Execution relied on orchestrator's verified run (48 mobile pass/0 fail) + cheap unit re-run.

### Phase 7: Final Review

**Scope:** Comprehensive review of all changes across Phases 1–6 **+ Phase 8** (cross-facet, 3+ phases → mandatory).

| Step | Description | Status |
|------|-------------|--------|
| 7.1 | Review the combined diff across phases 1–6 against the design doc and devkit conventions | pending |
| 7.2 | Cross-phase consistency: create/add symmetry, catalog↔peer-dep ranges (ESLint dedupe constraint §5.2), workflow ↔ script name mapping, docs ↔ emitted reality | pending |

**Definition of Done:**

- [ ] All quality gates pass across all affected facets
- [ ] No Must Fix or Should Fix items remain
- [ ] Out-of-scope improvements documented as Suggestions

**Quality Assurance:**

- [ ] `pnpm -C tools/create-gco-app build && pnpm -C tools/create-gco-app test`
- [ ] Full acceptance suite (T1 + T2 + T3) green
- [ ] `pnpm -C tools/gco-doctor test`
- [ ] `renovate-config-validator` on changed renovate configs

**Progress:**

- [x] Planned
  `plan-reviewer` — 2026-07-05
  Holistic plan review (all phases together): APPROVE after 1 fix cycle — 4 Should Fix (workflow path convention, Phase 6 parallel-safe, silent-gate audit step 1.5, locked-design escalation guard) + 6 suggestions applied and delta-verified.
- [x] Implemented
  Orchestrator + `review-p1` — 2026-07-08
  Aggregate quality gates (orchestrator-run): create-gco-app `tsc --noEmit` clean + unit **270** (add-path parity test added); gco-doctor **32**; `renovate-config-validator` valid on both configs; mobile acceptance T1 100 + mobile T3 48 + t3-mobile-checks 14/14; frontend/worker/e2e check-only lint direct-verified (full non-mobile T3 is docker-gated → devkit CI). Known pre-existing `cli.e2e` flake (not this work) — green on re-run.
- [x] Reviewed
  `review-p1` — 2026-07-08
  Holistic cross-phase review of the whole branch (`main...HEAD`): **APPROVE for PR**. No cross-phase correctness/design defect across all 6 dimensions (create/add symmetry holds by code; catalog↔ESLint-dedupe §5.2 intact; workflow↔script mapping complete incl. P8 lint change; docs↔emitted reality consistent; §5.2/§5.8/§5.9/§7 amendments honored; no leftovers — backlog note nets to zero). 1 Should Fix (add-path parity test-coverage gap) + 2 Suggestions (workflow add-path parity; document check-only convention) → all applied pre-PR (add-path parity test + `code-style.md` lint-convention directive). No Must Fix.

## Added scope (user-directed, 2026-07-06/07)

### Phase 8: Devkit-wide CI-lint hardening

<!-- added 2026-07-07 per user decision on the Phase 3 CI-lint question -->

**Scope:** Make every component type's reusable CI lint step a true **check-only** gate (fails on lint issues,
never mutates the checkout), while preserving a `--fix` script for local/AI development and pre-commit hooks.
Emerged from the Phase 3 mobile CI decision; user directed it devkit-wide. The tree currently has **every** type
(mobile included) running `pnpm run lint:code` (= `eslint . --fix`) in CI — mobile mirrors worker, no half-state.
This phase converts all types — mobile too — to check-only and normalizes the script convention.

| Step | Description | Status |
|------|-------------|--------|
| 8.1 | Decide + apply a uniform lint-script convention across all component templates: a non-mutating check (CI-facing) + a `--fix` variant (dev/AI/pre-commit) — e.g. `lint:code`→`eslint .` (check) + `lint:fix`→`eslint . --fix`. Record the chosen naming here | pending |
| 8.2 | Point each reusable workflow `common/{frontend,workers,go,mobile}/ci.yml` lint step at the check script; normalize mobile's inline `eslint . --max-warnings 0` to the same | pending |
| 8.3 | Point each lefthook `lint-code` pre-commit hook at the `--fix` variant (+ `stage_fixed`) so dev auto-fix + restage is preserved | pending |
| 8.4 | Update acceptance (T3 `ci-execution` / `lefthook`) assertions per `update-acceptance-suite.md` (three-phase, no relaxing) | pending |

**DoD:** all types' CI lint is non-mutating and fails on violations; a `--fix` dev script exists everywhere; hooks
still auto-fix + restage; full suite green. Sequenced after Phase 6 (mobile acceptance complete first); included in
Phase 7's final review. Closes the `backlog.md` CI-lint item (commit `4681aee`).

**Progress:**
- [x] Planned (orchestrator, 2026-07-07)
- [x] Implemented
  `impl-p2` — 2026-07-08
  Convention: `lint:code` → `eslint . --max-warnings 0` (check-only) + NEW `lint:fix` → `eslint . --fix`, across frontend/worker/mobile/**e2e** (4th eslint CI surface). go already check-only (`make lint`=golangci-lint run, no --fix) — added a `lint-fix` target for dev parity, no CI change. **Corrections to the brief (all sound):** pre-commit hooks run `eslint --fix` INLINE on staged files (never called `lint:code`) → correctly UNCHANGED (switching to `lint:fix` would regress to whole-package); reusable CI workflows all already call `pnpm run lint:code` → check-only propagates, zero workflow edits. **Masked-lint (the key risk) — verified directly per type** (harness T3 for frontend/worker/e2e is docker-gated, unreachable here; mobile via t3-mobile-checks green): frontend + e2e clean as authored; **worker had 2 masked auto-fixable violations** (`no-unnecessary-type-assertion` in env test; `consistent-type-imports` value-vs-type import in vitest-runtime-helpers) → fixed in TEMPLATE SOURCE, D1-branch-verified (no-D1 + with-D1 both `lint:code`+`lint:tsc` clean). Acceptance: NEW `t1-lint-scripts` (render, 9/9); fixed a real masking bug in the T3 lint P2 proof itself (`--fix-dry-run` exits 0 after in-memory fixes → true `eslint . --format json`); P3 unchanged (non-fixable still fails); no assertion relaxed. Gates: unit 269, lint:tsc clean, direct `lint:code` exit 0 all eslint types. Closes backlog CI-lint item (4681aee).
- [x] Reviewed
  `review-p1` — 2026-07-08
  Independent review: CHANGES REQUESTED (no Must Fix; 1 Should Fix — the T3 lint P2 ran `eslint . --format json` (errors-only), passing on warn-level violations, so it didn't faithfully test the `--max-warnings 0` gate; the exact worker `consistent-type-imports` warn it fixed would have slipped) → fixed (P2 now `eslint . --max-warnings 0 --format json`, all 3 files) → clean. Verified: convention across frontend/worker/mobile/e2e + go `lint-fix`; hooks correctly UNCHANGED (inline staged `--fix`, not `lint:code`); CI propagation with zero workflow edits (no residual inline `--fix`); worker masked-lint template fixes valid in BOTH D1 render branches; P3 mutations still fail; no assertion relaxed. Gates: unit 269, `t1-lint-scripts` 9/9, mobile `eslint . --max-warnings 0` exit 0 on installed scaffold (direct), frontend/e2e clean.

### Phase 9: Post-plan manual / account-gated verification (user-run)

<!-- added 2026-07-07 per user decision to defer account-gated checks to a separate post-plan phase -->

**Scope:** Verifications requiring external accounts/credentials — cannot run autonomously; the user runs them with
support after merge. Deferred by user decision (design already treats EAS/store/Sentry as documented-manual). None
block the plan's code phases. **Checklist:**

- `expo-doctor` in a real scaffold (Expo registry network).
- `eas build --profile development --local --platform android` (needs EAS CLI login / `EXPO_TOKEN`) — verifies
  `eas.json` + the credential-free local path.
- **EAS Submit free-tier allowance** (design §5.12 open item) — else wire the Fastlane upload fallback; record outcome.
- Live `mobile-deploy.yml` run: needs secrets `EXPO_TOKEN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` +
  store creds; exercises store submission, OTA publish, Sentry release + sourcemap upload.
- Live Sentry init with a real DSN (network path; DSN-unset=disabled is already unit-proven in Phase 3).
- Store account setup: Apple Developer + Google Play Console (owner: agalanov, design §10.2).

**Progress:** - [x] Planned (orchestrator, 2026-07-07) — [ ] User-run (post-merge)

## Decisions

All design decisions are documented in [design.md](./design.md) (§4 Expo, §5 per-aspect options/rejections,
§8 rejected/deferred table, §10 resolved open questions) and the
[observability strategy](../20260705-observability-strategy/strategy.md). This plan adds no new decisions;
implementation-time findings (spike deltas, EAS Submit allowance, expo-doctor gating, the 1.5
`hasComponentType` decision) are appended here as they are made. *(Format-spec note: complex plans normally
extract a `decisions.md`; here design.md IS the decision log — a separate file would duplicate it, violating
the single-source-of-truth rule.)*

## Open Questions

- **CI-lint convention — RESOLVED 2026-07-07 (user):** CI lint is **check-only devkit-wide** (fail on issues, no
  mutation); a `--fix` script stays available for local/AI development + pre-commit hooks. **Correction:** the tree
  currently has *every* type — mobile included — running `pnpm run lint:code` (= `eslint . --fix`) in CI (mobile
  mirrors worker; impl-p1's "check-only" report was inaccurate, caught by review-p1's tree inspection). So there is
  no half-state: **Phase 8** converts all types (mobile too) to check-only uniformly. Supersedes the earlier
  "mirror worker `--fix`" instruction.
- **Account-gated verification — RESOLVED 2026-07-07 (user):** deferred to **Phase 9** (post-plan, user-run with
  manual setup). Includes the EAS Submit free-tier allowance question (was a Phase 3 open item).
- **OpenAPI client (4.1) — RESOLVED 2026-07-07 (user): Path B.** §5.8 locked BOTH react-query AND `calls:`, but the
  shared `openapi-toolkit` hardcoded `fetch` for `calls` edges (no react-query mode) — a locked-design contradiction.
  Chosen: **extend `openapi-toolkit`** with a per-component client-mode option; mobile's `calls:` edge emits orval
  **react-query**, frontend/worker keep **fetch** (unchanged). Exposes an existing orval capability via the toolkit
  wrapper. design.md §5.8 amended; `packages/openapi-toolkit` added to Facets Affected.
- `expo-doctor` acceptance gating: capability-gate vs documented exemption (decide in Phase 6.7)

### PR + CI (2026-07-08)

- **PR [#52](https://github.com/galanov-and-co/gco-devkit/pull/52)** opened (9 commits). Local gates all green
  (create-gco-app 270, openapi-toolkit, gco-doctor 32, renovate-validator, mobile acceptance T1/T2/T3).
- **CI (`ci.yml` Build & Test) is chronically RED for ALL PRs — pre-existing, not this work.** Confirmed: every
  recent `pull_request`-triggered run is `failure`, incl. the last real PR (`fix/post-stabilization-backlog`) which
  merged anyway (#51). Two causes, both in files this branch never touched: (1) `cli.e2e` `ERR_PNPM_FETCH_401` — the
  test installs `@galanov-and-co/*` from GitHub Packages and expects `NODE_AUTH_TOKEN`, but `ci.yml`'s test step sets
  none (deterministic; recurred on re-run); (2) `add.integration` go tests time out at the 5000ms default under CI
  runner load. The team evidently merges on local verification + the acceptance suite, not this check.
- **Follow-up candidates (out of this PR's scope, devkit-wide):** fix the chronic PR CI (wire `NODE_AUTH_TOKEN` for
  the e2e install + raise integration timeout / reduce parallelism); widen the shared `test-filename-pattern`
  DEFAULT_PATTERN to include `tsx`/`jsx` (Phase 2); the pre-existing renovate `customManagers`
  `fileMatch`→`managerFilePatterns` deprecation (Phase 4).

### Full docker acceptance verification (2026-07-08)

User enabled docker locally; ran the FULL acceptance suite (all tiers, docker-backed) — 476 pass / **6 fail** / 2 skip
(~86 min). Only 2 skips (vs ~121 without docker) → the docker-gated tiers genuinely ran. The run caught **3 real
regressions this work introduced** that every docker-less check (incl. the chronically-red CI) missed — now fixed +
review-APPROVED + re-verified (docker `t3-root-checks`+`t3-ci-execution` 52/52):
- **openapi:codegen:check false drift** (`mobile→go-api` react-query): the *check* generated into `os.tmpdir()` (no
  `node_modules` on the resolution path) → orval emitted a version-fallback client → false drift on the version-
  sensitive go-api health op. Fixed `openapi-toolkit` to generate the check under the caller (+ orphan-sweep).
- **gco-doctor acceptance customize gap:** the `t3-root-checks` positive-half helper didn't customize mobile
  placeholders/assets → doctor correctly flagged them. Fixed the helper (rule untouched).
- **semgrep (GHA-security):** 3 mobile-authored findings — `run-shell-injection` ×2 in `deploy.yml` (→ `env:` +
  quoted `"$VAR"`), `gha-curl-pipe-shell` in `e2e-android.yml` (→ scoped `# nosemgrep`, Maestro's only installer).
- **`secrets-inherit` (pre-existing, devkit-wide, ~5 in frontend/shared workflows) — user decision: suppress just
  that rule** via `--exclude-rule` on the scaffolded `scan:semgrep` (keeps all other GHA rules active).
- **2 remaining failures are pre-existing, NOT this work → backlogged:** frontend `format:check` prettier violation
  (`performance-budgets-parser.ts`); e2e live-smoke `docker compose up` `d1-migrate-audit` exit 1.

### Phase 4 implementation findings (recorded 2026-07-07)

- **4.2 audit — no code change needed:** `updateRootPackageJson` correctly gates on worker/go; `afterAddComponent`
  already re-renders `renderOpenapiPackage` over the full project when `hasComponentType.worker||go` (so adding
  mobile to a worker/go project re-renders `config.yaml` once 4.1 teaches `config.yaml.eta` to render mobile's edge).
  Mobile-only emits no openapi package (asserted, green).
- **Renovate freeze (4.3) scoped by `matchDepTypes: ["pnpm.catalog.mobile"]`** (Renovate names named-catalog deps
  `pnpm.catalog.<name>`), so the frontend's default-catalog `react` is untouched. Froze **all** update types (not
  majors-only as the plan table said) because react-native/other 0.x pins treat a semver **minor** as breaking —
  a more-correct freeze; declines §5.15's optional patch-allowance. Devkit override (4.4) re-enables + groups
  `pnpm.catalog.mobile` into one `expo-sdk` PR scoped to the template catalog file. `renovate-config-validator`
  passes on both.
- **Semgrep (4.5):** added `mobile` to all 3 `frontend||worker` path spots + `.semgrepignore` mobile section
  (committed paths only). **Also fixed a pre-existing scan-paths bug** in the same file (last component path
  concatenated onto `packages/` with no separator → dropped real `packages/` coverage) — present for
  worker/frontend before mobile; no test pinned the string.
- **4.6:** `@tanstack/react-query` added to the **default** catalog (pure-JS, not SDK-locked); orval already present.
  `compliance:licenses` covers mobile via the root `-r --if-present` aggregate.
- **Fresh-Expo-pin vs `minimumReleaseAge: 10080` (7-day) maturity gate** (Phase 1 finding): a scaffold run within
  ~7 days of an Expo SDK bump fails `pnpm install` (`ERR_PNPM_NO_MATURE_MATCHING_VERSION`). Transient, not a
  template defect (real catalog pins age before a create-gco-app release ships). Watch in Phase 6 acceptance CI —
  a freshly-bumped `expo-sdk` Renovate PR (Phase 4.4) can hit this; decide whether the mobile Expo catalog is
  excluded from the maturity gate or the acceptance CI tolerates it.

### Phase 1 implementation findings (recorded 2026-07-06)

- **1.5 silent-gate audit — DECIDED: `mobile` stays components-array-driven; does NOT join `hasComponentType`.**
  Every `hasComponentType` consumer reads only `.worker || .go` (OpenAPI-package gating); nothing reads `.frontend`
  and nothing would read `.mobile` (mobile owns no OpenAPI spec — consumer-only via `calls:`, Phase 4), so adding it
  would be dead state. Mobile is correctly handled through the components array: workspace join via `type !== 'go'`;
  compose exclusion via the `type === 'frontend'` filter (compose opt-out §5.17). All audited surfaces confirmed
  correct with mobile absent from the literal: `add.ts:46/365/513/593/711`, `create.ts:184/226/230/252/271/459`,
  `workflows.ts:93`, `lefthook.ts:165/235`, `update-root-package-json.ts`, and the `.eta` reads
  (`frontend/Dockerfile:21`, `worker/ci.yml:2`, `root/package.json:6,42`, `pnpm-workspace.yaml:2` mobile-INCLUDED,
  `compose.yaml:19` mobile-EXCLUDED). Semgrep/OSV (`frontend||worker`) and openapi `.eta`s correctly untouched —
  those are Phase 4.5 / Phase 4.
- **App-identity reconciliation §5.9 vs §6.7 — RESOLVED 2026-07-06:** bundle ID / Android package =
  `co.galanov.<projectName>.<componentName>` (fixed `co.galanov` reverse-DNS root + sanitized project + component;
  `com.` not required). design.md §5.9 amended. Template fix (`com.<org>…` → `co.galanov.<project>.<component>`) +
  test-assertion update batched into the Phase 1 review-fix cycle for impl-p1.
- **`src/modules/.gitkeep` not shipped** (plan 1.6 literal): the component scaffolder skips `.gitkeep`
  (`component.ts:93`), same as worker/go; the modulith dir materializes on first `add module`. Intentional divergence.
- **`@sentry/react-native` pinned in catalog but NOT in mobile `package.json`** — Sentry wiring is Phase 3.6; adding
  it now would be an unused dep. Catalog pin staged for Phase 3.
- **ESLint composition refined past the spike snippet:** stripping only the `import`/`@typescript-eslint` plugin
  *keys* from expo left orphaned `import/*` *rule* references on non-TS config files → must strip the matching rule
  entries too (shared config = sole registrant of plugin AND rules), plus a `baseJsConfig` block scoping root JS
  config files to Node globals. Verified clean under ESLint 9.39.4. Consistent with design §5.2 intent.

### Phase 2 implementation findings (recorded 2026-07-06)

- **`local/module-boundary` was registered-but-dead after Phase 1** (plugin registered, no severity, test-scoped
  only). Phase 2 enabled it on `src/**` (frontend pattern); verified it fires on a deep cross-module import and is
  inert at zero modules. (Phase 1 gap closed within Phase 2 scope — no rework needed.)
- **`local/test-filename-pattern` DEFAULT_PATTERN excludes `.tsx`** (`…\.test\.(ts|js)$`), but §5.3 mandates
  `*.unit.test.tsx` for RN component tests. Fixed **mobile-scoped** via the rule's supported `pattern` option
  (`…\.test\.(ts|tsx)$`) — NO shared package touched; still rejects bad names. → **Step-6 Suggestion to triage:**
  widen the shared rule default (`packages/eslint-rules/src/plugin/rules/test-filename-pattern.ts:12`) to include
  `tsx`/`jsx` devkit-wide so any React component type gets it for free.
- **MSW `msw/native` under jest-expo + pnpm** needed a `transform` for `.mjs` (`babel-jest`) AND jest-expo's default
  `transformIgnorePatterns` (incl. the `.pnpm` entry) EXTENDED with the MSW ESM dep set. Pre-solved sharp edge now
  baked into `jest.config.base.cjs`.
- **Coverage-scope nuance (plan 2.2 vs §5.3):** the theme unit test runs but `src/theme/**` is OUTSIDE §5.3's
  coverage scope (`modules`+`utils`), so it isn't gated; `src/utils/env.ts` is the gated logic (hits 100/100/100/100).
  Intentional per §5.3 scoping.
- **Test typing:** mobile `tsconfig.json` needs `types: ["jest","node"]` (Expo base disables `@types/*`
  auto-inclusion; Phase 1 shipped no tests to reveal it) + `@types/node` devDep. React/JSX still resolve via imports
  + `expo/types`.

### Phase 1.1 Spike Findings (recorded 2026-07-05)

Throwaway empirical spike (scratch space, nothing under the repo touched). Current stable **Expo SDK 57.0.2**.
All four toolchain claims exercised end-to-end (real `tsc --showConfig`/`tsc --noEmit`, `eslint`, `expo export`
bundle, `jest-expo` test). Full report retained by orchestrator.

**Confirmed (proceed as designed, with authoring notes):**

- **§5.1 tsconfig extends order — CONFIRMED.** `["@galanov-and-co/config-typescript/base.json", "expo/tsconfig.base"]`
  merges exactly as designed: Expo wins the 3 conflict keys (`target`→esnext, `module`→preserve, `lib`→[dom,esnext]) +
  `jsx`/`customConditions`; all devkit strict flags pass through and bite; `verbatimModuleSyntax` compatible with
  `module:preserve`+`moduleResolution:bundler`. Wrong order loses the DOM lib (proven). Authoring deltas (not
  contradictions): template must use `import type` to satisfy `verbatimModuleSyntax`; ship an ambient `css.d.ts`
  (`declare module '*.css'` / `'*.module.css'`); wire `@types/jest` into a test-scoped tsconfig `types`; `.expo/types`
  is generated on `expo start` (not `expo export`), so `include` globs match nothing until first dev run (harmless).
- **§5.17 Metro pnpm resolution — CONFIRMED.** `expo export` bundled 1509 modules through pnpm store symlinks with
  only `watchFolders=[monorepoRoot]` + `resolver.nodeModulesPaths=[app, monorepoRoot]` on `expo/metro-config`.
- **§5.3 jest-expo — CONFIRMED, with a required pin.** `preset:'jest-expo'` (jest **29** ecosystem) + RNTL render test
  passes. **Delta:** must pin `@testing-library/react-native@^13.3.3` — v14 silently no-ops (`render()` returns `{}`,
  peers on a test-renderer jest-expo 57 doesn't provide). Don't reference RNTL's removed `/extend-expect` subpath.

**Catalog pins to use (§1.2):** expo 57.0.2 · react 19.2.3 · react-dom 19.2.3 · react-native 0.86.0 ·
typescript 6.0.3 · eslint-config-expo 57.0.0 · jest-expo 57.0.1 · jest 29.7.x · @types/jest ^29 ·
@testing-library/react-native **13.3.3** · react-test-renderer 19.2.3 · eslint-plugin-jsx-a11y 6.10.2 ·
babel-preset-expo 57.0.1. Shared devkit pins (typescript-eslint 8.62.1, eslint-plugin-import 2.32.0,
eslint-config-prettier 10.1.x, promise 7.3.x, globals 17.7.x) compose fine — **under ESLint 9** (see below).

**✅ RESOLVED 2026-07-06 — user decided: pin ESLint 9 for mobile + amend design.md §5.2/§7 (both done):**

- **§5.2 ESLint composition — DELTA + LOCKED-DESIGN CONTRADICTION.** The designed composition
  (`eslint-config-expo/flat` first, then shared `createTsConfig`/`createTestConfig`/`prettierConfig` + eslint-rules +
  jsx-a11y) *does* work, but only after two corrections the design's §5.2 rationale did not anticipate:
  1. **`Cannot redefine plugin` fires even with confirmed single physical copies.** §5.2's stated mechanism
     ("range-compatible catalog versions → pnpm dedupes → single instance → safe") is empirically **false**: expo's
     plugin objects are different *module identities* than the shared config's ESM-default imports. Fix: strip
     `import` + `@typescript-eslint` from expo's config objects and let the shared strict config own those namespaces.
  2. **eslint-config-expo@57 is incompatible with ESLint 10 — the monorepo's version (lockfile 10.3.0).** Its bundled
     `eslint-plugin-react@7.37.5` + `eslint-plugin-import@2.32` call removed ESLint-10 sourceCode APIs
     (`getFilename is not a function`) — the same class the devkit already documents when it disables `import/order`.
     Composition only loads/runs on **ESLint 9** (verified on 9.39.4: type-aware `no-floating-promises` fires,
     `local/test-filename-pattern` fires). **Implication:** the mobile package must pin **ESLint 9** and diverge from
     the monorepo's ESLint 10 (pnpm carries both), OR the initiative waits on an upstream eslint-config-expo release.
     This is a new deviation not in design §5.2/§7 → escalated before touching design.md.

## References

- [Design doc](./design.md) — approved foundation, decisions locked 2026-07-05
- [Observability strategy](../20260705-observability-strategy/strategy.md)
- [update-acceptance-suite prompt](../../prompts/update-acceptance-suite.md)
- [Plan format spec](../../../gco/how-to/ai/plan.md)
- [Documentation rules](../../../gco/rules/documentation.md)
