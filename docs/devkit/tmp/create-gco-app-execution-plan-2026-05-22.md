# create-gco-app Remediation — Consolidated Execution Plan

**Date:** 2026-05-22

**Supersedes (for execution):** `create-gco-app-ci-local-parity-inventory-2026-05-22.md`
and `create-gco-app-full-parity-audit-2026-05-22.md`. Those remain the reference for *how*
each decision was reached and the per-finding evidence; this doc is the single *what /
where / order* to implement. All decisions are locked — this is execution, not triage.

---

## 1. Scope

One backlog, three workstreams:

- **Parity audit — `F1–F19`** — correctness bugs in scaffolded output found by
  re-auditing every `--components` shape against the legacy template. A fresh full-stack
  scaffold currently cannot complete `pnpm stack:up` + e2e. *5 Critical, 7 High, 4
  Medium, 3 Low.*
- **CI ↔ local check parity — `D1–D11`** — make every scaffolded check runnable and
  auto-invoked both in CI and locally; fix one confirmed-broken CI job.
- **Test category — Part 2** — a scaffold-and-execute harness that makes all of the
  above regression-proof.

`F#` / `D#` IDs are preserved from the source docs for traceability.

## 2. Governing principle (D1)

> **Every check must be automatically invoked in at least one place — CI *or* a git
> hook.** CI-only is acceptable when intrinsic (e.g. needs a deployed app). A check that
> runs *nowhere* automatically is a defect. `quality:local` is intentionally a curated
> fast subset — absence from it is not a gap. Parity = the *same* command, ideally a
> single script, invoked wherever the check runs.

## 3. Change surfaces & blast radius

| Surface | Path | Affects |
|---|---|---|
| Scaffolder templates / logic | `tools/create-gco-app/{templates,src}/**` | **Newly** scaffolded projects only |
| Reusable workflows | `.github/workflows/common/**` (repo root) | **All existing** projects pinned `@v1`, the moment the `v1` tag moves |

Both live in `gco-devkit`, but reusable-workflow edits have wide blast radius — verify,
then re-tag `v1` deliberately. Items touching reusable workflows are flagged
**[reusable-wf]**.

## 4. Recommended sequencing

| Batch | Items | Rationale |
|---|---|---|
| **A — Quick wins** | D10, D11, F7, F10, F12, F16, F19 | Isolated one-file template edits, no dependencies. |
| **B — Bootable stack** | F1, F2, F3, F4, F5, F18 | Critical cluster; until done a full-stack scaffold can't `stack:up`. F18 after F1. |
| **C — e2e** | F6, F17, D6 | F6 needs F3's routing decision; F17 offsets follow F5. |
| **D — Frontend** | F8, F9 | F9 is **[reusable-wf]**. |
| **E — OpenAPI** | D4, F11 | D4 fixes the broken openapi CI job; F11 re-aligns worker codegen. |
| **F — Frontend CI workflow** | D2, D3, F13 | **All three touch `common/frontend/ci.yml`** — do in one pass. |
| **G — CI generation & scanning** | D5, D9, F14 | D5/D9 **[reusable-wf]**. |
| **H — Lefthook** | D7, D8 | Both touch `lefthook.ts`. |
| **I — Multi-instance** | F15 | Discoverability notice. |
| **J — Test category** | Part 2 | Last — validates batches A–I. |

---

## 5. Work items

### 5.1 Local dev stack — fresh scaffold must `stack:up` + e2e

- [ ] **F1 — Critical · [reusable surfaces]** — D1 migrations never reach the worker
  (`d1-migrate` writes miniflare state off-volume; worker reads a different subpath).
  **Do:** add a `--persist-to` / `D1_PERSIST_DIR` option to `d1-migrate`; standardize one
  persist path shared by the D1 migrate service and every worker bound to that D1. Key
  the path **by the D1, not the worker** — worker-private state (KV/R2/secrets) may stay
  per-worker, but D1 state must live where every bound worker reads it; reconcile with
  the per-worker `wrangler-state` subpath from prior fix #19.
  **Files:** `tools/d1-migrate/src/cli.ts`; `templates/databases/d1/Dockerfile.eta`;
  `src/scaffold/project-files/compose.ts` (`buildD1MigrateService`, `buildWorkerService`);
  `templates/components/worker/Dockerfile.eta`.

- [ ] **F2 — Critical** — Go service hard-requires `DB_*` / `AUTH_*` env that compose
  never injects.
  **Do:** promote `config.go` → `config.go.eta`.
  *DB half:* gate the `DB_*` `required` tags (and `database.Connect`, the health DB
  checker, the `config_test` DB cases) on a bound postgres — a stateless go service must
  compile and boot with no DB.
  *Auth half — full removal* (placeholder, never wired): (1) delete
  `pkg/httputil/auth.go` entirely (`Claims`, `AuthMiddleware`, `ClaimsFromContext`,
  `extractBearer`, `claimsContextKey`, `contextKey`); (2) delete
  `pkg/httputil/auth_test.go.eta`; (3) remove the `Auth AuthConfig` field + the
  `AuthConfig` struct from `config.go`; (4) drop the four `AUTH_*` `t.Setenv` lines and
  the `AUTH_*` keys from `config_test.go.eta`'s required-vars list; (5) no `go.mod` change
  (auth.go is stdlib-only), no `cmd/main.go.eta` change (`AuthMiddleware` was never in the
  chain). Leave `openapi_validator.go.eta`'s `NoopAuthenticationFunc` (unrelated).
  **Files:** `templates/components/go/pkg/config/config.go(.eta)`,
  `pkg/config/config_test.go.eta`, `pkg/httputil/auth.go`, `pkg/httputil/auth_test.go.eta`,
  `cmd/main.go.eta` (conditional DB wiring).

- [ ] **F3 — Critical** — worker + go sharing a name emit two Traefik routers with the
  identical `PathPrefix` rule.
  **Do:** type-prefixed routing — workers route under `/edge`, go services under `/api`,
  in both Traefik (local) and Cloudflare (production). Within a type, instances
  disambiguate by `/<name>`: `PathPrefix(/edge/<name>)`, `PathPrefix(/api/<name>)`. The
  `/edge` vs `/api` split removes worker+go same-name collisions — no validation change.
  Frontends keep `PathPrefix(/<name>)`.
  **Files:** `src/scaffold/project-files/compose.ts` (`buildWorkerService`,
  `buildBackendService`); `templates/components/worker/wrangler.toml.eta` (CF `routes`).
  **Blocks:** F6.

- [ ] **F4 — Critical** — frontend `Dockerfile` `COPY packages/` is ungated; build fails
  when no worker/go is present.
  **Do:** gate `COPY packages/ ./packages/` on
  `it.hasComponentType.worker || it.hasComponentType.go`.
  **Files:** `templates/components/frontend/Dockerfile.eta`.

- [ ] **F5 — High** — multi-postgres host ports both default to `5432`; bare
  `docker compose up` collides.
  **Do:** pass the DB index into `ensurePostgresServiceFor` and emit a per-DB default
  host-port offset (`5432`, `5433`, …).
  **Files:** `src/scaffold/project-files/compose.ts`.
  **Pairs with:** F17.

- [ ] **F18 — Low** — worker `dev` script and Dockerfile `CMD` disagree on `--persist-to`.
  **Do:** update the worker `dev` script's `--persist-to` to the path standardized in F1.
  **Files:** `templates/components/worker/package.json.eta`.
  **Depends:** F1.

### 5.2 e2e smoke test & e2e CI

- [ ] **F6 — Critical** — smoke test hardcodes legacy route prefixes `/edge/health`,
  `/api/health`, `/`.
  **Do:** interpolate each probe per F3's routing — worker
  `request.get('/edge/<%= worker.name %>/health')`, go
  `request.get('/api/<%= backend.name %>/health')`, frontend
  `page.goto('/<%= frontend.name %>')`.
  **Files:** `templates/root/e2e/smoke.e2e.test.ts.eta`.
  **Depends:** F3.

- [ ] **F7 — Medium** — `test:e2e:smoke` matches zero tests; no `@smoke` tag exists.
  **Do:** append ` @smoke` to each test title in `smoke.e2e.test.ts.eta`.
  **Files:** `templates/root/e2e/smoke.e2e.test.ts.eta`.

- [ ] **D6 — Medium · [reusable-wf]** — e2e package's lint/format/typecheck run nowhere
  automatically (only manual `quality:local`).
  **Do:** add a lint/format/typecheck step (or small job) for the `e2e/` package to the
  reusable e2e CI workflow.
  **Files:** `.github/workflows/common/e2e/ci.yml`.

### 5.3 Frontend rendering & deploy

- [ ] **F8 — High** — `BaseLayout.astro` and OG helpers emit root-absolute asset paths
  that ignore Astro `base`.
  **Do:** prefix every static asset path in `BaseLayout.astro.eta`, `getOGImagePath` and
  canonical URLs with `import.meta.env.BASE_URL`. (Also sanity-check `robots.txt.eta`'s
  absolute `Sitemap:` URL.)
  **Files:** `templates/components/frontend/src/layouts/BaseLayout.astro.eta`,
  `templates/components/frontend/src/utils/seo.ts`.

- [ ] **F9 — High · [reusable-wf]** — Static-Pages deploy points at `dist/`, but Astro
  builds into `dist/<name>/`.
  **Do:** add a `build-output-dir` input (default `dist/<name>`) to the scaffold's
  frontend deploy templates **and** the reusable
  `common/frontend/deploy-{staging,production}.yml`.
  **Files:** `templates/.github/workflows/frontend/deploy-staging.yml.eta`,
  `…/deploy-production.yml.eta`; `.github/workflows/common/frontend/deploy-staging.yml`,
  `…/deploy-production.yml`.

- [ ] **F10 — Low** — worker/frontend `package.json` `version: 0.0.1` disagrees with the
  release-please manifest seed `0.0.0`.
  **Do:** set worker and frontend `package.json.eta` `version` to `0.0.0`.
  **Files:** `templates/components/worker/package.json.eta`,
  `templates/components/frontend/package.json.eta`.

### 5.4 OpenAPI

- [ ] **D4 — High** — openapi CI `quality` job is **broken**: it runs `pnpm run
  format:check` / `build:check` in `packages/openapi`, which is scaffolded with no
  `package.json`. `openapi-manifest-check` also has no local path.
  **Do:** scaffold `packages/openapi/package.json` wiring the
  `@galanov-and-co/openapi-toolkit` bins — `openapi-build` → `build` / `build:check`,
  prettier → `format:check` / `format:write`. Add an `openapi:manifest:check` script
  invoked by both CI and local.
  **Files:** `templates/root/packages/openapi/package.json.eta` (new); root
  `package.json.eta`; verify `.github/workflows/common/openapi/ci.yml`.

- [ ] **F11 — High** — worker OpenAPI codegen is internally inconsistent:
  `orval.config.ts` was parameterized on `componentName` but the `.mjs` wrapper still
  hardcodes `edge`.
  **Do:** revert `orval.config.ts` to the OpenAPI *surface* name — read `dist/edge.yaml`,
  emit `edge.*`. Specs are per-surface, not per-worker; all workers implement the edge
  surface and share it. Re-aligns with `orval-codegen.mjs` and the stubs.
  **Files:** `templates/components/worker/orval.config.ts.eta`.

### 5.5 Security scanning parity

- [ ] **D5 — Medium · [reusable-wf]** — `semgrep` and `osv-scan` run only in CI; no local
  path; scan logic lives in workflow YAML.
  **Do:** add Docker-pinned wrapper scripts `scan:semgrep` and `scan:osv` (single source
  of truth, pinned images so tool versions match CI ↔ local). Refactor the reusable
  workflows to call the scripts; keep only CI-side presentation (summaries, PR comments,
  artifacts) in YAML.
  **Files:** `templates/root/package.json.eta`; `.github/workflows/common/semgrep.yml`,
  `.github/workflows/common/osv-scan.yml`.

- [ ] **D11 — Low** — the osv caller passes `config-path: osv-scanner.toml`; a missing
  file errors.
  **Do:** scaffold a minimal, commented `osv-scanner.toml` (home for `[[IgnoredVulns]]`);
  the same file feeds the D5 `scan:osv` script.
  **Files:** `templates/root/osv-scanner.toml` (new).

### 5.6 Frontend CI workflow — shared file, do in one pass

All three edit `.github/workflows/common/frontend/ci.yml`.

- [ ] **D2 — Medium · [reusable-wf]** — remove `lint:react`. `lint:code` (`eslint .`)
  already applies the React / `jsx-a11y` / `react-hooks` rule block to every `.jsx/.tsx`
  via flat-config `files` globs — `lint:react` is a strict subset.
  **Do:** delete the `lint:react` script and its CI step.
  **Files:** `templates/components/frontend/package.json.eta`;
  `.github/workflows/common/frontend/ci.yml`.

- [ ] **D3 — Medium · [reusable-wf]** — containerize VRT for environment parity.
  **Do:** run `vrt:check` + `vrt:update` inside a version-pinned
  `mcr.microsoft.com/playwright:vX.Y` image, locally and in CI → one `-linux` baseline
  set, identical rendering. Set `updateSnapshots: 'none'` in `playwright.vrt.config.ts`
  so a missing baseline hard-fails; `vrt:update` keeps `--update-snapshots` as the only
  writer.
  **Files:** `templates/components/frontend/playwright.vrt.config.ts`;
  `templates/components/frontend/package.json.eta` (vrt scripts);
  `.github/workflows/common/frontend/ci.yml`;
  `.github/workflows/common/frontend/generate-vrt-baselines.yml`.

- [ ] **F13 — High · [reusable-wf]** — multi-frontend CI runs collide inside the shared
  reusable workflow (internal `concurrency.group` has no per-component segment; artifact
  names are fixed strings).
  **Do:** parameterize the reusable workflow so its internal `concurrency.group` and
  every artifact name carry an `inputs.frontend-path`-derived suffix.
  **Files:** `.github/workflows/common/frontend/ci.yml`.

### 5.7 CI workflow generation

- [ ] **D9 — Medium · [reusable-wf]** — D1 `build` (`tsc`) and `db:check`
  (`drizzle-kit check` — migration-folder integrity, offline) run nowhere automatically;
  `build` output is also a hard dependency of worker typechecks.
  **Do:** add a d1 CI workflow emitted per d1 component, running `pnpm build` +
  `pnpm db:check`.
  **Files:** `templates/.github/workflows/d1/ci.yml.eta` (new);
  `.github/workflows/common/d1/ci.yml` (new);
  `src/scaffold/project-files/workflows.ts` (emit d1 workflows).

- [ ] **D10 — Low** — `gco-doctor.yml.eta` pins the reusable workflow `@main`; all other
  thin callers pin `@v1`.
  **Do:** change `uses: …@main` → `@v1`.
  **Files:** `templates/.github/workflows/common/gco-doctor.yml.eta`.

- [ ] **F14 — Medium** — `worker-deploy.yml` accepts any worker via `service-path` but
  bakes in the first D1's migrations path.
  **Do:** make `migrations-path` / `database-name` operator-selected `workflow_dispatch`
  inputs, mirroring `service-path`; keep the single shared deploy workflow.
  **Files:** `templates/.github/workflows/worker/deploy.yml.eta`.

### 5.8 Lefthook & local enforcement

- [ ] **D7 — Medium** — per-component hooks are duplicated in `lefthook.yml.eta` *and*
  `lefthook.ts`, so `create`-time and `add`-time components can drift.
  **Do:** make `lefthook.ts` (`updateLefthook`) the sole source of all per-component +
  project-wide hooks; shrink `lefthook.yml.eta` to the static skeleton (empty
  `pre-commit`, `pre-push: gco-doctor`, `commit-msg: commitlint`).
  **Files:** `templates/root/lefthook.yml.eta`;
  `src/scaffold/project-files/lefthook.ts`.

- [ ] **D8 — Medium** — Go has no local hook enforcement.
  **Do:** in `updateLefthook`, add per Go component a pre-push hook running
  `make quality`, gated by glob `<comp.path>/**/*.go`.
  **Files:** `src/scaffold/project-files/lefthook.ts`.
  **Pairs with:** D7 (same file).

### 5.9 Multi-instance consistency

- [ ] **F15 — High** — a multi-postgres go service is left intentionally unbound
  (Phase-1 "no auto-pick on ambiguity") with no signal to the user.
  **Do:** emit a post-scaffold notice (CLI output + a line in the generated `README.md`)
  when a worker/go component is left unbound by an ambiguous DB spec, naming
  `add binding <component> <db>`.
  **Files:** `src/add.ts` / `src/create.ts` (post-scaffold notice path);
  README template.

- [ ] **F16 — Medium** — `multi-go` second service's `Makefile` `DB_URL` is hardcoded to
  `…/api`.
  **Do:** interpolate `DB_URL` on the bound postgres DB name when one exists (parallel to
  compose `postgresDevUrl`), falling back to `componentName`.
  **Files:** `templates/components/go/Makefile.eta`.

### 5.10 Residual template drift

- [ ] **F12 — High** — `health.integration.test.ts` emits an unused
  `createMockDbBinding()` for workers with no bound D1 → `eslint . --fix` fails on first
  run (it can't delete an unused declaration).
  **Do:** move the `function createMockDbBinding()` block inside the
  `<% if (dbs.length > 0) %>` branch.
  **Files:** `templates/components/worker/tests/health.integration.test.ts.eta`.

- [ ] **F17 — Medium** — `.env.example` documents a dead singular `HOST_POSTGRES_PORT`
  and a non-existent `utils/start-stack.ts`.
  **Do:** render `.env.example` as `.eta` — emit one `# HOST_POSTGRES_<NAME>_PORT=<offset>`
  per postgres DB (offsets matching F5) and fix the dead `utils/start-stack.ts` reference.
  **Files:** `templates/root/.env.example` → `.env.example.eta`.
  **Depends:** F5.

- [ ] **F19 — Low** — worker template stale references: a vitest comment naming a
  non-scaffolded test, a `.prettierignore` path from the old codegen model, and an
  ungated `drizzle-orm` devDep on no-D1 workers.
  **Do:** fix the `vitest.unit.config.ts` comment and the `.prettierignore` path; gate
  `drizzle-orm` on `componentDatabases.length > 0`.
  **Files:** `templates/components/worker/vitest.unit.config.ts`,
  `templates/components/worker/.prettierignore`,
  `templates/components/worker/package.json.eta`.

---

## 6. Part 2 — scaffold-and-execute test category

The fixes above close today's gaps; nothing *keeps* them closed. The scaffolder's
existing tests (`*.integration.test.ts`, `snapshot.test.ts`, `cli.e2e.test.ts`) only
assert generated **file content** — they never **execute** a scaffolded app's checks (lone
exception: one frontend-only `tsc --noEmit`). A template can emit a check that is
well-formed yet broken, no-ops, or silently skips — the F1/F2/F6/F7/F12 class that static
audit cannot catch.

Add a new test category in `tools/create-gco-app` — `*.acceptance.test.ts`, its own
vitest project, `pnpm test:acceptance` — driven by the 13-scenario matrix (§9).

> **A check counts as "verified" only when it has all three: a positive test, a negative
> test, and a no-op ("did real work") assertion.** Positive-only testing is exactly what
> produced today's false confidence — it must not be repeated here.

### 6.1 Three-phase model

Every acceptance test asserts **all three** phases:

- **Phase 1 — Generate.** Invoke the scaffolder programmatically (`createProject()` /
  `addComponent()`) into an isolated per-scenario temp dir; `useLocalDeps` links the
  current devkit checkout (test *this* code, not published packages). Any failure =
  **generation bug**.
- **Phase 2 — Positive pass.** Run the scaffolded app's checks against clean output;
  assert each exits 0 **and** did real work (§6.4). Failure = **template/check bug**.
- **Phase 3 — Negative pass.** For each check, apply one known-violation mutation to a
  fresh copy of the scaffold, run only the owning check, assert non-zero exit, discard the
  copy. Failure = **a check that does not catch what it claims to** — the core
  anti-false-confidence guarantee.

### 6.2 Tiers (cost gating)

A tier governs how much of Phases 2–3 runs; orthogonal to the phases. Every tier runs
Phase 1.

- **T1 — structural** (seconds, no install): no dangling file refs; `docker compose
  config` parses with expected service keys; the §2 governing-rule check (§6.6); lefthook
  glob sanity (§6.5).
- **T2 — install + typecheck** (minutes): `pnpm install` → `tsc --noEmit` across **all**
  workspaces (frontend, worker, e2e, d1) + `go build ./...` + d1 `build` + `db:check`;
  Phase 3 for the typecheck/build checks.
- **T3 — full execution** (slow; needs Go + Docker + browsers): Phases 2 & 3 for **every**
  remaining check — `quality:local`, `make quality`, lefthook hooks, test suites, scan
  tools, the extracted CI commands (§6.6).

Build T1 + T2 first; T3 nightly and sharded across scenarios.

### 6.3 Per-check coverage table

| Check | Positive (run + no-op assert) | Negative fixture | Tier |
|---|---|---|---|
| `deps:overrides:check` | runs; exit 0 | add a stale `pnpm.overrides` entry | T3 |
| `openapi:codegen:check` (root) | generated artifacts non-empty | edit a generated consumer artifact | T3 |
| `openapi-manifest-check` | runs | add a worker route absent from `config.yaml` | T3 |
| `gco-doctor` | runs | structural — errors pre-placeholder, passes post | T1/T3 |
| `semgrep` | scans; `scan-paths` non-empty | inject `eval(userInput)` (ERROR pattern) | T3 |
| `osv-scan` | scans | positive + no-op only (no clean negative) | T3/CI |
| `commitlint` | conventional msg → 0 | non-conventional message → non-zero | T3 |
| `docker compose config` | parses; expected service keys present | — (T1 structural) | T1 |
| FE `build` (astro) | builds; `dist/` non-empty | build-breaking import | T3 |
| FE `format:check` | runs | mis-indented file | T3 |
| FE `lint:css`/`lint:code`/`lint:astro` | runs; files-linted > 0 | matching linter rule violation | T3 |
| FE/worker/e2e/d1 `lint:tsc` / `build` (`tsc`) | runs | `const x: string = 1` | T2 |
| FE `test:unit` (+coverage) | runs; tests > 0 | failing test; + coverage-drop fixture | T3 |
| FE `test:integration` | runs; tests > 0 | failing integration test | T3 |
| FE `a11y` | runs vs `dist/` | `<img>` without `alt` | T3 |
| FE `vrt:check` | runs in pinned PW image | change a styled component | T3 |
| FE `seo:check` | runs | break a `<title>` / meta tag | T3 |
| FE `performance:build:budgets` | runs vs `dist/` | bloat a bundle past budget | T3 |
| FE `performance:lighthouse` | runs | positive + no-op only | T3/CI |
| `compliance:licenses` (FE/worker) | runs; packages scanned > 0 | add a GPL-licensed dep | T3 |
| worker `build` (wrangler dry-run) | `dist/index.js` exists | build-breaking import | T3 |
| worker `format:check`/`lint:code` | runs; files > 0 | matching violation | T3 |
| worker `openapi:codegen:check` (`generate-check.mjs`) | generated dir non-empty | edit a generated file to force drift | T3 |
| worker `test:unit` (+coverage) | runs; tests > 0 | failing test; coverage-drop fixture | T3 |
| worker `test:integration` (`--passWithNoTests`) | **assert ≥ 1 test exists** | failing integration test | T3 |
| worker `bundle-size:check` | reported size > 0 | bloat bundle past `MAX_BUNDLE_SIZE_KB` | T3 |
| Go `fmt-check` | `make fmt-check` | unformatted `.go` file | T3 |
| Go `lint` (golangci-lint) | files-linted > 0 | unchecked-error / govet violation | T3 |
| Go `openapi-codegen-check` | `pkg/api` non-empty | stale `pkg/api` vs spec | T3 |
| Go `test-cover` (90% gate) | tests > 0 | failing test; + uncovered exported fn → < 90% | T3 |
| Go `build` (`go build`) | `make build` | syntax error in `cmd/main.go` | T2 |
| d1 `db:check` (`drizzle-kit check`) | runs | corrupt a migration journal | T2 |
| e2e `test:e2e` (smoke, `@smoke`) | stack up; `@smoke` count > 0 | break a probed health endpoint | T3 |
| e2e `format:check`/`lint:*` | runs; files > 0 | matching violation | T2/T3 |
| lefthook hooks (each) | fires + blocks + no-op-safe (§6.5) | violation in a staged file | T1/T3 |

**No clean deterministic negative — positive + no-op only, flagged for review:**
`performance:lighthouse` (threshold/environment sensitive); `osv-scan` (needs the live
OSV DB; a CVE-pinned fixture decays); `gco-doctor` (it *expects* to error on a fresh
scaffold — its negative is the placeholder lifecycle). `performance:psi` is excluded
entirely (intrinsic CI-only, §8).

### 6.4 No-op / "did real work" rule

Every check that can exit 0 while doing nothing must assert it did real work:

- **lint** (`eslint`, `stylelint`, `golangci-lint`) — parse JSON output; files-linted > 0.
- **test runners** (`vitest`, Playwright) — parse JSON reporter; `numTotalTests > 0`. For
  `test:e2e:smoke`, `@smoke`-tagged count > 0 (the F7 bug). Worker `test:integration` runs
  `--passWithNoTests` — assert ≥ 1 integration test exists or the check is meaningless.
- **codegen-check** (worker `generate-check.mjs`, Go `openapi-codegen-check`) — assert the
  generated dir / `pkg/api` is non-empty before the diff (empty-vs-empty is a false pass).
- **`compliance:licenses`** — packages-scanned > 0. **`bundle-size:check`** — size > 0.
- **`semgrep`** — resolved `scan-paths` non-empty; files were scanned.
- **lefthook globs** — each hook's glob matches ≥ 1 file in a representative scaffold
  (catches single-option brace globs / wrong-depth patterns).
- **`docker compose config`** — expected service keys present, not just valid YAML.

### 6.5 Lefthook hook test protocol

T3 tests each hook individually in a real git repo: `git init`, commit a clean baseline,
add a bare local remote for `pre-push`. Then per hook (`<fe>-format/-lint-code/-lint-css/
-lint-tsc/-lint-astro/-test-unit`, `<wk>-*`, `openapi-codegen-check`, `gco-doctor`,
`<fe>-performance-budgets`, `commitlint`):

1. **Fires** — stage a file matching the glob; assert (via `lefthook run --verbose`) it ran.
2. **Blocks** — stage a violating file; assert `git commit` / `git push` exits non-zero.
3. **No-op-safe** — stage a non-matching file → hook skipped, not errored; clean matching
   file → passes.
4. **`stage_fixed`** — for `-format` / `-lint-code` (`--fix`), assert the fixed file is
   re-staged.
5. **`commit-msg`** — `git commit -m "bad message"` → fail; conventional message → pass.

Run the full hook suite on a `create`-built scaffold **and** an `add`-built one — D7 drift
is an add-vs-create-only bug.

### 6.6 CI command extraction & execution

Scaffolded workflows are thin callers — the real `run:` steps live in
`.github/workflows/common/**`. For each generated workflow: parse it → resolve every
`uses: …/common/**@v1` → read the reusable workflow → collect every `run:` step →
classify as infra (`pnpm install`, `actions/*`, tool installs) vs. a project script /
`make` target. **T1** asserts every project-script step maps to a real scaffolded
`package.json` script / `Makefile` target (enforces the §2 rule). **T3** executes each
script-bearing step against the scaffold and asserts it passes. No GitHub Actions runner
needed.

### 6.7 `create` + `add` + scenario coverage

- Phase 1 covers **both** entry points: fresh `create` (all 13 scenarios) **and**
  incremental `add` — start minimal, then `add` each component / database / schema /
  binding type, re-running affected checks after each `add`. Lefthook drift (D7), workflow
  emission, and compose updates are add-path-only bugs.
- One scenario exercises the **real CLI** as a subprocess (not the programmatic API) for
  end-to-end fidelity.
- A **scenario → check matrix** is a required deliverable. Multi-instance scenarios
  (multi-worker, multi-frontend, multi-postgres, multi-schema-d1) must assert
  **per-instance** invocation — e.g. both `worker-api-ci.yml` and `worker-edge-ci.yml`
  exist and each runs its checks; per-DB `db:check`.

### 6.8 Infrastructure, determinism & isolation

- **Capability matrix** — declare each tier's prerequisites (T2: Node/pnpm + Go; T3: +
  Docker incl. Docker-in-Docker for semgrep/osv/d1-migrate/Playwright containers +
  browsers). A missing capability produces a **visible `skip` with reason**, never a
  silent pass.
- **Pinned versions** — semgrep, osv-scanner, and the Playwright image (D3) version-pinned
  so local ↔ CI ↔ test are identical.
- **Lockfile** — decide and document: Phase 1 either generates a `pnpm-lock.yaml`
  (deterministic, `--frozen-lockfile`) or accepts non-frozen install. Dev scaffolds ship
  none (§8).
- **Isolation** — one temp dir per scenario; one fresh copy per Phase-3 mutation; clean
  up on success and failure.

---

## 7. Open decisions

- **Coverage thresholds:** do the frontend / worker vitest configs actually enforce an
  istanbul coverage threshold? If not, `test:unit --coverage` gates nothing and the §6.3
  coverage-drop negative test has nothing to assert — needs a config decision before
  Phase 3 can cover it.
- **T3 budget & infra ownership:** full Go + Docker + browser execution across 13
  scenarios is expensive. Confirm nightly + sharded is acceptable, and which CI runner
  provides Docker-in-Docker for the semgrep / osv / d1-migrate / Playwright containers.
- **Lockfile in Part 2 Phase 1:** generate a `pnpm-lock.yaml` (deterministic,
  `--frozen-lockfile`) or accept non-frozen install (§6.8).
- **`osv-scan` / `performance:lighthouse` negatives:** both depend on external state and
  have no clean deterministic failure fixture (§6.3) — decide whether they get a negative
  test at all or are positive-smoke-only.
- **Self-snapshot codegen limitation:** worker `generate-check.mjs` only catches *drift*,
  never a genuinely wrong spec — accept, or add a golden-file assertion.
- **Deferred — §2 enforcement test:** §6.6's T1 check ("every CI `run:` maps to a
  scaffolded script") already implements most of it; decide whether that closes the
  deferred item or a standalone enforcement test is still wanted.

Resolved this round: the Part 2 generation mechanism (§6.7 — programmatic for all tiers +
one real-CLI subprocess scenario). The parity-audit "Open questions" (routing, Go
statefulness, D1 persistence, cross-repo deploy, unbound discoverability) are all resolved
by F1/F2/F3/F9/F13/F15 above.

---

## 8. Not bugs — intentional differences (do not "fix")

- Dev-scaffold artifacts: no `pnpm-lock.yaml` / `node_modules` (`scaffold:dev` runs
  `install: false`); `pnpm.overrides` `link:` entries; catalog dependency specs.
- `gco-doctor` placeholder-readiness "errors" on a fresh scaffold (D1 IDs, logos,
  `__PLACEHOLDER__` meta) — by design; the pre-push hook blocks `git push` until
  placeholders are replaced.
- `compose.{cloudflare,server}.yaml` → single `compose.yaml`; `cloudflare/`→`edge/`,
  `backend/`→`server/`, flat `frontend/`→`frontend/<name>/`.
- Type-scoped names (`@worker/api`, `<type>-<name>` IDs / compose keys / CI filenames);
  path-based routing; D1/postgres excluded from release-please; Go excluded from the pnpm
  workspace.
- `renovate.*` replaces `dependabot.yml`; per-component `README`/`CHANGELOG` omitted
  (release-please creates them); e2e `page-objects/` + `helpers/` ship unused as a
  scaffold-pattern surface.
- **`performance:psi`** — the one intrinsic CI-only verification check (PSI needs a
  public URL).

---

## 9. Verification

Scenario matrix (re-scaffold sequentially — `scaffold:dev` overwrites
`.scaffolded-dev-app/`): `root-only`, `single-worker`, `worker-plus-d1`, `multi-worker`,
`go-only`, `multi-go`, `frontend-only`, `multi-frontend`, `single-postgres`,
`multi-postgres`, `multi-schema-d1`, `full-stack`.

```bash
cd /Users/agalanov/Code/gco-devkit
pnpm -C tools/gco-doctor build
for spec in "root-only:none" "single-worker:worker:api" \
  "worker-plus-d1:worker:api,d1:main" "multi-worker:worker:api,worker:edge" \
  "go-only:go:api" "multi-go:go:api,go:worker" "frontend-only:frontend:main" \
  "multi-frontend:frontend:main,frontend:admin" "single-postgres:go:api,postgres:main" \
  "multi-postgres:go:api,postgres:main,postgres:analytics" \
  "multi-schema-d1:worker:api,d1:main,d1:audit" \
  "full-stack:frontend:main,worker:api,go:api,d1:main"; do
  slug="${spec%%:*}"; components="${spec#*:}"
  pnpm -C tools/create-gco-app scaffold:dev -- --components "$components"
  rsync -a --delete tools/create-gco-app/.scaffolded-dev-app/ "/tmp/gco-parity-audit/${slug}/"
done
for d in /tmp/gco-parity-audit/*/; do
  ( cd "$d" && node tools/gco-doctor/dist/cli.js )
  docker compose -f "$d/compose.yaml" config >/dev/null && echo "compose OK $d"
done
```

Per-fix spot checks: F1 `grep persist tools/d1-migrate/src/cli.ts`; F2 `grep required …/pkg/config/config.go` + go service has no `environment:`; F3 `grep PathPrefix full-stack/compose.yaml`; F4 `sed -n 19p frontend-only/frontend/main/Dockerfile`; F6 `grep health e2e/smoke.e2e.test.ts`; F11 `grep edge worker/scripts/orval-codegen.mjs`; F5 `grep POSTGRES.*PORT multi-postgres/compose.yaml`. The Part 2 T1/T2 suite is the durable replacement for these once it lands.

---

## Appendix — full check inventory (condensed)

Every check a scaffolded project runs. `CONSISTENT` = same command in CI + locally,
auto-invoked. Only non-`CONSISTENT` rows carry actions.

- **Root aggregates** — `quality:local` (intentional fast subset), `compliance:licenses`,
  `format:*`, `lint:all`, `openapi:codegen:check`, `quality:<go>`, `deps:overrides:check`
  — all `CONSISTENT`.
- **Frontend** — `build`, `format:check`, `lint:css/code/tsc/astro`,
  `test:unit/integration`, `compliance:licenses`, `performance:build:budgets`,
  `performance:lighthouse`, `a11y`, `seo:check` — `CONSISTENT`. `lint:react` → **remove
  (D2)**. `vrt:check` → `CONSISTENT`, env parity → **D3**. `performance:psi` → intrinsic
  CI-only.
- **Worker** — `build`, `format:check`, `lint:code/tsc`, `openapi:codegen:check`,
  `test:unit/integration`, `bundle-size:check`, `compliance:licenses` — all `CONSISTENT`.
- **Go** — `make quality` (`fmt-check`/`lint`/`openapi-codegen-check`/`test-cover`/`build`)
  — `CONSISTENT`; no git hook → **D8**.
- **D1** — `build` (`tsc`), `db:check` (`drizzle-kit check`) — run nowhere automatically
  → **D9**.
- **Postgres** — no verification check defined (migration ops only).
- **e2e** — `test:e2e` `CONSISTENT`; `format:check` / `lint:*` not in CI → **D6**.
- **Cross-component** — `gco-doctor` `CONSISTENT` (pin → **D10**); `openapi:codegen:check`
  `CONSISTENT`; `openapi-manifest-check` + openapi `format:check`/`build:check` → **D4**
  (latter `BROKEN` today); `semgrep`, `osv-scan` → **D5** (+ **D11**).
- **Automation / deploy** (not verification checks): `renovate`, `cleanup-storage`,
  `check-overrides`, `generate-vrt-baselines`, `release`, `deploy-*`.
