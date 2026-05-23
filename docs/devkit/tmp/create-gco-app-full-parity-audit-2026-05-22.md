# create-gco-app Full Parity Audit (2026-05-22)

Re-audit of every supported `--components` shape, scaffolded fresh via
`pnpm -C tools/create-gco-app scaffold:dev` and copied to `/tmp/gco-parity-audit/<slug>/`.
Compared to `/Users/agalanov/Code/new-project-template/` where a legacy baseline exists,
plus internal-consistency checks for multi-instance scenarios.

This is the second full audit. The first (`create-gco-app-full-parity-audit-2026-05-21.md`,
43 findings) was resolved wholesale in commit `dc49619`. These scaffolds reflect that
post-fix state. This pass verifies the 43 fixes landed in generated output and reports
what is still broken or newly broke. Prior finding numbers below are cited as `#N`.

Builds on the root-only review (`create-gco-app-root-only-parity-review-2026-05-21.md`)
and does not re-litigate items triaged there.

## Summary

The 43-finding fix pass landed broadly: `docker compose config` parses cleanly for
every scenario, all component/db Dockerfiles and the `packages/openapi/` stubs resolve,
and type-scoped naming (`worker-api`/`go-api`, theme B) is consistent across compose
keys, release-please IDs and CI files. Most multi-instance consistency is sound.

The remaining gaps cluster in two places. (1) **Several locked decisions were applied
on only one side of a seam** — theme E (stateless go) reached `compose.ts` but not
`config.go`; theme B/G routing reached compose service *keys* but not router *rules* or
the e2e smoke test; the #22 worker-codegen fix templated `orval.config.ts` but not the
`.mjs` wrappers it drives. (2) **Local-dev runtime wiring** — `d1-migrate` writes
miniflare state to a path no worker reads, and the go service hard-requires env compose
never injects. Net effect: a fresh full-stack scaffold still cannot complete
`pnpm stack:up` + e2e. 19 findings: 5 Critical, 7 High, 4 Medium, 3 Low.

**Scope note:** all audited scaffolds were generated with `scaffold:dev` (`install:
false`), so they carry no `pnpm-lock.yaml` / `node_modules`. The real `create` command
defaults `install: true` (`src/commands/create.ts:163`) and commits a lockfile, so
lockfile-dependent build steps are *not* treated as gaps here.

**Decisions (2026-05-22):** a collaborative triage pass pinned a mitigation for every
finding — see the **Decision** line at the end of each. Routing (F3) and the Go auth
model (F2) were settled with the project owner; F1, F9 and F13 carry implementation
notes because the fix is design-sensitive or spans the `gco-devkit` repo. The doc is
ready to hand to an implementation agent.

## Scenario matrix actually audited

| Slug            | `--components` spec                       | Baseline                    | Verdict         |
|-----------------|-------------------------------------------|-----------------------------|-----------------|
| root-only       | `none`                                    | legacy root                 | minor gaps (F7) |
| single-worker   | `worker:api`                              | `cloudflare/workers/api/`   | major gaps      |
| worker-plus-d1  | `worker:api,d1:main`                      | + `cloudflare/d1/main/`     | major gaps      |
| multi-worker    | `worker:api,worker:edge`                  | consistency only            | major gaps      |
| go-only         | `go:api`                                  | `backend/api/`              | major gaps      |
| multi-go        | `go:api,go:worker`                        | consistency only            | major gaps      |
| frontend-only   | `frontend:main`                           | `frontend/`                 | major gaps      |
| multi-frontend  | `frontend:main,frontend:admin`            | consistency only            | major gaps      |
| single-postgres | `go:api,postgres:main`                    | legacy backend (no pg dir)  | major gaps      |
| multi-postgres  | `go:api,postgres:main,postgres:analytics` | consistency only            | major gaps      |
| one-schema-d1   | `worker:api,d1:main`                      | duplicate of worker-plus-d1 | byte-identical  |
| multi-schema-d1 | `worker:api,d1:main,d1:audit` (2 D1s)     | consistency only            | major gaps      |
| full-stack      | `frontend:main,worker:api,go:api,d1:main` | `new-project-template/`     | major gaps      |

`one-schema-d1` and `worker-plus-d1` are byte-identical (`diff -rq` empty). The
`--components` parser rejects a bare `e2e` token — `e2e/` is always part of the root
scaffold — so full-stack uses the four-resource spec above.

## Findings

Severity legend: **Critical** = breaks first `docker compose up` / first quality run.
**High** = breaks a documented workflow. **Medium** = degrades behavior or silently
bypasses a guard. **Low** = cosmetic / parity-preserved drift.

---

### Theme 1 — Local dev stack: fresh scaffold cannot complete `pnpm stack:up` + e2e

#### F1. D1 migrations never reach the worker — `d1-migrate` writes miniflare state off-volume

Severity: Critical · Classification: Likely gap (regression vs legacy)

- **Scenarios affected:** worker-plus-d1, one-schema-d1, multi-schema-d1, full-stack.
- **Where:**
    - `tools/d1-migrate/src/cli.ts:41,76,91-96` — runs `wrangler d1 migrations apply
      <binding> --local` with **no `--persist-to`**; `dbRoot = process.cwd()`.
    - `templates/databases/d1/Dockerfile.eta:32` — `CMD ["pnpm","--filter","@d1/<name>","db:migrate:local"]`;
      the pnpm filter sets cwd to `/app/edge/d1/<name>`, so `wrangler --local` persists
      to `/app/edge/d1/<name>/.wrangler/state` — **not** under the mounted volume.
    - `src/scaffold/project-files/compose.ts:315` (`buildD1MigrateService`) mounts
      `wrangler-state:/app/edge/.wrangler`.
    - `compose.ts:128` (`buildWorkerService`) mounts `wrangler-state:/app/edge/.wrangler/<name>`;
      worker `Dockerfile.eta:49` runs `wrangler dev … --persist-to /app/edge/.wrangler/<name>`.
    - Legacy `cloudflare/d1/Dockerfile` ran `wrangler d1 migrations apply DB --local
      --persist-to ../../.wrangler`; worker + D1 shared the one `cloudflare/.wrangler` path.
- **Difference / observation:** Two faults compound. (a) `d1-migrate`, rewritten as a
  generic CLI, dropped the legacy `--persist-to`, so the migrate container's D1 state
  lands in a throwaway in-container path. (b) Even if (a) were fixed, the worker reads a
  per-worker subpath (`/app/edge/.wrangler/<name>`, the #19 fix) while `d1-migrate`
  mounts the volume root. The worker `Dockerfile` CMD is bare `wrangler dev` — it does
  **not** apply migrations itself.
- **Why it matters:** The `migrate-ready` barrier completes "successfully" (migrations
  apply inside a sandbox), then the worker boots against an empty local D1. Every
  D1-backed query fails at runtime. The entire `d1-migrate` + `migrate-ready` design is
  a no-op for local dev.
- **Mitigation options:**
    1. Add a `--persist-to` (or `D1_PERSIST_DIR`) option to `d1-migrate`; have the D1
       Dockerfile/compose pass the same path every worker uses, standardizing on one
       shared subpath (reverting the #19 per-worker subpath, re-accepting clobber risk).
    2. Keep per-worker subpaths; have `updateCompose` mount the D1 migrate service at
       each bound worker's subpath and run one migrate pass per worker.
    3. Drop the `d1-migrate` container for local dev; have each worker apply its own
       migrations on `wrangler dev` startup and remove the D1 leg of `migrate-ready`.
- **Decision (2026-05-22):** Option 1 — add a `--persist-to` (or `D1_PERSIST_DIR`) to
  `d1-migrate` and standardize one persist path shared by the D1 migrate service and
  every worker bound to that D1. Implementer note: key the path by the D1, not by the
  worker — worker-private state (KV/R2/secrets) may stay per-worker, but D1 state must
  live where every worker that binds the D1 reads it; reconcile with the per-worker
  `wrangler-state` subpath from #19.

#### F2. Go service hard-requires `DB_*` / `AUTH_*` env that compose never injects

Severity: Critical · Classification: Likely gap (incomplete #16 / theme E)

- **Scenarios affected:** go-only, multi-go, single-postgres, multi-postgres, full-stack.
- **Where:**
    - `templates/components/go/pkg/config/config.go:35,36,43,44` — plain `.go` (not
      `.eta`); `DB_REPLICA_URL`, `DB_PRIMARY_URL`, `AUTH_ISSUER_URL`, `AUTH_AUDIENCE`
      all carry `env:"…,required"`.
    - `templates/components/go/cmd/main.go.eta` — `run()` calls `config.Load()` then
      unconditionally `database.Connect(...)`.
    - `compose.ts` (`buildBackendService`) emits a `DB_PRIMARY_URL`/`DB_REPLICA_URL`
      `environment` block only when the go component has a bound postgres; `AUTH_*` is
      emitted in **no** scenario. Confirmed: `/tmp/gco-parity-audit/go-only/compose.yaml`
      go service has no `environment:` block.
- **Difference / observation:** Theme E (stateless go is first-class) was applied to
  `compose.ts` — the go branch no longer auto-injects postgres — but the Go application
  code was never made stateless. With no env injected, `config.Load()` fails on the
  first `required` var and `run()` exits non-zero. `AUTH_*` is required but unset even
  for a postgres-bound go service, so *every* go scenario crashes on boot, not just the
  stateless ones.
- **Why it matters:** `pnpm stack:up` for any go scenario starts a go container that
  exits before serving a request and restarts forever. The e2e backend probe then fails.
  The compose-side half of the theme-E fix is inert without the config-side half.
- **Mitigation options:**
    1. Promote `config.go` to `config.go.eta`; gate the `DB_*` `required` tags on a
       bound postgres; gate `AUTH_*` behind a flag or give it dev defaults. Render
       `main.go` / `database` wiring / the health DB checker conditionally.
    2. Always emit `AUTH_*` (and, for bound go, `DB_*`) into the compose service
       `environment:` with dev placeholder values; keep `config.go` static.
    3. Make `DB_*` / `AUTH_*` non-required in `config.go` and enforce presence only at
       the call sites that consume them.
- **Decision (2026-05-22):** Promote `config.go` to `config.go.eta`. **DB half:** gate
  the `DB_*` `required` tags (and `database.Connect` / the health DB checker / the
  `config_test` DB cases) on a bound postgres — a stateless go service compiles and
  boots with no DB. **Auth half — full removal.** The auth surface is a never-wired,
  stdlib-only placeholder (`AuthMiddleware` is absent from the `cmd/main.go.eta`
  middleware chain; `cfg.Auth` is read nowhere), so it can be deleted as a clean break
  with no shim:
    1. Delete `templates/components/go/pkg/httputil/auth.go` in full — `Claims`,
       `AuthMiddleware`, `ClaimsFromContext`, `extractBearer`, `claimsContextKey`, and
       the `contextKey` type (used nowhere else in `pkg/httputil`).
    2. Delete `templates/components/go/pkg/httputil/auth_test.go.eta` in full.
    3. `pkg/config/config.go` — remove the `Auth AuthConfig` field from `Config` and
       the entire `AuthConfig` struct.
    4. `pkg/config/config_test.go.eta` — drop the four `t.Setenv("AUTH_ISSUER_URL"/
       "AUTH_AUDIENCE", …)` lines (in `TestLoad_Defaults` and `TestLoad_CustomValues`)
       and remove `AUTH_ISSUER_URL` / `AUTH_AUDIENCE` from the
       `TestLoad_RequiredVarsMissing` key list.
    5. No `go.mod` change — `auth.go` imports only stdlib; no OIDC/JWT dependency
       exists. No `cmd/main.go.eta` change — `AuthMiddleware` was never wired.
       `openapi_validator.go.eta`'s `openapi3filter.NoopAuthenticationFunc` is the
       kin-openapi request-validator hook, unrelated to `AUTH_*` — leave it.
  Auth becomes something the user wires when they add protected endpoints; it is not
  part of a fresh scaffold.

#### F3. Worker + go sharing a name emit two Traefik routers with the identical `PathPrefix` rule

Severity: Critical · Classification: Likely gap (incomplete #2 / #6)

- **Scenarios affected:** full-stack (any worker + go sharing a name).
- **Where:**
    - `compose.ts:123` (`buildWorkerService`) and `:173` (`buildBackendService`) both
      emit the router rule `PathPrefix(\`/${component.name}\`)`.
    - `/tmp/gco-parity-audit/full-stack/compose.yaml:57` — `worker-api` rule
      `PathPrefix(\`/api\`)`; `:78` — `go-api` rule `PathPrefix(\`/api\`)`.
- **Difference / observation:** #6 type-namespaced the compose service *keys*
  (`worker-api`, `go-api`) and #2 differentiated routes *within* a type, but the router
  *rule* is still derived from the bare `component.name`. A worker named `api` and a go
  service named `api` both route `/api`; two routers with the same rule and no priority
  differentiation resolve in implementation-defined order — one service is unreachable.
  `docker compose config` does not flag it.
- **Why it matters:** full-stack — the highest-value scenario — silently has one of its
  two `api` services shadowed behind Traefik.
- **Mitigation options:**
    1. Namespace the path prefix by type, not just the router key — e.g.
       `PathPrefix(\`/${type}-${name}\`)` or `/worker/<name>` vs `/api/<name>`. Cascades
       into the e2e smoke test (F6) and any docs referencing `/api`.
    2. Reject same-name across worker/go at `addComponent` validation time.
    3. Keep `/<name>` prefixes but add a distinct Traefik `priority` per type — fragile;
       still leaves both services on the same path.
- **Decision (2026-05-22):** Type-prefixed routing — workers route under `/edge`, go
  services under `/api`, in both Traefik (local) and Cloudflare (production). Within a
  type, instances disambiguate by appending `/<name>`: `PathPrefix(/edge/<name>)` for
  workers, `PathPrefix(/api/<name>)` for go. The `/edge` vs `/api` split puts workers
  and go in separate namespaces, so worker+go same-name no longer collides — no
  validation change needed. Frontends keep their `PathPrefix(/<name>)` (theme G).
  Applies to `buildWorkerService` / `buildBackendService` in `compose.ts` and the worker
  `wrangler.toml.eta` Cloudflare `routes`.

#### F4. Frontend Dockerfile `COPY packages/` is ungated — build fails when no worker/go is present

Severity: Critical · Classification: Likely gap (incomplete #1 / #3)

- **Scenarios affected:** frontend-only, multi-frontend.
- **Where:**
    - `templates/components/frontend/Dockerfile.eta:19` — unconditional
      `COPY packages/ ./packages/`.
    - `packages/openapi/` is scaffolded only when `hasComponentType.worker ||
      hasComponentType.go` (`src/create.ts:184`, theme A) — absent from frontend-only /
      multi-frontend output.
- **Difference / observation:** The #3 fix renamed the frontend Dockerfile to `.eta`
  and parameterized its `frontend/<name>` paths, but left the `COPY packages/` line from
  #1 ungated. The worker Dockerfile shares the line, but a worker scenario always
  scaffolds `packages/openapi/`; a pure-frontend scenario does not.
- **Why it matters:** `docker compose build frontend-<name>` fails at line 19 with
  `COPY failed: stat packages: file does not exist`. The frontend service is
  dead-on-arrival for every frontend-only and multi-frontend scaffold.
- **Mitigation options:**
    1. Gate the line on `it.hasComponentType.worker || it.hasComponentType.go` in
       `Dockerfile.eta`.
    2. Always scaffold a minimal `packages/openapi/` (drop the theme-A gate) so the
       unconditional `COPY` always succeeds.
    3. Drop the `COPY packages/` line from the frontend Dockerfile — the frontend has
       no `packages/openapi` consumer (orval is worker-only).
- **Decision (2026-05-22):** Option 1 — gate `COPY packages/ ./packages/` on
  `it.hasComponentType.worker || it.hasComponentType.go` in the frontend `Dockerfile.eta`.

#### F5. Multi-postgres host ports both default to `5432` — bare `docker compose up` collides

Severity: High · Classification: Likely gap (incomplete #15)

- **Scenarios affected:** multi-postgres.
- **Where:**
    - `compose.ts` (`ensurePostgresServiceFor`) emits `ports: [\`\${${portVar}:-5432}:5432\`]`;
      the default `5432` is a literal independent of `db.name`.
    - `/tmp/gco-parity-audit/multi-postgres/compose.yaml` — `postgres-main` →
      `${HOST_POSTGRES_MAIN_PORT:-5432}:5432`; `postgres-analytics` →
      `${HOST_POSTGRES_ANALYTICS_PORT:-5432}:5432`.
- **Difference / observation:** #15's per-DB-container fix landed (per-DB service keys,
  volumes, `POSTGRES_DB`, env-var names), but its recommendation explicitly called for a
  per-DB default *offset* — every container still defaults to host `5432`. `pnpm
  stack:up` survives because `start-stack` scans `HOST_*_PORT` and resolves conflicts
  dynamically; a bare `docker compose up` fails the second container with "port is
  already allocated".
- **Why it matters:** Degrades the `docker compose up` escape hatch for the exact
  scenario whose purpose is multiple DBs. Compounded by F12's wrong `.env.example` var.
- **Mitigation options:**
    1. Pass an index into `ensurePostgresServiceFor` and emit a per-DB default offset
       (`5432`, `5433`, …).
    2. Drop the host-port publish for all-but-one postgres container (each is reachable
       on the compose network as `postgres-<name>:5432` regardless).
    3. Leave as-is; document that multi-postgres requires `pnpm stack:up`.
- **Decision (2026-05-22):** Option 1 — pass the DB index into `ensurePostgresServiceFor`
  and emit a per-DB default host-port offset (`5432`, `5433`, …).

---

### Theme 2 — e2e smoke test

#### F6. Smoke test hardcodes legacy route prefixes `/edge/health` and `/api/health`

Severity: Critical · Classification: Likely gap

- **Scenarios affected:** single-worker, multi-worker, worker-plus-d1, one-schema-d1,
  multi-schema-d1, frontend-only, multi-frontend, full-stack (the worker probe is broken
  for any worker not named `edge`; the `page.goto('/')` frontend probe is broken
  wherever a frontend is routed at `/<name>`; latent for go components not named `api`).
- **Where:**
    - `templates/root/e2e/smoke.e2e.test.ts.eta` — literal `request.get('/api/health')`
      (go branch), `request.get('/edge/health')` (worker branch), `page.goto('/')`
      (frontend branch); none interpolates the component name.
    - Output e.g. `/tmp/gco-parity-audit/single-worker/e2e/smoke.e2e.test.ts` — worker
      is `api`, routed at `PathPrefix(\`/api\`)`, but the test probes `/edge/health`.
- **Difference / observation:** Compose now routes every worker and go service at
  `PathPrefix(\`/<component.name>\`)`. The smoke template still assumes the legacy fixed
  prefixes `/edge` (worker) and `/api` (go). The worker probe `/edge/health` matches no
  router whenever the worker is not literally named `edge`; the frontend probe
  `page.goto('/')` hits Traefik with no router for `/` (the frontend is at `/<name>`).
- **Why it matters:** `pnpm -F e2e test` and `e2e-ci` fail on first run for every
  worker scenario and every frontend scenario — the one test meant to prove the stack
  coheres is wired to URLs no router serves.
- **Mitigation options:**
    1. Interpolate each path from the component name (`/<%= worker.name %>/health`,
       etc.); depends on F3 being resolved first so prefixes are unambiguous.
    2. Surface a per-component `route` field in `.gco.spec.json`, read by both
       `compose.ts` and the smoke template (single source of truth).
    3. Drop the worker/go HTTP probes; keep only a frontend navigation check that reads
       its route from the manifest.
- **Decision (2026-05-22):** Option 1, following F3's type-prefix routing — interpolate
  each probe: worker `request.get('/edge/<%= worker.name %>/health')`, go
  `request.get('/api/<%= backend.name %>/health')`, frontend
  `page.goto('/<%= frontend.name %>')`.

#### F7. `test:e2e:smoke` matches zero tests — no `@smoke` tag exists

Severity: Medium · Classification: Likely gap

- **Scenarios affected:** all (`e2e/` is always scaffolded).
- **Where:**
    - `templates/root/e2e/package.json.eta:9` — `"test:e2e:smoke": "playwright test
      --config=playwright.config.ts --grep @smoke"`.
    - `templates/root/e2e/smoke.e2e.test.ts.eta` — test titles
      (`'frontend home page responds'`, `'backend health endpoint responds'`,
      `'worker health endpoint responds'`) contain no `@smoke`.
- **Difference / observation:** `--grep @smoke` matches against the test title; the only
  test file the scaffold ships carries no such tag. `pnpm -F e2e test:e2e:smoke` exits 0
  having executed nothing.
- **Why it matters:** A documented quality command silently passes without running
  anything — a green check that proves nothing.
- **Mitigation options:**
    1. Append ` @smoke` to each test title in `smoke.e2e.test.ts.eta`.
    2. Point `test:e2e:smoke` at the smoke file by path instead of by tag.
    3. Drop the `test:e2e:smoke` script if tag-based filtering is not the intended model.
- **Decision (2026-05-22):** Option 1 — append ` @smoke` to each test title in
  `smoke.e2e.test.ts.eta`.

---

### Theme 3 — Frontend rendering & deployment

#### F8. `BaseLayout.astro` and OG helpers emit root-absolute asset paths that ignore Astro `base`

Severity: High · Classification: Likely gap (incomplete #33 / theme G)

- **Scenarios affected:** frontend-only, multi-frontend, full-stack.
- **Where:**
    - `templates/components/frontend/src/layouts/BaseLayout.astro.eta` — hardcoded
      `href="/favicon-96x96.png"`, `/favicon.svg`, `/favicon.ico`,
      `/apple-touch-icon.png`, `/site.webmanifest`, `/sitemap-index.xml`; `logo:
      \`${siteUrl}/logo.svg\``.
    - `templates/components/frontend/src/utils/seo.ts` (`getOGImagePath`) returns
      `/og/index.png`, `/og/<route>.png`.
    - `astro.config.ts.eta` sets `base: '/<name>'`; no `import.meta.env.BASE_URL` usage
      anywhere in the layout.
    - Not in scope here: `robots.txt.eta` emits an absolute `Sitemap:
      https://<domain>/sitemap-index.xml` — a static templated file, not a `base`-prefix
      bug, though its sitemap URL is still worth a separate sanity check.
- **Difference / observation:** The #33/theme-G fix added `base: '/<name>'`, but Astro
  does not auto-prefix string literals in `href`/`content` attributes — only
  `import.meta.env.BASE_URL` (or a `<base>` tag) applies the prefix. Every hardcoded
  asset path resolves to the domain root while the page is served under `/<name>`.
- **Why it matters:** Favicons, web manifest, sitemap link and OG images 404 in every
  frontend (single-frontend included — `base` is always set). The restored #10 SEO/OG
  chain produces broken output.
- **Mitigation options:**
    1. Prefix every static asset path in `BaseLayout.astro.eta`, `getOGImagePath` and
       canonical URLs with `import.meta.env.BASE_URL`.
    2. Bake the literal `/<name>` prefix into the `.eta` templates at render time.
    3. Drop per-frontend `base`; route each frontend by host (`<name>.localhost`) so
       root-absolute paths stay correct (reverses theme G).
- **Decision (2026-05-22):** Option 1 — prefix every static asset path in
  `BaseLayout.astro.eta`, `getOGImagePath` and canonical URLs with
  `import.meta.env.BASE_URL`.

#### F9. Static-Pages deploy points at `dist/`, but Astro now builds into `dist/<name>/`

Severity: High · Classification: Likely gap (incomplete theme G)

- **Scenarios affected:** frontend-only, multi-frontend, full-stack.
- **Where:**
    - `astro.config.ts.eta` — `outDir: 'dist/<name>/'`.
    - Caller `frontend-<name>-deploy-staging.yml` → reusable
      `gco-devkit/.github/workflows/common/frontend/deploy-staging.yml` — `mkdir -p
      dist`, `tar -xzf … -C dist/`, then `deploy-static-pages` with `directory:
      ${{ inputs.frontend-path }}/dist`.
- **Difference / observation:** The theme-G fix set `outDir: 'dist/<name>/'` so a build
  emits `frontend/<name>/dist/<name>/…`, but the reusable deploy workflow still treats
  `<frontend-path>/dist` as the site root. The prior audit's theme-G note explicitly
  flagged "deploy workflow still needs per-frontend `build-output-dir` awareness" — that
  half was not implemented. The fix spans the `gco-devkit` reusable workflow.
- **Why it matters:** Static Pages deploys publish the site one directory level too high
  (or, with `base`, double-nested). Combined with F8 the deployed site is unusable.
- **Mitigation options:**
    1. Add a `build-output-dir` input to `common/frontend/deploy-{staging,production}.yml`
       and the scaffold's deploy templates, defaulting to `dist/<name>`.
    2. Drop the per-frontend `outDir` segment (`outDir: 'dist/'`) and rely on `base`
       alone for path routing.
    3. Have `switch-frontend-mode.ts` / the CF routing Worker own the per-frontend
       directory layout and document the deploy contract.
- **Decision (2026-05-22):** Option 1 — add a `build-output-dir` input (default
  `dist/<name>`) to the scaffold's frontend deploy templates and the `gco-devkit`
  reusable `common/frontend/deploy-{staging,production}.yml`. **Cross-repo:** the
  reusable-workflow half lands in `gco-devkit`.

#### F10. Worker and frontend `package.json` version `0.0.1` disagrees with the release-please manifest seed `0.0.0`

Severity: Low · Classification: Likely gap

- **Scenarios affected:** single-worker, worker-plus-d1, multi-worker, multi-schema-d1,
  frontend-only, multi-frontend, full-stack (all worker and all frontend scenarios).
- **Where:**
    - `templates/components/worker/package.json.eta:4` and
      `templates/components/frontend/package.json.eta:4` — both `"version": "0.0.1"`.
    - `src/scaffold/project-files/release-please.ts:78` — seeds
      `manifest[component.path] = '0.0.0'`.
    - D1 / postgres / e2e templates use `0.0.0` and match the manifest; the worker and
      frontend templates diverge.
- **Difference / observation:** release-please treats `.release-please-manifest.json` as
  the source of truth for the current version. The first release run computes the next
  version from `0.0.0`, producing a tag/changelog inconsistent with the committed
  `package.json` (`0.0.1`).
- **Why it matters:** Cosmetic-to-confusing on the first release; self-corrects after.
- **Mitigation options:**
    1. Set both `package.json.eta:4` files to `"version": "0.0.0"` to match the manifest
       and the D1/postgres/e2e templates.
    2. Seed `0.0.1` for worker and frontend components in `release-please.ts`.
    3. Derive the manifest seed from each component's `package.json`.
- **Decision (2026-05-22):** Option 1 — set the worker and frontend `package.json.eta`
  `version` to `0.0.0`, matching the manifest seed and the D1/postgres/e2e templates.

---

### Theme 4 — Incomplete fixes from the 43-finding pass

#### F11. Worker OpenAPI codegen is internally inconsistent —
`orval.config.ts` parameterized, wrapper scripts still hardcode `edge`

Severity: High · Classification: Likely gap (regression introduced by #22)

- **Scenarios affected:** single-worker, worker-plus-d1, multi-worker, multi-schema-d1,
  full-stack (any worker not literally named `edge`).
- **Where:**
    - `templates/components/worker/orval.config.ts.eta:4-6` — `specName` / `inputPath` /
      `output` interpolated on `it.componentName` (e.g. `dist/api.yaml`, `api.zod.ts`).
    - `templates/components/worker/scripts/orval-codegen.mjs` — static (not `.eta`);
      hardcodes `dist/edge.yaml`, `edge.types.ts`, `--zod-import ./edge.zod.js`,
      `edge.strict.gen.ts`. (`scripts/generate-check.mjs` is generic — it snapshots the
      generated dir and re-runs `openapi:codegen` — so it is not part of the drift.)
    - `templates/root/packages/openapi/` ships a surface-named `edge.yaml`, never a
      per-worker `<name>.yaml`; the lefthook `openapi-codegen-check` glob targets
      `packages/openapi/{config,server,edge,common}.yaml`.
- **Difference / observation:** The #22 fix templated `orval.config.ts` to key spec
  names on `componentName`, but the `orval-codegen.mjs` wrapper it drives and the spec
  stubs were not updated. For a worker named `api`, orval reads `dist/api.yaml` and emits
  `api.zod.ts`, then `orval-codegen.mjs` runs against `dist/edge.yaml` and imports
  `./edge.zod.js` — which orval never produced. Only a worker literally named `edge`
  accidentally aligns.
- **Why it matters:** `pnpm openapi:codegen` and `openapi:codegen:check` (in
  `quality:local` and the codegen lefthook hook) fail for every worker not named `edge`.
- **Mitigation options:**
    1. Revert `orval.config.ts` to the surface name (`edge`), discarding #22's
       per-worker parameterization; keeps the existing stubs and `.mjs` scripts.
    2. Promote `orval-codegen.mjs` to `.eta`, parameterize on `componentName`, scaffold
       a per-worker `<name>.yaml` stub and add it to the lefthook glob.
    3. Keep `orval.config.ts` per-worker but always read the single shared `edge.yaml`
       surface spec — `inputPath: dist/edge.yaml`, `specName`/`output` on
       `componentName` — and fix the `.mjs` scripts to derive names the same way.
- **Decision (2026-05-22):** Option 1 — revert `orval.config.ts` to the OpenAPI
  *surface* name: read `dist/edge.yaml` and emit `edge.*`. OpenAPI specs are
  per-surface (`edge.yaml` is the worker/edge surface), not per-worker — all workers
  implement the edge surface and share it. This re-aligns with `orval-codegen.mjs` and
  the stubs, and reverses #22's per-worker parameterization.

#### F12. `health.integration.test.ts` emits an unused `createMockDbBinding()` for workers with no bound D1

Severity: High · Classification: Likely gap

- **Scenarios affected:** single-worker, multi-worker, multi-schema-d1.
- **Where:**
    - `templates/components/worker/tests/health.integration.test.ts.eta` — `function
      createMockDbBinding(): D1Database {…}` is emitted unconditionally; it is only
      *called* inside the `<% if (dbs.length > 0) %>` D1 branch.
    - Sibling `architecture.unit.test.ts.eta` correctly gates its whole D1 block on
      `dbs.length > 0` — this template was missed.
    - Output e.g. `/tmp/gco-parity-audit/single-worker/edge/workers/api/tests/health.integration.test.ts:5-9`.
- **Difference / observation:** The function definition sits outside the `dbs.length`
  conditional while its only call site is inside it. The worker `eslint.config.js.eta`
  applies `createTestConfig` (`recommendedTypeChecked`, `no-unused-vars`) to
  `tests/**/*.ts`, and `eslint --fix` cannot delete an unused function declaration.
- **Why it matters:** `eslint . --fix` (`lint:code` → `quality:local`, and the
  `<name>-lint-code` lefthook hook) fails on first run for every no-D1 worker scaffold.
- **Mitigation options:**
    1. Move the `function createMockDbBinding()` block inside the
       `<% if (dbs.length > 0) %>` branch.
    2. Add an `eslint-disable-next-line` above the definition.
    3. Reference it with `void createMockDbBinding;` outside the branch (keeps dead
       runtime code — worse).
- **Decision (2026-05-22):** Option 1 — move the `createMockDbBinding()` definition
  inside the `<% if (dbs.length > 0) %>` branch in `health.integration.test.ts.eta`.

---

### Theme 5 — CI / workflow generation

#### F13. Multi-frontend CI runs collide inside the shared reusable `frontend/ci.yml`

Severity: High · Classification: Needs decision

- **Scenarios affected:** multi-frontend.
- **Where:**
    - Callers `frontend-main-ci.yml` / `frontend-admin-ci.yml` each set a distinct
      `concurrency.group: frontend-<name>-…`.
    - Reusable `gco-devkit/.github/workflows/common/frontend/ci.yml` — internal
      `concurrency.group: frontend-${{ github.ref }}` (no per-component segment);
      artifact names (`frontend-dist`, `frontend-astro-types`, `unit-test-coverage`,
      `vrt-html-report`, …) are fixed strings.
- **Difference / observation:** A reusable workflow's own `concurrency` block applies to
  its jobs. Both frontend CI callers invoke the same reusable workflow, whose internal
  group has no per-component segment — on a PR touching both frontends the second run
  cancels the first. The fixed artifact names also clobber across concurrent runs. Fix
  lives in the `gco-devkit` reusable workflow.
- **Why it matters:** Multi-frontend CI — the documented scaling story — silently
  cancels a sibling run or downloads the wrong frontend's build artifact.
- **Mitigation options:**
    1. Parameterize `common/frontend/ci.yml` so the internal `concurrency.group` and
       every artifact name include an `inputs.frontend-path`-derived suffix.
    2. Drop the `concurrency` block from the reusable workflow; rely solely on the
       caller-level group.
    3. Generate one self-contained (inline-jobs) CI workflow per frontend instead of
       calling a shared reusable workflow.
- **Decision (2026-05-22):** Option 1 — parameterize the `gco-devkit` reusable
  `common/frontend/ci.yml` so its internal `concurrency.group` and every artifact name
  carry an `inputs.frontend-path`-derived suffix. **Cross-repo:** lands in `gco-devkit`.

#### F14. `worker-deploy.yml` bakes in the first D1's migrations path, but accepts any worker

Severity: Medium · Classification: Likely gap

- **Scenarios affected:** multi-schema-d1, full-stack, any project with >1 D1.
- **Where:**
    - `templates/.github/workflows/worker/deploy.yml.eta` — `const d1 =
      (it.databases||[]).find(db => db.type === 'd1')`, then `migrations-path:
      <%= d1.path %>`, `database-name: <%= d1.name %>-db`.
    - `/tmp/gco-parity-audit/full-stack/.github/workflows/worker-deploy.yml:36-37` —
      `migrations-path: edge/d1/main`, `database-name: main-db`.
- **Difference / observation:** #27 fixed the no-D1 case (the inputs are gated on `if
  (d1)`), but `worker-deploy.yml` is a single shared `workflow_dispatch` workflow taking
  an arbitrary `service-path` input while the D1 inputs are pinned to the first D1
  found. Deploying a worker bound to a different D1 applies the wrong database's
  migrations.
- **Why it matters:** Multi-D1 worker deploys apply migrations to the wrong D1 — silent
  data divergence at deploy time. Limited blast radius today (most scaffolds have one D1).
- **Mitigation options:**
    1. Make `migrations-path` / `database-name` operator-selected `workflow_dispatch`
       inputs, mirroring `service-path`.
    2. Generate one `worker-<name>-deploy.yml` per worker with that worker's bound-D1
       path baked in.
    3. Have the reusable deploy workflow resolve the D1 from the deployed worker's
       `wrangler.toml`.
- **Decision (2026-05-22):** Option 1 — make `migrations-path` / `database-name`
  operator-selected `workflow_dispatch` inputs in `worker-deploy.yml`, mirroring
  `service-path`; keep the single shared deploy workflow.

---

### Theme 6 — Multi-instance internal consistency

#### F15. Multi-postgres go service is left unbound with no signal to the user

Severity: High · Classification: Needs decision

- **Scenarios affected:** multi-postgres.
- **Where:**
    - `/tmp/gco-parity-audit/multi-postgres/.gco.spec.json` — the `go` component has no
      `databases` field (vs single-postgres' `"databases": ["main"]`).
    - `compose.ts` (`buildBackendService`) — empty `component.databases` →
      `boundPostgres` undefined → no DB env, only `depends_on: migrate-ready`.
    - `src/add.ts` (`inferImplicitBinding`) — implicit binding fires only when exactly
      one DB of the matching type exists (Phase-1 "no auto-pick on ambiguity").
- **Difference / observation:** Per the locked Phase-1 decision, an ambiguous spec
  (`go:api,postgres:main,postgres:analytics`) correctly leaves the go component unbound,
  to be wired later via `add binding`. The decision is honored — but the result is a
  stack that starts two postgres containers, two migrate services and a `migrate-ready`
  barrier, then a `go-api` with no DB env. Nothing (no CLI notice, no generated README
  line, no `add binding` hint) tells the user the go service is intentionally unwired.
- **Why it matters:** `--components go:api,postgres:main,postgres:analytics` is a
  natural spec that silently produces a half-wired stack; with F2 it is a hard
  `stack:up` failure with no diagnostic.
- **Mitigation options:**
    1. Emit a post-scaffold notice (CLI output + generated README) when a worker/go
       component is left unbound due to DB ambiguity, naming `add binding <comp> <db>`.
    2. Auto-bind to the first declared DB of the matching type even when several exist
       (contradicts "no auto-pick on ambiguity").
    3. Reject the ambiguous spec at `create` validation time.
- **Decision (2026-05-22):** Option 1 — emit a post-scaffold notice (CLI output + a line
  in the generated `README.md`) when a worker/go component is left unbound by an
  ambiguous DB spec, naming `add binding <component> <db>`. Consistent with the locked
  Phase-1 "no auto-pick on ambiguity".

#### F16. `multi-go` second service `Makefile` `DB_URL` is still hardcoded to `…/api`

Severity: Medium · Classification: Likely gap (incomplete #17)

- **Scenarios affected:** multi-go.
- **Where:**
    - `templates/components/go/Makefile.eta:9` — `DB_URL ?=
      postgres://localhost:5432/api?sslmode=disable` (static literal).
    - `/tmp/gco-parity-audit/multi-go/server/worker/Makefile:9` — same.
- **Difference / observation:** #17 parameterized the binary name, image tag and
  temp-dir on `componentName`, but #17 also listed line 9 (`DB_URL`) among the lines to
  parameterize and that one was missed. The `worker` service's `make migrate-*` targets
  point at a DB named `api`.
- **Why it matters:** A second go service's local `make migrate-up` / `migrate-status`
  targets the wrong DB name by default. Low blast radius — `?=` so an env override
  fixes it, and only migrate targets are affected.
- **Mitigation options:**
    1. Interpolate on `componentName`:
       `DB_URL ?= postgres://localhost:5432/<%= it.componentName %>?sslmode=disable`.
    2. Interpolate on the bound postgres DB name when one exists (parallel to compose
       `postgresDevUrl`), falling back to `componentName`.
    3. Drop the `DB_URL` default; require it from the environment.
- **Decision (2026-05-22):** Option 2 — interpolate `DB_URL` on the bound postgres DB
  name when one exists (parallel to compose `postgresDevUrl`), falling back to
  `componentName`.

---

### Theme 7 — Residual drift (cosmetic / stale references)

#### F17. `.env.example` documents a dead singular `HOST_POSTGRES_PORT` and a non-existent `utils/start-stack.ts`

Severity: Medium · Classification: Likely gap

- **Scenarios affected:** single-postgres, multi-postgres, full-stack.
- **Where:**
    - `templates/root/.env.example` — static; `# HOST_POSTGRES_PORT=5432` and
      `# See utils/start-stack.ts …`. Byte-identical to legacy
      `new-project-template/.env.example`.
    - Actual compose vars are per-DB `HOST_POSTGRES_<NAME>_PORT`; `utils/` does not
      exist in the new model (`start-stack` is the packaged `@galanov-and-co/start-stack`).
- **Difference / observation:** `.env.example` was parity-preserved verbatim but the
  #15 per-DB model renamed the host-port var. The example documents a variable no
  compose service reads, and points at a path the new model deleted.
- **Why it matters:** `.env.example` is the documented escape hatch for the F5 port
  collision — and it names the wrong variable, so a developer's override silently does
  nothing. Misleading, not build-breaking.
- **Mitigation options:**
    1. Render `.env.example` as `.eta`, emitting one `# HOST_POSTGRES_<NAME>_PORT` line
       per postgres DB and fixing the `start-stack` reference.
    2. Drop the postgres lines from `.env.example`; document per-DB vars in the
       generated `README.md`.
    3. Keep `.env.example` generic and rely on `start-stack` auto-resolution.
- **Decision (2026-05-22):** Option 1 — render `.env.example` as `.eta`: emit one
  `# HOST_POSTGRES_<NAME>_PORT=<offset>` line per postgres DB (offsets matching F5) and
  fix the dead `utils/start-stack.ts` reference.

#### F18. Worker `dev` script and Dockerfile `CMD` disagree on the `--persist-to` path

Severity: Low · Classification: Benign drift

- **Scenarios affected:** all worker scenarios.
- **Where:**
    - `templates/components/worker/package.json.eta` — `"dev": "wrangler dev
      --persist-to ../../.wrangler"` (shared `edge/.wrangler`).
    - `templates/components/worker/Dockerfile.eta:49` — `CMD [… "--persist-to",
      "/app/edge/.wrangler/<name>"]` (per-worker subpath).
- **Difference / observation:** The #19 per-worker-subpath fix updated the Dockerfile
  and compose but not the host-side `dev` script.
- **Why it matters:** Host-side `pnpm dev` for two workers clobber each other's
  miniflare state — the exact problem #19 fixed for compose. Minor; most multi-worker
  dev runs via compose.
- **Mitigation options:**
    1. Update the `dev` script to `--persist-to ../../.wrangler/<%= it.componentName %>`.
    2. Leave host-side dev shared; document the limitation.
- **Decision (2026-05-22):** Option 1 — update the worker `dev` script's `--persist-to`
  to match the path standardized in F1.

#### F19. Worker template carries stale references — vitest comment, `.prettierignore`, ungated `drizzle-orm`

Severity: Low · Classification: Benign drift

- **Scenarios affected:** all worker scenarios (the `drizzle-orm` item: no-D1 workers).
- **Where:**
    - `templates/components/worker/vitest.unit.config.ts` — `coverageExclude` carries a
      comment referencing `index.unit.test.ts`, which the blank-canvas worker never
      scaffolds.
    - `templates/components/worker/.prettierignore` — ignores
      `src/generated/openapi.gen.ts`; the new model generates `src/generated/orval/<name>.zod.ts`.
    - `templates/components/worker/package.json.eta` devDeps — `"drizzle-orm":
      "catalog:"` is emitted even for workers with no bound D1, while the `@d1/<name>`
      dep is correctly gated.
- **Difference / observation:** Three small post-migration drifts in the worker
  template — none break a build, all are maintenance smell.
- **Why it matters:** Cosmetic; a dead coverage exclude, a stale ignore path, and an
  unused dependency in bare worker scaffolds.
- **Mitigation options:**
    1. Update the vitest comment / `.prettierignore` path and gate `drizzle-orm` on
       `componentDatabases.length > 0`.
    2. Leave as-is; low value.
- **Decision (2026-05-22):** Option 1 — fix the `vitest.unit.config.ts` comment and the
  `.prettierignore` path, and gate `drizzle-orm` on `componentDatabases.length > 0`.

---

## Intentional differences observed

- Dev-scaffold artifacts (not gaps): no `pnpm-lock.yaml` / `node_modules`
  (`scaffold:dev` runs `install: false`); `pnpm.overrides` `link:` entries for
  `@galanov-and-co/*`; catalog dependency specs.
- `gco-doctor` on a fresh scaffold reports placeholder-readiness "errors" (D1 database
  IDs, template logos/favicons, `__PLACEHOLDER__` meta descriptions, theme color) — by
  design; these are not parity bugs. The `gco-doctor` pre-push lefthook hook therefore
  blocks `git push` until placeholders are replaced — intended behavior.
- `compose.{cloudflare,server}.yaml` + `include:` → single `compose.yaml`; `cloudflare/`
  → `edge/`, `backend/` → `server/`, flat `frontend/` → `frontend/<name>/`.
- `utils/` → `gco-devkit/tools/*`; legacy `packages/*` configs → `@galanov-and-co/*`
  catalog packages; `docs/{core,planning,product}` → `gco-devkit` / `gco-docs`.
- Type-scoped component package names (`@worker/api`, `@frontend/main`, …) and
  `<type>-<name>` componentIds / compose keys / CI file names (theme B).
- Path-based routing (`PathPrefix(\`/<name>\`)`, Astro `base: '/<name>'`, single
  `CLOUDFLARE_PAGES_PROJECT_NAME`) — theme G.
- D1 / postgres packages excluded from release-please (`"private": true`, theme F);
  Go components excluded from the pnpm workspace; postgres dirs included.
- Ambiguous-spec worker/go components scaffold unbound (Phase-1 "no auto-pick").
- `addDatabase` / `addSchema` route through the shared `afterAdd` seam but intentionally
  emit no release-please / lefthook / workflow changes.
- `renovate.json` + `renovate.yml` replace `dependabot.yml`; `gco-doctor.yml` workflow
  is new; legacy `base-go-ci.yml` / `base-workers-ci.yml` correctly not emitted.
- Per-component `README.md` / `CHANGELOG.md` omitted (release-please creates them).
- Go production image base bumped `alpine:3.21` → `alpine:3.23` (worth confirming the
  tag is published before relying on a production build).
- e2e `page-objects/` (`BasePage`, `HomePage`) and `helpers/` ship but are not imported
  by the generated smoke test — scaffold-pattern surface.

## Open questions

- **Routing & same-name (F3, F6):** should worker+go same-name be a hard validation
  error, or should route prefixes be type-namespaced (`/worker/<name>` vs `/api/<name>`)?
  Whatever is chosen must be the single source the e2e smoke test reads.
- **Go statefulness (F2):** where do `AUTH_ISSUER_URL` / `AUTH_AUDIENCE` values come
  from for local dev? Should `config.go` become `.eta` and gate `DB_*` / `AUTH_*` on the
  presence of a bound postgres / an auth facet?
- **D1 local-dev persistence (F1):** what is the intended contract — a shared
  `wrangler-state` path that `d1-migrate` and every worker agree on, or per-worker
  self-apply with the `d1-migrate` container dropped for local dev?
- **Cross-repo deploy contract (F9, F13):** the `gco-devkit` reusable frontend CI /
  deploy workflows need a coordinated change for per-frontend `build-output-dir` and
  concurrency. Who owns landing that alongside the `create-gco-app` template change?
- **Unbound-component discoverability (F15):** should the CLI / generated README warn
  when a worker/go component is left unbound by an ambiguous spec?

## Verification commands

```bash
cd /Users/agalanov/Code/gco-devkit
pnpm -C tools/gco-doctor build

# Re-scaffold every scenario (sequential — dev tool overwrites .scaffolded-dev-app/)
for spec in \
  "root-only:none" "single-worker:worker:api" "worker-plus-d1:worker:api,d1:main" \
  "multi-worker:worker:api,worker:edge" "go-only:go:api" "multi-go:go:api,go:worker" \
  "frontend-only:frontend:main" "multi-frontend:frontend:main,frontend:admin" \
  "single-postgres:go:api,postgres:main" \
  "multi-postgres:go:api,postgres:main,postgres:analytics" \
  "multi-schema-d1:worker:api,d1:main,d1:audit" \
  "full-stack:frontend:main,worker:api,go:api,d1:main"
do
  slug="${spec%%:*}"; components="${spec#*:}"
  pnpm -C tools/create-gco-app scaffold:dev -- --components "$components"
  rsync -a --delete tools/create-gco-app/.scaffolded-dev-app/ "/tmp/gco-parity-audit/${slug}/"
done

# Lightweight checks
for d in /tmp/gco-parity-audit/*/; do
  ( cd "$d" && node /Users/agalanov/Code/gco-devkit/tools/gco-doctor/dist/cli.js ) ; \
  docker compose -f "$d/compose.yaml" config >/dev/null && echo "compose OK $d"
done

# F1 — d1-migrate has no --persist-to; worker reads a different volume path
grep -n "persist" tools/d1-migrate/src/cli.ts                                 # expect: none
grep -n "wrangler-state" /tmp/gco-parity-audit/worker-plus-d1/compose.yaml     # root vs /api subpath

# F2 — go service requires DB_*/AUTH_*; compose injects nothing
grep -n "required" /tmp/gco-parity-audit/go-only/server/api/pkg/config/config.go
grep -nA2 "go-api:" /tmp/gco-parity-audit/go-only/compose.yaml                 # no environment:

# F3 — worker + go both route /api
grep -n "PathPrefix" /tmp/gco-parity-audit/full-stack/compose.yaml

# F4 — frontend Dockerfile COPY packages/ but no packages/ dir
sed -n '19p' /tmp/gco-parity-audit/frontend-only/frontend/main/Dockerfile
ls /tmp/gco-parity-audit/frontend-only/packages 2>&1                          # no such dir

# F6 — smoke test hits /edge/health for a worker routed at /api
grep -n "health\|goto" /tmp/gco-parity-audit/single-worker/e2e/smoke.e2e.test.ts

# F11 — orval.config.ts vs orval-codegen.mjs name drift
grep -n "edge\|api" /tmp/gco-parity-audit/single-worker/edge/workers/api/orval.config.ts
grep -n "edge" /tmp/gco-parity-audit/single-worker/edge/workers/api/scripts/orval-codegen.mjs

# F5 — both postgres host ports default to 5432
grep -n "POSTGRES.*PORT" /tmp/gco-parity-audit/multi-postgres/compose.yaml
```
