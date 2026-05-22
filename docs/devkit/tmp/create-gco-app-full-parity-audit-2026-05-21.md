# create-gco-app Full Parity Audit (2026-05-21)

Scope: 14 scenarios covering every supported `--components` shape, scaffolded via
`pnpm -C tools/create-gco-app scaffold:dev`, copied to `/tmp/gco-parity-audit/<slug>/`.
Compared to `/Users/agalanov/Code/new-project-template/` where applicable, plus
internal-consistency checks for multi-instance scenarios.

Builds on the root-only review (`create-gco-app-root-only-parity-review-2026-05-21.md`);
does not re-litigate items already triaged there.

Each finding carries a **Recommended:** line pointing at one of its mitigation options.
The annotations are intentionally one-shot — a future fix pass can act on them without
re-reading every option. Findings that depend on a cross-cutting decision reference a
theme letter from the "Decisions required" table immediately below.

## Decisions made (themes spanning multiple findings)

Locked in 2026-05-21. Each theme drives several findings; per-finding "Recommended"
annotations below reflect these choices.

| Theme | Decision | Findings driven |
|-------|----------|-----------------|
| **A** | Keep the per-project OpenAPI spec at root in `packages/openapi/`. Scaffold a minimal `packages/openapi/` (with `config.yaml`, `server.yaml`, `edge.yaml`, `common.yaml` stubs + a README), gated on `it.hasComponentType.worker \|\| it.hasComponentType.go`. All existing consumers (Dockerfiles, orval, Makefile, compose volume, lefthook glob) keep their paths and start working. | #1, #22, #38, plus the `COPY packages/` line in every Dockerfile, the go service's compose mount, and the lefthook `openapi-codegen-check` glob |
| **B** | Type-scoped component names + `<type>-<name>` componentId. Component `package.json` `name` becomes `@frontend/<name>` / `@worker/<name>` / `@go/<name>` (already the pattern for `@d1/<name>` / `@postgres/<name>`). Compose service keys, release-please componentId, and CI concurrency groups all use `<type>-<name>` (`worker-api`, `go-api`). Cross-type same-name (`worker:api` + `go:api`) becomes unambiguous everywhere. | #6, #7, #32 |
| **C** | **Multi-D1 supported.** Typical shape: multiple workers each with a dedicated D1. Worker↔D1 binding must be explicit (NOT first-D1-wins). Mechanism: surface `databases: ["<dbName>"]` per worker in `.gco.spec.json`, accept it at create time via a syntax like `worker:api[d1=main],worker:edge[d1=audit]` (or via post-scaffold `add binding`). Worker `wrangler.toml.eta`, `package.json.eta`, `env.ts.eta`, `eslint.config.js.eta`, `tests/architecture.*` iterate the worker's declared D1s; binding names follow `DB_<DBNAME>` to extend the existing single-`DB` convention. | #9, #13, #20, #21 |
| **D** | **Multi-postgres supported** with the same shape as multi-D1: per-DB container. `ensurePostgresService` becomes per-DB (`postgres-main`, `postgres-analytics`), each with its own `POSTGRES_DB` + `pgdata-<name>-dev` volume + healthcheck. Each `postgres-migrate-<name>` connects to its own container via `DB_URL`. Go services that bind a postgres DB read it from manifest (parallel to worker↔D1). | #15, #16 (postgres-injection half) |
| **E** | **Stateless go is a first-class mode.** Stop auto-injecting `postgres` from the go branch in `compose.ts`. A go component without a declared `postgres:*` resource is a compute-only service: no `DB_PRIMARY_URL` / `DB_REPLICA_URL` env, no postgres service, no migrate-ready dependency. The bound case (`go:api,postgres:main` or explicit binding) keeps current behavior. | #16 |
| **F** | **DBs stay out of release-please.** D1 and postgres packages are `"private": true`; workspace consumers use `workspace:*` which ignores `version`. Extract a shared `afterAdd` step that all three flows (`addComponent`, `addDatabase`, `addSchema`) call so the asymmetry is structural, not accidental — the release-please hook opts out for DB types but the seam is in place if that flips later. | #24 (+ #26 unaffected by F itself) |
| **G** | **Path-based routing** for all frontends: `Host(\`localhost\`) && PathPrefix(\`/<name>\`)` per frontend, uniform (no special-case for the "first" frontend). Astro `base: '/<name>'` per frontend in `astro.config.ts.eta`. Production: single Cloudflare Pages project per project (not per frontend); a CF Worker performs path-based routing. `CLOUDFLARE_PAGES_PROJECT_NAME` stays a single var. `psi.config.json.eta` targets `https://<domain>/<name>` per frontend. | #2 (frontend half), #29, #33 (frontend half) |

Backend service routing (workers, go) is also path-based via `PathPrefix(\`/<name>\`)` —
not part of theme G's open decision but recommended for consistency in #2.

## Resolution summary (2026-05-22)

All 43 findings have been processed. **43 RESOLVED, 0 DEFERRED.**

- **Resolved**: #1 – #43, inclusive.
- #34 (conditional `CREATE SCHEMA` comment) is resolved in
  `postgres-schema/schema.sql.eta` via a `<% if (it.schemaName === 'public') %>`
  branch: `public` renders "no `CREATE SCHEMA` statement is needed"; named
  schemas render the prefix instruction.

Out-of-PR scope cuts (also referenced in Phase-1 decisions below):
- Inline `worker:api[d1=main]` create-time syntax for explicit binding — deferred to
  a follow-up. Post-scaffold `add binding <component> <db>` is the supported path.
- Multi-postgres-per-go (one go service binding multiple postgres DBs) — out of
  scope; one go service binds at most one postgres today (implicit single-DB
  binding when exactly one of the matching type exists).

## Phase-1 implementation decisions (locked 2026-05-21, Phase 1 of implementation)

The audit's "Open questions" section was reviewed in Phase 1 of implementation; the
following concrete decisions resolve the items that themes C/E left under-specified.

- **Component manifest extension.** `Component` (in `src/manifest/read.ts`) gains an
  optional `databases?: string[]` field listing the DB names this component is bound
  to. Workers list D1 names; go services list postgres names. Empty/missing field +
  exactly-one-DB-of-matching-type-exists triggers implicit binding; otherwise the
  component remains unbound (no auto-pick on ambiguity).
- **CLI surface — `create`.** No inline `worker:api[d1=main]` syntax in this PR.
  `create` ships with implicit single-DB binding only (theme C/E unambiguous case).
  If a user runs `create ... --components worker:api,worker:edge,d1:main,d1:audit`
  (ambiguous: 2 workers, 2 D1s, no explicit binding), both workers scaffold with
  `databases: []` and must be bound via `add binding` post-creation.
- **CLI surface — `add binding`.** New subcommand:
  `add binding <component-name> <db-name>` (component-type and db-type are inferred
  from the existing manifest — worker→d1, go→postgres). Mutates
  `.gco.spec.json.components[i].databases` to include `<db-name>`, then re-renders
  affected templates (worker wrangler.toml, package.json, env.ts, eslint.config.js,
  architecture tests; go env/compose) via the shared `afterAdd` seam from theme F.
- **Validation.** Cross-type bindings (e.g. `add binding worker-foo postgres-main`)
  are rejected with a clear error. Non-existent DB references in either the manifest
  or the CLI args are rejected at validate time.
- **Binding-name convention.** `DB_<DBNAME>` (uppercased) on the worker side; for
  go, `DB_PRIMARY_URL`/`DB_REPLICA_URL` continue to point at the single bound
  postgres (multi-postgres-per-go is out of scope for this PR — error if attempted).

## Summary

Root-only and single-of-anything scaffolds are close to functional but ship multiple
**broken-on-first-`pnpm install`-or-`docker compose up`** files (frontend `BaseLayout`
import, `e2e` barrel, every Dockerfile's `COPY packages/`, frontend Dockerfile path
hardcoding, go `go.sum`, worker `wrangler.toml` D1 binding fallback). The new generator
correctly handles workspace / lefthook / release-please / per-component CI files.

The bigger gaps surface in **multi-instance and composition** scenarios. Every
multi-instance shape (frontend, worker, go) has the same Traefik routing collision:
`buildXService` emits a hardcoded type-wide rule (`Host(\`localhost\`)`, `PathPrefix(\`/edge\`)`,
`PathPrefix(\`/api\`)`) without per-component differentiation, so the second instance is
unreachable. `worker:api` + `go:api` silently drops the go service from `compose.yaml`
(name-keyed dedup). Multi-postgres has no design at the container level — all migrate
services race against the same shared `app_dev` DB. Worker↔D1 wiring assumes "exactly one
D1 named `main` with a `public` schema" everywhere — anything else degrades silently.
`addDatabase` / `addSchema` skip the cross-cutting hooks `addComponent` calls.

## Scenario matrix actually audited

| Slug                  | `--components` spec                               | Baseline                    | Verdict                          |
|-----------------------|---------------------------------------------------|-----------------------------|----------------------------------|
| root-only             | `none`                                            | legacy root                 | covered by prior review          |
| single-worker         | `worker:api`                                      | `cloudflare/workers/api/`   | major gaps                       |
| worker-plus-d1        | `worker:api,d1:main`                              | + `cloudflare/d1/main/`     | major gaps                       |
| multi-worker          | `worker:api,worker:edge`                          | consistency only            | major gaps                       |
| go-only               | `go:api`                                          | `backend/api/`              | major gaps                       |
| multi-go              | `go:api,go:worker`                                | consistency only            | major gaps                       |
| frontend-only         | `frontend:main`                                   | `frontend/`                 | major gaps                       |
| multi-frontend        | `frontend:main,frontend:admin`                    | consistency only            | major gaps                       |
| single-postgres       | `go:api,postgres:main`                            | legacy backend + compose    | major gaps                       |
| multi-postgres        | `go:api,postgres:main,postgres:analytics`         | consistency only            | major gaps                       |
| one-schema-d1         | `worker:api,d1:main`                              | duplicate of worker-plus-d1 | byte-identical to worker-plus-d1 |
| multi-schema-d1       | `worker:api,d1:main,d1:audit` (2 d1s)             | consistency only            | major gaps                       |
| true-multi-schema-d1¹ | `worker:api,d1:main` then `add schema main audit` | consistency only            | minor gaps                       |
| full-stack            | `frontend:main,worker:api,go:api,d1:main`         | `new-project-template/`     | major gaps                       |

¹ Added because the `multi-schema-d1` spec actually creates two D1 databases, not one D1
with multiple schemas. `true-multi-schema-d1` was constructed by running the `add schema`
CLI on a `worker:api,d1:main` scaffold, which is the only path that exercises
`addSchema()`.

`one-schema-d1` and `worker-plus-d1` produce byte-identical output (`diff -rq` empty).
Treat as one.

## Findings

### Severity legend

Critical · breaks first install / first `docker compose up` / first quality run.
High · breaks a documented user workflow.
Medium · degrades behavior, silently bypasses a guard, or misleads.
Low · cosmetic, parity-preserved, or pure decision item.

---

### 1. Every component Dockerfile copies a non-existent `packages/` dir; go compose mounts it

Severity: Critical · Classification: Likely gap

- **Scenarios:** all except root-only (root-only has no Dockerfile).
- **Where:**
    - `tools/create-gco-app/templates/components/worker/Dockerfile.eta:19` — `COPY packages/ ./packages/`
    - `tools/create-gco-app/templates/components/frontend/Dockerfile:19` — same
    - `tools/create-gco-app/templates/databases/d1/Dockerfile.eta:11` — `COPY packages/ packages/`
    - `tools/create-gco-app/templates/databases/postgres/Dockerfile.eta:19` — `COPY packages/ packages/`
    - `tools/create-gco-app/src/scaffold/project-files/compose.ts:126` — go service
      `volumes: ['./packages/openapi:/packages/openapi:ro']`
    - `tools/create-gco-app/templates/components/worker/orval.config.ts:5` —
      `inputPath: '../../../packages/openapi/dist/edge.yaml'`
    - `tools/create-gco-app/templates/components/go/Makefile:18-19` — references
      `../../packages/openapi/dist/server.yaml`
    - Lefthook `openapi-codegen-check.glob: packages/openapi/{config,server,edge,common}.yaml`
- **Observation:** Legacy `packages/*` workspace was migrated to `@galanov-and-co/*` catalog
  deps in `gco-devkit`. The per-project `packages/openapi/` (the OpenAPI spec) was never
  given a new home but every consumer still references it. `docker compose build` fails
  with `COPY failed: stat packages: file does not exist`; on the go service the bind-mount
  silently creates an empty host dir but yields no spec inside the container.
- **Why it matters:** `pnpm stack:up` is fundamentally broken for any scenario with
  components. Same class as root-only finding #3 (unconditional `openapi:codegen`) but on
  the Docker / mount / Make / lefthook glob side, which the prior review didn't surface.
- **Mitigation options:**
    1. Scaffold a minimal `packages/openapi/` (empty yaml stubs + `.gitkeep`) at create time
       and keep current refs.
    2. Drop the `packages/` references entirely; move OpenAPI specs into component dirs
       (`<componentPath>/openapi/`) and have orval/oapi-codegen read locally.
    3. Make the `COPY packages/` line conditional on `it.hasComponentType.worker ||
     it.hasComponentType.go` AND scaffold the dir under the same gate.
- **Recommended:** Option 1 (scaffold a minimal `packages/openapi/` at create time,
  gated on `it.hasComponentType.worker || it.hasComponentType.go`). Per **theme A**.
  Ship stubs for `config.yaml`, `server.yaml`, `edge.yaml`, `common.yaml` plus a README;
  every existing consumer path becomes valid. Lockfile entry needed because the dir is
  referenced in lefthook glob + compose mount + every Dockerfile.

---

### 2. Multi-instance Traefik routing collision (frontend / worker / go)

Severity: Critical · Classification: Likely gap

- **Scenarios:** multi-frontend, multi-worker, multi-go.
- **Where:**
    - `tools/create-gco-app/src/scaffold/project-files/compose.ts:56-61` (`buildFrontendService`)
      emits `Host(\`localhost\`)` + `priority=1` for every frontend.
    - `compose.ts:88` (`buildWorkerService`) emits `PathPrefix(\`/edge\`)` for every worker.
    - `compose.ts:123` (`buildBackendService`) emits `PathPrefix(\`/api\`)` for every go service.
    - Confirmed in outputs: `/tmp/gco-parity-audit/multi-{frontend,worker,go}/compose.yaml`
      — both instances share identical Traefik labels.
- **Observation:** No router rule references `component.name`. Two identical Traefik routers
  with identical priority resolve in implementation-defined order; the loser is unreachable.
  `docker compose config` does not flag the collision.
- **Why it matters:** Multi-instance is the documented scaling story; today only the first
  instance of each type is reachable.
- **Mitigation options:**
    1. Path-based: `PathPrefix(\`/<name>\`)` for every component; matches the existing
       frontend/api/edge naming convention and is self-routing.
    2. Host-based: `Host(\`<name>.localhost\`)` for frontends, `Host(\`api.localhost\`)` etc.
     Requires `/etc/hosts` docs.
    3. Surface a per-component `route` field in `.gco.spec.json` and read it in
       `buildXService`.
- **Recommended:** Option 1 (path-based `PathPrefix(\`/<name>\`)` for ALL three types).
  Per **theme G** — uniform across frontends; no special-case for "first". Workers and
  go services get the same shape, deriving the prefix from `componentName` instead of
  the hardcoded `/edge` / `/api`. Frontends additionally need `base: '/<name>'` in
  their `astro.config.ts.eta` so assets resolve correctly.

---

### 3. Frontend Dockerfile is non-templated, hardcodes `frontend/` (no name segment)

Severity: Critical · Classification: Likely gap

- **Scenarios:** frontend-only, multi-frontend, full-stack.
- **Where:**
    - `tools/create-gco-app/templates/components/frontend/Dockerfile` (no `.eta`)
    - Lines `22, 25/33/50, 30/49, 35/52, 40` all hardcode `frontend/` rather than
      `frontend/<name>/`.
    - Compose wires `dockerfile: ${component.path}/Dockerfile` (compose.ts:53) — so the
      Dockerfile is copied verbatim into both `frontend/main/Dockerfile` AND
      `frontend/admin/Dockerfile`, but its internal paths point at `frontend/`.
- **Observation:** `COPY frontend/package.json ./frontend/package.json` doesn't find the
  package (which lives at `frontend/main/package.json`); `pnpm install --filter
  ./frontend...` filters from a non-package path; `WORKDIR /app/frontend` doesn't match
  the compose `develop.watch` target (`/app/frontend/main/src`).
- **Why it matters:** Even setting aside `packages/` (finding #1), `docker compose build
  main` fails. The frontend service is dead-on-arrival in every scaffold with a frontend.
- **Mitigation options:**
    1. Rename to `Dockerfile.eta` and parameterize on `it.componentPath`.
    2. Replace per-component Dockerfiles with a single project-root Dockerfile that takes
       `WORKSPACE_PATH` as a build arg; compose `args` carries it.
    3. Use a shared Dockerfile shipped from `gco-devkit` (matches the workflows pattern).
- **Recommended:** Option 1 (rename to `.eta`, parameterize on `it.componentPath`).
  Mirrors the working worker pattern; lowest blast radius.

---

### 4. Postgres Dockerfile expects project-root build context but compose builds with `db.path` context

Severity: Critical · Classification: Likely gap

- **Scenarios:** single-postgres, multi-postgres.
- **Where:**
    - Dockerfile: `tools/create-gco-app/templates/databases/postgres/Dockerfile.eta:16-22`
      expects `COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./`, `COPY packages/`,
      `COPY <%= it.dbPath %>/ ./<%= it.dbPath %>/` — i.e. project-root context.
    - Compose builder: `tools/create-gco-app/src/scaffold/project-files/compose.ts:263-276`
      (`buildPostgresMigrateService`) sets `context: db.path` (e.g. `server/postgres/main`).
    - Compare D1: `compose.ts:253-261` (`buildD1MigrateService`) uses `context: '.'` +
      `dockerfile: ${db.path}/Dockerfile`.
    - Output: `/tmp/gco-parity-audit/single-postgres/compose.yaml:38-40`.
- **Observation:** `docker compose build postgres-migrate-main` fails at the first `COPY` —
  none of `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `packages/`, or
  `server/postgres/main/` exist inside the `server/postgres/main/` build context.
- **Why it matters:** Single-postgres and multi-postgres cannot run `pnpm stack:up`.
- **Mitigation options:**
    1. Mirror D1: `context: '.'` + `dockerfile: ${db.path}/Dockerfile`. One-line fix in
       `buildPostgresMigrateService`.
    2. Rewrite the Dockerfile to assume `db.path` context (no workspace deps).
- **Recommended:** Option 1 (mirror D1's `context: '.'` + `dockerfile: ${db.path}/Dockerfile`).
  One-line fix in `buildPostgresMigrateService`; the Dockerfile is already written for
  project-root context.

---

### 5. Postgres resources are excluded from pnpm workspace yet their Dockerfile uses workspace filter + `catalog:` deps

Severity: Critical · Classification: Likely gap

- **Scenarios:** single-postgres, multi-postgres.
- **Where:**
    - Workspace skip: `tools/create-gco-app/src/scaffold/project-files/workspace.ts:62-67`
      (`if (db.type === 'postgres') return;`).
    - Dockerfile: `tools/create-gco-app/templates/databases/postgres/Dockerfile.eta:26-28`
      runs `pnpm install --frozen-lockfile --filter "@postgres/<%= it.dbName %>"`.
    - Package: `tools/create-gco-app/templates/databases/postgres/package.json.eta:14`
      declares `"@galanov-and-co/postgres-migrate": "catalog:"`.
- **Observation:** Even with finding #4 fixed, the filter `@postgres/main` can't match
  (no workspace entry) and `catalog:` references can only be resolved by workspace
  packages.
- **Why it matters:** Postgres resources are dead-on-arrival regardless of compose context.
- **Mitigation options:**
    1. Drop the postgres-skip in `updateWorkspaceForDatabase`; let postgres dirs join the
       workspace like D1.
    2. Rewrite the Dockerfile to not use pnpm — install goose directly, bind-mount the
       migrations dir, drop catalog deps.
    3. Add a workspace-package whose only purpose is the migration runner, decoupled from
       pg dirs.
- **Recommended:** Option 1 (drop the postgres-skip; treat postgres like D1). The "skip"
  was the original gap, not the intent. Matches what the rest of the system already
  assumes.

---

### 6. `worker:<name>` + `go:<name>` silently drops the go service from `compose.yaml`

Severity: Critical · Classification: Likely gap

- **Scenarios:** full-stack (worker:api + go:api).
- **Where:**
    - Duplicate check: `tools/create-gco-app/src/add.ts:97-105` keys on `type + name`, so
      `worker:api + go:api` is allowed.
    - Compose adds: `compose.ts:331` (worker) and `:353` (go) both gate on
      `!serviceKeyExists(services, component.name)`. Service keys are flat.
    - Order: `create.ts:437-442` adds worker first (after frontend), then go.
    - Output: `/tmp/gco-parity-audit/full-stack/compose.yaml` — only one `api` service
      (the worker). Postgres is added but nothing depends on it (orphan service + orphan
      `pgdata-dev` volume).
- **Observation:** The worker `api` claims the compose service key `api`; when `go:api`
  is added next, `serviceKeyExists` returns true, the go branch silently skips its
  `services.add(...)`. No warning. `e2e/smoke.e2e.test.ts` still emits the `/api/health`
  go test (gated on spec, not compose state).
- **Why it matters:** Full-stack — the highest-value scenario — silently produces a
  broken stack. The smoke test fails on first run because there's no service answering
  `/api/health`.
- **Mitigation options:**
    1. Reject same-name across types at `addComponent` time (validation error in `create.ts`
       and `commands/add.ts`).
    2. Namespace service keys by type in compose: `worker-api`, `go-api`. Cascades through
       release-please componentId, workflow names, CI concurrency groups.
    3. Allow duplicate names but error in compose-emission when the key collision is
       detected.
- **Recommended:** Option 2 (namespace service keys by type: `worker-api`, `go-api`).
  Per **theme B**. Cascades through compose service keys, traefik label keys (matches
  finding #2 path prefix), release-please componentId (finding #7), and CI concurrency
  groups. No same-name validation needed because there's no collision anymore.

---

### 7. Same-name worker + go produces colliding release-please tags and CI concurrency groups

Severity: Critical · Classification: Likely gap

- **Scenarios:** full-stack (compound of finding #6).
- **Where:**
    - `tools/create-gco-app/src/scaffold/project-files/release-please.ts:18-21` —
      `componentId` returns the last path segment: `edge/workers/api → api`, `server/api → api`.
    - Output: `/tmp/gco-parity-audit/full-stack/.github/release-please-config.json:5-15` —
      both packages have `"component": "api"`. With `include-component-in-tag: true` both
      produce tags `api-vX.Y.Z`.
    - CI: `templates/.github/workflows/worker/ci.yml.eta:23` and `go/ci.yml.eta:21` both
      use `group: <%= it.componentName %>-${{ github.ref }}` with `cancel-in-progress: true`.
- **Observation:** Even if compose were fixed (finding #6), release-please tags collide
  (one release succeeds, the other fails or overwrites). On any PR that touches both
  surfaces, one workflow cancels the other via the shared concurrency group.
- **Why it matters:** Silent CI failures + possible release-notes data loss.
- **Mitigation options:**
    1. Use `<type>-<name>` as componentId when name collides across types.
    2. Always use `<type>-<name>` (predictable, no special-case logic).
    3. Disallow same-name across types at validation time (paired with finding #6 fix 1).
- **Recommended:** Option 2 (always use `<type>-<name>` as componentId). Per **theme B**.
  Change `componentId()` in `release-please.ts:18-21` from `parts[parts.length - 1]` to
  `${component.type}-${component.name}`. Pairs with #6's compose-key namespacing — both
  use the same `<type>-<name>` convention.

---

### 8. Worker `wrangler.toml.eta` emits D1 binding blocks unconditionally, with literal fallback `main`

Severity: Critical · Classification: Likely gap

- **Scenarios:** single-worker, multi-worker.
- **Where:**
    - `tools/create-gco-app/templates/components/worker/wrangler.toml.eta:44-82` — three
      `[[d1_databases]]` blocks (top-level + env.staging + env.production), all emitted
      unconditionally, all defaulting to `'main'` if no D1.
    - Confirmed in `/tmp/gco-parity-audit/single-worker/edge/workers/api/wrangler.toml:78-82`
      — single-worker (no D1) ships with `database_name = "main-db"`,
      `migrations_dir = "../../d1/main/public/migrations"` pointing at a path that doesn't
      exist.
- **Observation:** Single-worker `wrangler.toml` is byte-identical to worker-plus-d1's
  `wrangler.toml` (binding-wise) — same class as the resolved root `openapi:codegen` bug.
  At `wrangler dev`, miniflare errors on the missing migrations dir.
- **Why it matters:** Bare worker scaffold cannot start.
- **Mitigation options:**
    1. Wrap the three D1 blocks in `<% if (d1) { %>` / `<% } %>`.
    2. Always emit `[[d1_databases]]` but only when `it.databases` is non-empty; produce
       one block per D1.
    3. Move D1 binding emission into a runtime `wrangler.toml` update step
       (`updateWrangler`) parallel to compose / workspace updates.
- **Recommended:** Option 2 (always emit `[[d1_databases]]` but only when the worker
  has declared D1s — produce one block per bound D1, with binding `DB_<DBNAME>`). Per
  **theme C** — multi-D1 supported with explicit worker↔D1 binding. The unconditional
  emission becomes: iterate the worker's `databases` list (from manifest), emit zero
  blocks if empty, N blocks if N D1s bound. Migrations path becomes
  `../../d1/<%= d.name %>/public/migrations` per D1.

---

### 9. Worker references only the FIRST D1; other D1s have no binding, no workspace dep, no env slot

Severity: Critical · Classification: Likely gap

- **Scenarios:** multi-schema-d1 (2 d1s), true-multi-schema-d1 (1 d1 with 2 schemas), full-stack.
- **Where:**
    - `templates/components/worker/wrangler.toml.eta:44` —
      `const d1 = it.databases && it.databases.find(db => db.type === 'd1')` (first match).
    - `templates/components/worker/package.json.eta:33-36` — same `find()` adds only one
      `@d1/<name>: workspace:*` dep.
    - `templates/components/worker/src/env.ts:7-15` — Zod schema declares single
      `DB: z.custom<D1Database>()`.
    - `templates/components/worker/Dockerfile.eta:20-23` — DOES iterate all D1s (correct).
- **Observation:** For multi-schema-d1, the `audit` DB has no `[[d1_databases]]` block in
  the worker, no `@d1/audit` workspace dep, no `DB_AUDIT` Zod slot. Worker can't read
  from the second DB. Binding name is also singular `"DB"` — there is no naming
  convention to extend.
- **Why it matters:** Multi-D1 support is silently degraded to first-D1-only. Same shape
  for `addSchema`: the worker is never re-templated when a schema is added.
- **Mitigation options:**
    1. Iterate `it.databases` in the worker `wrangler.toml.eta` and `package.json.eta` and
       emit one binding per DB. Pick a naming convention (`DB_<NAME>` or `DB_<NAME>_<SCHEMA>`).
    2. Make worker↔D1 binding explicit in the manifest (`.gco.spec.json.components[i].d1Bindings`)
       and surface it in a CLI prompt.
    3. Disallow `>1` D1 per project at validation time; require multiple schemas in a
       single D1 instead.
- **Recommended:** Option 2 (manifest-driven worker↔D1 binding) PLUS option 1
  (iterate `it.databases` per-worker). Per **theme C** — multi-D1 supported with
  explicit ownership. Add `databases: ["<dbName>", ...]` to `.gco.spec.json.components[i]`
  for worker components; accept it at create time via CLI syntax
  (`worker:api[d1=main],worker:edge[d1=audit]`) or post-scaffold `add binding`. Worker
  templates (`wrangler.toml.eta`, `package.json.eta`, `env.ts.eta`) iterate the worker's
  bound D1s. Binding naming convention: `DB_<DBNAME>` (extends current single `DB`).
  Note: `d1-migrate`'s `DB_<SCHEMA>` (per-schema) lives at the D1 package level and is
  unaffected.

---

### 10. Frontend `BaseLayout.astro` and `seo-validation.ts` import `src/utils/seo.ts` that the template never ships

Severity: Critical · Classification: Likely gap

- **Scenarios:** frontend-only, multi-frontend, full-stack.
- **Where:**
    - `tools/create-gco-app/templates/components/frontend/src/layouts/BaseLayout.astro.eta:3`
      — imports `formatTitle`, `createWebPageSchema`, `getOGImagePath` from `'../utils/seo.ts'`.
    - `tools/create-gco-app/templates/components/frontend/scripts/seo/seo-validation.ts:8`
      — imports `validateSEOData` from `'../../src/utils/seo.ts'`.
    - Template `src/` tree has no `utils/` directory; legacy `frontend/src/utils/seo.ts`
      exists in `/Users/agalanov/Code/new-project-template/frontend/src/utils/`.
- **Observation:** Adjacent imports for `og-image-options.ts`, `src/og/endpoints/*`,
  `src/pages/og/[...route].png.ts`, `src/config/templates/wrangler.template.toml`, and
  `src/assets/brand/logo.svg`/`fonts/*` are also missing — they form a coherent OG/SEO
  chain that was dropped in migration but whose imports remained.
- **Why it matters:** `pnpm dev`, `pnpm build`, `pnpm lint:astro`, `pnpm seo:check`,
  `pnpm mode:static`, `pnpm mode:ssr` all fail immediately. Every frontend scaffold is
  unbuildable.
- **Mitigation options:**
    1. Restore the missing source files from legacy (`src/utils/seo.ts`,
       `src/utils/og-image-options.ts`, `src/og/`, `src/pages/og/`, `src/assets/`).
    2. Simplify `BaseLayout.astro.eta` to remove SEO/OG imports; ship a minimal "blank
       layout" template.
    3. Move SEO/OG primitives into a `@galanov-and-co/astro-seo` catalog package and import
       from there.
- **Recommended:** Option 1 (restore the missing source files from legacy). Looks like
  an accidental drop — consumers were ported but their inputs were not. Option 3 is
  cleaner long-term but a bigger lift.

---

### 11. Frontend `vitest.{unit,integration}.setup.ts` import test files that don't exist

Severity: Critical · Classification: Likely gap

- **Scenarios:** frontend-only, multi-frontend, full-stack.
- **Where:**
    - `templates/components/frontend/vitest.unit.setup.ts:4` → `./tests/setup/browser-mocks`
    - `templates/components/frontend/vitest.integration.setup.ts:6,7` →
      `./tests/integration/__fixtures__/handlers`, `./tests/setup/browser-mocks`
    - Template `tests/` only ships `tests/helpers/vitest-helpers.ts`.
- **Observation:** Setup files reference paths the template doesn't produce.
- **Why it matters:** `pnpm test:unit` and `pnpm test:integration` fail with
  module-not-found before any test runs; lefthook `<name>-test-unit` fails on every
  src-touching commit.
- **Mitigation options:**
    1. Ship `tests/setup/browser-mocks.ts` and `tests/integration/__fixtures__/handlers.ts`
       with sensible defaults.
    2. Remove the import lines from setup files; let users add them when needed.
    3. Move common test setup into a `@galanov-and-co/frontend-test-config` catalog
       package.
- **Recommended:** Option 1 (ship the missing test files). Same accidental-drop pattern
  as #10.

---

### 12. `e2e/page-objects/index.ts` exports `HomePage` that doesn't exist

Severity: Critical · Classification: Likely gap

- **Scenarios:** all (e2e/ is always scaffolded from `templates/root/e2e/`).
- **Where:**
    - `tools/create-gco-app/templates/root/e2e/page-objects/index.ts:9` — `export
    { HomePage } from './HomePage.js'`.
    - Template directory has only `BasePage.ts` and `index.ts`; no `HomePage.ts`.
- **Observation:** Every scaffold ships an e2e barrel re-export of a class that doesn't
  exist.
- **Why it matters:** `pnpm -F e2e lint:tsc` (and any lefthook-equivalent) fails on
  first `pnpm install && pnpm quality:local` for every scaffold, including root-only.
- **Mitigation options:**
    1. Add `templates/root/e2e/page-objects/HomePage.ts` with a minimal class.
    2. Drop the `HomePage` re-export from `index.ts`.
    3. Make the barrel conditional on whether a homepage page-object is scaffolded (no-op
       if not).
- **Recommended:** Option 1 (ship a minimal `HomePage.ts`). The smoke test in
  `templates/root/e2e/smoke.e2e.test.ts.eta` plausibly wants to use it; restoring keeps
  the page-object pattern visible to users.

---

### 13. Worker `env.ts` hardcodes a required `DB: D1Database` binding regardless of D1 presence

Severity: Critical · Classification: Likely gap

- **Scenarios:** all worker scenarios; broken in single-worker, multi-worker.
- **Where:**
    - `templates/components/worker/src/env.ts:7-15` — `envSchema = z.object({ DB:
    z.custom<D1Database>(...) })` + `AppBindings.Variables.d1: D1Database` orphan slot.
    - File is plain `.ts` (no Eta), copied verbatim to every worker.
- **Observation:** Required `DB` binding declared even when no D1 exists; the env
  validator throws on first request in single-worker and multi-worker (no D1 binding
  available). Tests pass only because integration tests mock `DB`.
- **Why it matters:** Bare worker scaffold is non-functional at first `wrangler dev`.
- **Mitigation options:**
    1. Rename to `env.ts.eta` and gate `DB` declaration on `it.databases.find(...)`.
    2. Make `DB` optional in the Zod schema; rely on runtime checks where D1 is needed.
    3. Pair with finding #9: emit one Zod slot per D1 binding (`DB_<NAME>`).
- **Recommended:** Option 3 (rename to `env.ts.eta`, iterate the worker's bound D1s,
  emit one Zod slot per binding: `DB_<DBNAME>: z.custom<D1Database>()`). Per **theme C**.
  When the worker has zero D1s, the Zod schema has zero D1 slots; `AppBindings.Variables.d1`
  becomes per-binding too (or dropped if d1-session middleware is gated).

---

### 14. Go Dockerfile expects `go.sum` that scaffold never generates

Severity: Critical · Classification: Likely gap

- **Scenarios:** go-only, multi-go, single-postgres, multi-postgres, full-stack.
- **Where:**
    - `templates/components/go/Dockerfile:11` — `COPY go.mod go.sum ./`
    - Scaffolder generates `go.mod` (`go.mod.eta`) but no `go.sum`; no `go mod tidy` step
      in `createProject`.
- **Observation:** First `docker build` fails with `COPY failed: file not found in build
  context: go.sum`.
- **Why it matters:** First-time scaffold-and-run is broken until the user manually
  resolves go deps.
- **Mitigation options:**
    1. Run `go mod tidy` inside `createProject` for each go component before `runGitInit`.
    2. Ship a generated `go.sum` snapshot (verified against `go.mod.eta` deps) and update
       it on every dep bump.
    3. Make `COPY go.sum` tolerant (`COPY go.mod go.sum* ./`) and let `go mod download`
       create it inside the build.
- **Recommended:** Option 1 (run `go mod tidy` inside `createProject` for each go
  component before `runGitInit`). Produces a real `go.sum` that the user can commit;
  option 3 papers over the problem.

---

### 15. Multi-postgres has no per-DB design — all migrate services race on one shared `app_dev`

Severity: Critical · Classification: Needs decision

- **Scenarios:** multi-postgres.
- **Where:**
    - `compose.ts:269-270` — `buildPostgresMigrateService` hardcodes `DB_URL =
    postgres://app:dev_password@postgres:5432/app_dev?sslmode=disable`.
    - `compose.ts:285-303` — `ensurePostgresService` is a singleton.
    - Output: `/tmp/gco-parity-audit/multi-postgres/compose.yaml:38-65` — both
      `postgres-migrate-main` and `postgres-migrate-analytics` use the same `DB_URL`.
- **Observation:** Two migrate services race against the same DB, same schema (`public`),
  same `public.goose_version` table. There is no per-DB container, no per-DB initdb,
  no per-DB `POSTGRES_DB`.
- **Why it matters:** Multi-postgres is broken-by-default at a design level. Even with
  no migrations conflict, the scaffold doesn't reflect the user's intent.
- **Mitigation options:**
    1. One `postgres` container per DB resource (`postgres-main`, `postgres-analytics`).
    2. Single container with `POSTGRES_MULTIPLE_DATABASES` initdb script that creates each
       resource's DB on first boot.
    3. Reject multi-postgres at validation time with "use schemas within one DB" guidance.
- **Recommended:** Option 1 (per-DB container: `postgres-main`, `postgres-analytics`).
  Per **theme D** — multi-postgres supported with the same model as multi-D1 (each DB
  is its own resource). `ensurePostgresService` becomes `ensurePostgresService(db)`,
  emitting one container per `postgres:*` resource with its own `POSTGRES_DB =
  <db.name>_dev`, `pgdata-<name>-dev` named volume, and unique host-port (use
  `HOST_POSTGRES_<NAME>_PORT` with a per-DB default offset). `postgres-migrate-<name>`
  points at `postgres-<name>:5432/<name>_dev`.

---

### 16. Go components auto-spawn `postgres` without scaffolding postgres-migrate; first boot finds an unmigrated DB

Severity: High · Classification: Needs decision

- **Scenarios:** go-only, multi-go, full-stack.
- **Where:**
    - `compose.ts:348-368` — `case 'go'` always calls `ensurePostgresService(services)`.
    - No `ensurePostgresMigrateService` — only `addDatabase('postgres', ...)` adds one.
    - `templates/components/go/pkg/config/config.go:43-44` declares
      `AUTH_ISSUER_URL,required` AND go services connect to `postgres:5432/app_dev` on
      boot.
- **Observation:** `pnpm stack:up` for go-only starts postgres, then the api container
  connects but finds no schema; first query fails. Also `AUTH_*` env vars are required
  but not set in compose (parity-preserved from legacy).
- **Why it matters:** `--components go:api` without `--databases postgres:main`
  silently produces a non-functional stack. Symmetric for full-stack.
- **Mitigation options:**
    1. Auto-add a `postgres:main` DB resource when `go:*` is requested.
    2. Validation error: `go:*` requires a `postgres:*` resource.
    3. Document the requirement and let users compose explicitly.
- **Recommended:** New option (do NOT auto-add postgres; stop auto-injecting the
  `postgres` service from the go branch). Per **theme E** — stateless compute-only go
  is a first-class mode. Remove `ensurePostgresService(services)` from `compose.ts:349`
  (the go branch). Gate `DB_PRIMARY_URL` / `DB_REPLICA_URL` env injection on whether
  the go component has a bound postgres DB (manifest-driven, parallel to worker↔D1 from
  theme C). Bound case (`go:api,postgres:main` with explicit binding) keeps current
  behavior; unbound case emits a go service with no DB env at all.

---

### 17. Go `Makefile` is non-templated; hardcodes binary name, image tag, and DB URL to `api`

Severity: High · Classification: Likely gap

- **Scenarios:** multi-go (any second-go component).
- **Where:**
    - Template: `templates/components/go/Makefile` (no `.eta`).
    - Lines: `:9` (`DB_URL ?= …/api?sslmode=disable`), `:73` (`go build -o bin/api`),
      `:110` (`docker build -t api .`), `:26-34` (`/tmp/api-gen-check/...`).
    - Output: `/tmp/gco-parity-audit/multi-go/server/{api,worker}/Makefile` are byte-identical.
- **Observation:** Worker's `make build` produces `bin/api`; `make docker-build` tags
  `api:latest` — collides with the api service.
- **Why it matters:** Multi-go silently produces build artifact collisions.
- **Mitigation options:**
    1. Rename to `Makefile.eta` and parameterize binary name, image tag, DB URL,
       `/tmp/<name>-gen-check` dir on `componentName`.
    2. Move `make` targets into a single project-root `Makefile` that takes
       `SERVICE=<name>` as a parameter; per-component Makefiles become thin wrappers.
    3. Drop Makefile and replace with package-script-level commands (pnpm in workspace
       scripts, `make` as a fallback).
- **Recommended:** Option 1 (rename `Makefile.eta`, parameterize on `componentName`).
  Matches the same fix pattern as #3 / #18; least disruption.

---

### 18. Go `Dockerfile` is non-templated; hardcodes `/api` binary and `ENTRYPOINT ["api"]`

Severity: High · Classification: Likely gap

- **Scenarios:** multi-go (any second-go component); `target: production`.
- **Where:**
    - Template: `templates/components/go/Dockerfile:30,37,43,45` — `go build -o /api`,
      `COPY --from=build /api /usr/local/bin/api`, `EXPOSE 8080`, `ENTRYPOINT ["api"]`.
- **Observation:** Acceptable for dev (the dev stage runs `go run`), but production
  images for `api` and `worker` would both ship a `/usr/local/bin/api` binary.
- **Why it matters:** Multi-go cannot ship distinct production images. Operators expect
  `worker` to be its own command.
- **Mitigation options:**
    1. Rename to `Dockerfile.eta` and parameterize on `componentName`.
    2. Shared project-root Dockerfile with `SERVICE` build arg.
    3. Always name the binary `service` (no `componentName`) — uniform across components.
- **Recommended:** Option 1 (rename `Dockerfile.eta`, parameterize on `componentName`).
  Pairs with #17 and uses the same fix pattern as #3.

---

### 19. Both workers share the same `wrangler-state` volume and the same Cloudflare route pattern

Severity: High · Classification: Likely gap

- **Scenarios:** multi-worker.
- **Where:**
    - `compose.ts:91` (`buildWorkerService`) mounts `wrangler-state:/app/edge/.wrangler`
      for every worker.
    - `templates/components/worker/wrangler.toml.eta:30,57` — every worker's `routes =
    [{ pattern = "${env}.${domain}/edge/*" }]` (hardcoded `/edge/*`).
- **Observation:** Both workers' miniflare local state (D1, KV, R2, secrets) shares one
  named volume — clobbers between workers. Both workers deploy with the same Cloudflare
  route pattern; the second deploy stomps the first.
- **Why it matters:** Local state corruption + production deploy conflicts.
- **Mitigation options:**
    1. Per-worker named volume: `wrangler-state-<name>:/app/edge/.wrangler`.
    2. Same volume, per-worker subpath: `wrangler-state:/app/edge/.wrangler/<name>`.
    3. Per-worker route pattern derived from `componentName`: `/<name>/*` instead of
       `/edge/*`.
- **Recommended:** Options 2 + 3 (apply both — per-worker subpath inside the shared
  volume for local state isolation, AND per-worker Cloudflare route derived from
  `componentName`). Option 2 keeps the volume count low; option 3 mirrors finding #2.

---

### 20. Worker `eslint.config.js` + architecture tests hardcode `@d1/main/schema`

Severity: High · Classification: Likely gap

- **Scenarios:** all worker scenarios.
- **Where:**
    - `templates/components/worker/eslint.config.js:42` — `schemaPackage: '@d1/main/schema'`
    - `templates/components/worker/eslint.config.js:47-52` — `local/require-d1-session`
      enabled unconditionally.
    - `templates/components/worker/tests/architecture.unit.test.ts:25` — `SCHEMA_PACKAGE =
    '@d1/main/schema'`.
    - `templates/components/worker/tests/helpers/architecture.ts:37,81,92,109` —
      `/@d1\/main\/schema\S*/g`.
- **Observation:** Files are static (no Eta), copied verbatim regardless of D1 name or
  presence. Any project where the D1 is not named `main` silently has zero rule
  enforcement.
- **Why it matters:** A rename (`d1:main → d1:db`) silently turns the architecture
  test into a no-op without warning.
- **Mitigation options:**
    1. Rename the three files to `.eta` and interpolate the first D1's name.
    2. Read D1 name from `.gco.spec.json` at test/eslint time (runtime resolution).
    3. Make the architectural fitness test self-discovering: scan workspace for `@d1/*`.
- **Recommended:** Option 1 (rename the three files to `.eta`, iterate the worker's
  bound D1s — emit one `schemaPackage` entry per binding). Per **theme C** — multi-D1
  supported via manifest binding. If the worker is bound to zero D1s, drop the
  `local/require-d1-session` rule entirely; if N D1s, ESLint config carries N
  `schemaPackage` entries.

---

### 21. Worker test runtime helper uses legacy migrations path (`public/` missing)

Severity: High · Classification: Likely gap

- **Scenarios:** all worker scenarios.
- **Where:**
    - `templates/components/worker/tests/helpers/vitest-runtime-helpers.ts:36` —
      `readD1Migrations(path.join(projectRoot, '../../d1/main/migrations'))`.
    - New D1 layout: `<dbPath>/public/migrations`. `wrangler.toml.eta:82` DOES use
      `/public/migrations`.
- **Observation:** Drift between two scaffold files that should agree on D1 layout. The
  helper reads nothing; integration tests with schema dependencies fail.
- **Why it matters:** Integration tests silently run without migrations.
- **Mitigation options:**
    1. Rename helper to `.eta`; interpolate D1 name and append `/public/migrations`.
    2. Iterate `it.databases[d1].schemas` and read all schemas' migrations.
    3. Drop the hardcoded path; have d1-migrate expose a CLI flag the helper invokes.
- **Recommended:** Option 2 (iterate the worker's bound D1s × each D1's schemas; read
  all migrations). Per **theme C** — multi-D1 supported. The helper renders as `.eta`
  and iterates `worker.databases` × `db.schemas` to compose the migrations list.

---

### 22. Worker `orval.config.ts` is static and references non-existent `packages/openapi/dist/edge.yaml`

Severity: High · Classification: Likely gap

- **Scenarios:** all worker scenarios.
- **Where:**
    - `templates/components/worker/orval.config.ts:4-5` — `specName: 'workers-edge'`,
      `inputPath: '../../../packages/openapi/dist/edge.yaml'`.
    - Same file across multi-worker: byte-identical for both `api` and `edge` workers.
- **Observation:** Cascade of finding #1 (`packages/`) + specName hardcoded as
  `workers-edge` regardless of worker name. In multi-worker the `api` worker is
  configured as if it were "edge".
- **Why it matters:** `pnpm openapi:codegen` from worker dir fails. The pre-commit
  `openapi-codegen-check` lefthook hook never matches because its glob is on
  `packages/openapi/*.yaml`.
- **Mitigation options:**
    1. Rename to `orval.config.ts.eta`; interpolate `specName` and `inputPath` based on
       `componentName` / a per-component OpenAPI location.
    2. Move OpenAPI specs into per-component `<componentPath>/openapi/`; let orval read
       locally.
    3. Drop orval config entirely if codegen is meant to be a root-level concern.
- **Recommended:** Option 1 (rename to `orval.config.ts.eta`, parameterize `specName`
  on `componentName` and `inputPath` to point at root `packages/openapi/dist/<name>.yaml`).
  Per **theme A** — OpenAPI spec lives at root `packages/openapi/`. Per-worker
  `specName` distinguishes generated artifacts even when multiple workers share specs.

---

### 23. Frontend `Dockerfile` and worker `Dockerfile.eta` are not the only inconsistency: `lint:css`, `a11y`,
`performance:lighthouse`, `mode:static`/`mode:ssr` all reference files the template never ships

Severity: High · Classification: Likely gap

- **Scenarios:** frontend-only, multi-frontend, full-stack.
- **Where:**
    - `templates/components/frontend/package.json.eta:19` — `lint:css` runs stylelint with
      no `--config`; no `.stylelintrc.json` in template.
    - `package.json.eta:27` — `performance:lighthouse` invokes `lhci autorun
    --config=.lighthouserc.cjs`; no `.lighthouserc.cjs` in template.
    - `scripts/a11y/constants.ts:25` — references `.axe.json`; not in template.
    - `scripts/switch-frontend-mode.ts:89,354,371` — references `src/og/endpoints/`,
      `src/pages/og/`, `src/config/templates/wrangler.template.toml`; none in template.
- **Observation:** Legacy ships `/Users/agalanov/Code/new-project-template/frontend/.stylelintrc.json`
  (100 lines), `.lighthouserc.cjs` (68 lines), `.axe.json`; all dropped in migration
  while consumers remain.
- **Why it matters:** Documented user workflows (`pnpm a11y`, `pnpm
  performance:lighthouse`, `pnpm mode:ssr`) silently break or run without intended
  config.
- **Mitigation options:**
    1. Ship all four config files (`.stylelintrc.json`, `.lighthouserc.cjs`, `.axe.json`,
       `src/config/templates/wrangler.template.toml`) plus the missing OG sources.
    2. Move the configs into catalog packages and reference them via package paths.
    3. Drop the consumers (scripts, package.json entries) if the workflows are no longer
       supported.
- **Recommended:** Option 1 (ship the missing config files + OG sources from legacy).
  Same accidental-drop class as #10 / #11.

---

### 24. `addDatabase` and `addSchema` skip cross-cutting updates that `addComponent` calls

Severity: High · Classification: Needs decision

- **Scenarios:** multi-schema-d1, true-multi-schema-d1, full-stack (any with d1).
- **Where:**
    - `src/add.ts:194-252` (`addDatabase`) does not call `updateReleasePlease`,
      `updateReleasePleaseManifest`, `updateLefthook`, or `renderWorkflows`.
    - `src/add.ts:274-331` (`addSchema`) similarly minimal.
    - Compare `addComponent` (`src/add.ts:147-162`) which calls all of them.
- **Observation:** D1 packages are workspace members and have versioned `package.json`s
  (`0.0.0`), but they're invisible to release-please. `.release-please-manifest.json`
  never bumps them.
- **Why it matters:** If anyone wants to consume D1 schema types via versioned releases,
  the manifest needs manual surgery. Even if the current decision is "don't release D1
  packages", the asymmetry between addDatabase and addComponent makes it a latent risk
  whenever someone adds a new cross-cutting hook to addComponent.
- **Mitigation options:**
    1. Add `updateReleasePlease`/`updateReleasePleaseManifest`/`updateLefthook` /
       `renderWorkflows` calls to `addDatabase` and `addSchema`, even if some emit zero
       changes today.
    2. Document the intentional asymmetry and lock it in a unit test (e.g. "addDatabase
       must not touch release-please").
    3. Extract a shared "afterAdd" step that all three flows call; cross-cutting hooks
       opt in.
- **Recommended:** Option 3 (extract a shared `afterAdd` step that all three flows call).
  Per **theme F** — DBs stay out of release-please today; the `afterAdd` step's
  release-please hook opts out for DB types. The seam is in place so future enrollment
  is a single config flip. Lefthook / workflow hooks remain available to DB flows once
  there's something useful to emit.

---

### 25. D1 (and postgres) `migrations/` is mkdir'd but `.gitkeep` is stripped — empty dir doesn't survive git

Severity: High · Classification: Likely gap

- **Scenarios:** worker-plus-d1, one-schema-d1, multi-schema-d1, true-multi-schema-d1,
  full-stack, single-postgres, multi-postgres.
- **Where:**
    - Template HAS `.gitkeep`: `templates/databases/d1-schema/migrations/.gitkeep`,
      `templates/databases/postgres-schema/migrations/.gitkeep`.
    - Scaffolder: `tools/create-gco-app/src/scaffold/database.ts:82-85` strips `.gitkeep`
      after creating the parent dir.
- **Observation:** Local scaffold has the empty dir; after `git init && git add -A`,
  the dir doesn't make it into the commit. On `git clone`, `migrations/` doesn't exist.
  `d1-migrate` then reports the schema as non-compliant and silently skips it (no
  "no schemas found" warning for the affected schema).
- **Why it matters:** Fresh clones lose the schema; every `pnpm db:migrate:local` is a
  no-op until the user manually creates the dir.
- **Mitigation options:**
    1. Remove the `.gitkeep` skip in `scaffoldFromTemplate`; copy the file through.
    2. Make `d1-migrate` accept missing `migrations/` as "no migrations applied yet".
    3. Stamp the initial migration file at scaffold time (no need for `.gitkeep`).
- **Recommended:** Option 1 (remove the `.gitkeep` skip in `scaffoldFromTemplate`).
  Smallest delta; d1-migrate semantics stay unchanged.

---

### 26. D1 package `exports` is hardcoded to `./schema/public`; `addSchema` doesn't update it

Severity: High · Classification: Likely gap

- **Scenarios:** true-multi-schema-d1.
- **Where:**
    - `templates/databases/d1/package.json.eta:6-10` — single static `exports` entry.
    - `addSchema` (`src/add.ts:274-331`) doesn't touch `package.json`.
- **Observation:** Adding `audit` schema produces `dist/audit/schema.js` (tsc include
  is `**/schema.ts`), but consumers can't `import from '@d1/main/schema/audit'` because
  the `exports` map blocks it.
- **Why it matters:** Schema additions are not consumer-visible without manual edit.
- **Mitigation options:**
    1. Mutate `exports` in `addSchema` to add an entry per schema.
    2. Re-render `package.json` from a template that iterates over `db.schemas`.
    3. Switch to wildcard exports (`./schema/*: { import: './dist/*/schema.js', ... }`)
       in the template.
- **Recommended:** Option 3 (wildcard exports). One-time template change; no need to
  mutate `package.json` on each `addSchema` call. Pairs with theme F.

---

### 27. `worker-deploy.yml` template hardcodes a fallback D1 path `edge/d1/main` even when no D1 exists

Severity: High · Classification: Likely gap

- **Scenarios:** single-worker, multi-worker.
- **Where:**
    - `templates/.github/workflows/worker/deploy.yml.eta:36-37`:
      ```
      migrations-path: <%= d1 ? d1.path : 'edge/d1/main' %>
      database-name: <%= d1 ? d1.name : 'main' %>-db
      ```
- **Observation:** Same fallback pattern as finding #8. Deploy workflow tries to apply
  migrations from a non-existent path when there's no D1.
- **Why it matters:** `worker-only` projects fail at deploy time depending on what the
  reusable workflow does with `migrations-path`.
- **Mitigation options:**
    1. Gate `migrations-path`/`database-name` inputs on `<% if (d1) { %>`.
    2. Pass `null`/empty string and make the reusable workflow skip-if-empty.
    3. Generate separate worker-deploy templates for "with d1" vs "without d1".
- **Recommended:** Option 1 (gate inputs on `<% if (d1) { %>`). Same fix pattern as #8.

---

### 28. `e2e-ci.yml` only hands the first frontend (and first go module) to its reusable workflow

Severity: High · Classification: Likely gap

- **Scenarios:** multi-frontend, multi-go (and full-stack indirectly).
- **Where:**
    - `templates/.github/workflows/common/e2e-ci.yml.eta:30-33` — `const feComp =
    it.components.find(c => c.type === 'frontend')` (first match).
    - `templates/.github/workflows/common/openapi-ci.yml.eta:35-39` — same shape for
      `goComp`.
- **Observation:** Triggers fire on changes in either frontend (paths block correctly
  includes both), but the job hands only `frontend/main` to the reusable workflow.
  Changes to `frontend/admin/**` start a run that targets `main`. Same for openapi-ci
  with multi-go go.mod selection.
- **Why it matters:** Multi-frontend / multi-go CI silently runs the wrong component's
  pipeline.
- **Mitigation options:**
    1. Matrix the job per-frontend / per-go.
    2. Hand both paths to the reusable workflow as a list input.
    3. Generate one e2e-ci / openapi-ci workflow per qualifying component.
- **Recommended:** Option 1 (matrix the job per-component). Keeps a single workflow file
  per concern but runs N strategies in parallel. Option 3 (per-component workflow)
  works too but inflates the workflow list.

---

### 29. Multi-frontend `deploy-staging.yml` reads a single `CLOUDFLARE_PAGES_PROJECT_NAME` var

Severity: High · Classification: Likely gap

- **Scenarios:** multi-frontend.
- **Where:**
    - `templates/.github/workflows/frontend/deploy-staging.yml.eta:24` —
      `project-name: ${{ vars.CLOUDFLARE_PAGES_PROJECT_NAME || '' }}`.
    - Output: both `frontend-main-deploy-staging.yml` and
      `frontend-admin-deploy-staging.yml` read the same var.
- **Observation:** Both frontends deploy to whichever Cloudflare Pages project the
  single var points to. They can't both deploy to distinct projects.
- **Why it matters:** Multi-frontend Pages deploy is broken; needs per-frontend
  project name.
- **Mitigation options:**
    1. Suffix the var per-component:
       `vars.CLOUDFLARE_PAGES_PROJECT_NAME_<%= it.componentName.toUpperCase() %>`.
    2. Read the project name from `<componentPath>/package.json` (matches how `version`
       falls back).
    3. Surface a per-component `cloudflare.pages_project` field in `.gco.spec.json`.
- **Recommended:** Keep the single `CLOUDFLARE_PAGES_PROJECT_NAME` var (no per-component
  suffix). Per **theme G** — path-based routing means a single Cloudflare Pages project
  per scaffolded project, with a CF Worker routing `/<name>/*` paths to the right
  build artifact. Per-frontend differentiation lives in build-artifact naming, not in
  Pages-project naming. Deploy workflow still needs per-frontend `build-output-dir`
  awareness so artifacts land at `dist/<name>/`.

---

### 30. `worker:<name>` Cloudflare-route hardcode `/edge/*` regardless of worker name

Severity: High · Classification: Likely gap

- **Scenarios:** multi-worker (production deploy collision); single-worker (cosmetic).
- **Where:**
    - `templates/components/worker/wrangler.toml.eta:30,57` — `routes = [{ pattern =
    "${env}.${domain}/edge/*", zone_name = "${domain}" }]`.
- **Observation:** Cloudflare workers cannot share routes. In multi-worker, both deploy
  with the same `/edge/*` route — second deploy clobbers the first.
- **Why it matters:** Production multi-worker deploy is a conflict; only one worker
  serves traffic.
- **Mitigation options:**
    1. Derive the route pattern from `componentName`: `/<name>/*`.
    2. Surface a per-worker `route` field in `.gco.spec.json`.
    3. Disallow multi-worker until route differentiation is solved.
- **Recommended:** Option 1 (derive pattern from `componentName`). Mirrors finding #2's
  recommendation for backend Traefik rules; single source of differentiation across
  local + production deploy.

---

### 31. Lefthook worker hook globs use single-option brace expansion (`*.{ts}`) — unreliable across glob libs

Severity: Medium · Classification: Benign drift (parity-preserved)

- **Scenarios:** all worker scenarios.
- **Where:**
    - `src/scaffold/project-files/lefthook.ts:60,65,71,76` — JS code:
      `glob: ${p}/src/*.{ts}`.
    - Legacy `lefthook.yml.eta:49` has the same shape.
- **Observation:** gobwas brace expansion expects multi-option (`*.{ts,tsx}`);
  single-option `{ts}` is interpreted as a literal by some libs. Frontend hooks
  correctly emit multi-option (`*.{js,ts,jsx,tsx,astro,...}`). Parity-preserved from
  legacy, so not a regression — but still wrong.
- **Why it matters:** Worker prettier/eslint/test-unit/tsc hooks may match zero files
  even when worker `.ts` files are staged; hooks silently no-op.
- **Mitigation options:**
    1. Emit `*.ts` (no braces) for single extension.
    2. Emit `*.{ts,tsx}` even though tsx isn't expected — uniform with frontend.
    3. Configure lefthook to use a different matcher that handles `{ts}`.
- **Recommended:** Option 1 (emit `*.ts` without braces). Simplest correct form for a
  single extension.

---

### 32. Component `package.json` `name` field is the bare component name (no scope)

Severity: Medium · Classification: Needs decision

- **Scenarios:** all single-component + multi-component.
- **Where:**
    - Worker: `templates/components/worker/package.json.eta:2` → `"<%= it.componentName %>"`.
    - Frontend: `templates/components/frontend/package.json.eta:2` → same.
    - D1: `templates/databases/d1/package.json.eta:2` → `@d1/<name>` (scoped — different).
    - Postgres: `templates/databases/postgres/package.json.eta:2` → `@postgres/<name>`.
- **Observation:** Asymmetric: D1/Postgres are scoped, components are bare. In
  multi-frontend, both `frontend/main` and `frontend/admin` are bare workspace names
  (`"main"`, `"admin"`). Latent collision risk if a worker is later added named `main`.
- **Why it matters:** `pnpm --filter main` is ambiguous in cross-type scenarios.
  release-please componentId (`parts[parts.length - 1]`) compounds the issue (see
  finding #7).
- **Mitigation options:**
    1. Scope by type: `@frontend/<name>`, `@worker/<name>`, `@go/<name>`.
    2. Scope by org: `@<org>/<type>-<name>`.
    3. Keep bare names; add validation that disallows cross-type name collisions.
- **Recommended:** Option 1 (type-scoped: `@frontend/<name>`, `@worker/<name>`,
  `@go/<name>`). Per **theme B**. Aligns components with the existing D1/Postgres
  scoping pattern; cross-type same-name (`@worker/api` + `@go/api`) is unambiguous;
  pairs with #6/#7's `<type>-<name>` componentId and compose service keys.

---

### 33. Static config files (`.golangci.yml` go-version, `oapi-codegen.yaml`, `sqlc.yaml`, `psi.config.json`,
`astro.config.ts`) lack per-component parameterization

Severity: Medium · Classification: Likely gap / decision

- **Scenarios:** various single + multi.
- **Where:**
    - `templates/components/go/.golangci.yml:3` — `go: "1.25"` (vs `go.mod` 1.26.2).
      Parity-preserved from legacy.
    - `templates/components/go/sqlc.yaml` — empty `sql: []`, references `modules/users/data/migrations`
      in a doc comment that the new model never produces.
    - `templates/components/go/oapi-codegen.yaml:3` — comment "Run: make generate" that
      doesn't match Makefile target (`openapi-codegen`).
    - `templates/components/frontend/psi.config.json.eta:2` and
      `astro.config.ts.eta:27` — both use project-level `it.domain`, no per-frontend
      domain.
- **Observation:** Multi-frontend `psi.config.json`/`astro.config.ts` produce identical
  `site` URLs across all frontends. Other static files preserve legacy drift.
- **Why it matters:** Sitemap/OG canonical URLs collide in multi-frontend; cosmetic
  drift in go configs.
- **Mitigation options:**
    1. Add per-component domain/subdomain to `.gco.spec.json`; default to
       `<componentName>.<domain>` for 2nd+ frontend.
    2. Promote the static go configs to `.eta` and parameterize go-version + module
       paths.
    3. Leave as-is; document.
- **Recommended:** Split — go drift gets option 2 (promote `.golangci.yml`,
  `oapi-codegen.yaml`, `sqlc.yaml` to `.eta`, parameterize go-version and module paths).
  Frontend per-theme G: `psi.config.json.eta` targets `https://<domain>/<name>` (root
  project domain + per-frontend path prefix); `astro.config.ts.eta` gets
  `base: '/<name>'` and `site: 'https://<domain>'` (same site URL for all frontends
  since they share the host).

---

### 34. Postgres `schema.sql.eta` doc comment is self-contradictory for the `public` schema

Severity: Low · Classification: Benign drift

- **Scenarios:** all postgres.
- **Where:** `templates/databases/postgres-schema/schema.sql.eta:7-8`.
- **Observation:** For `public`, the rendered comment reads "prefix table creation with
  `CREATE SCHEMA IF NOT EXISTS public`" — redundant (`public` is auto-created).
- **Why it matters:** Cosmetic.
- **Mitigation options:**
    1. Conditional comment: skip the `CREATE SCHEMA` clause for `public`.
    2. Drop the comment block; rely on docs.
- **Recommended:** Option 1 (conditional comment — skip the `CREATE SCHEMA` clause for
  `public`).

---

### 35. `.env.example` missing `STANDALONE_DEV` / `HOST_*_PORT` documentation that astro.config.ts still reads

Severity: Medium · Classification: Likely gap

- **Scenarios:** frontend-only, multi-frontend, full-stack.
- **Where:**
    - `templates/components/frontend/.env.example` (7 lines, var names only).
    - `templates/components/frontend/astro.config.ts.eta:50` and
      `src/config/dev-proxy.ts` both read `STANDALONE_DEV`, `HOST_API_PORT`,
      `HOST_WORKERS_PORT`.
    - Legacy `.env.example` is 31 documented lines.
- **Observation:** Code still reads the vars; docs were stripped.
- **Why it matters:** Standalone-dev path is undiscoverable.
- **Mitigation options:**
    1. Restore the documented vars in `.env.example`.
    2. Drop the var lookups in `astro.config.ts`/`dev-proxy.ts` if the path is no longer
       supported.
- **Recommended:** Option 1 (restore the documented vars in `.env.example`). The code
  already supports the standalone-dev path; doc parity is the missing piece.

---

### 36. Frontend ships no per-component `.gitignore`; root `.gitignore` doesn't cover frontend report dirs

Severity: Medium · Classification: Likely gap

- **Scenarios:** frontend-only, multi-frontend, full-stack.
- **Where:**
    - Worker template ships `templates/components/worker/.gitignore`.
    - Go template ships `templates/components/go/.gitignore`.
    - Frontend template: no `.gitignore` file.
    - Root template `.gitignore` doesn't include `.a11y/`, `.performance/`, `.psi-reports/`,
      `.seo`, `.e2e`, `.vrt/`, `.integration-tests/`, `.astro/`, `.lighthouseci/`,
      `.stylelintcache`.
- **Observation:** Frontend report directories will be committed unless the user notices.
- **Why it matters:** Asymmetric policy + accidental commits of generated reports.
- **Mitigation options:**
    1. Add `templates/components/frontend/.gitignore`.
    2. Extend root `.gitignore` to cover frontend report paths.
- **Recommended:** Option 1 (add `templates/components/frontend/.gitignore`). Matches
  worker/go convention; keeps per-component ignore lists co-located with the consumer.

---

### 37. Empty `.gitkeep` shipped at populated `server/<name>/` root (component scaffolder doesn't skip it)

Severity: Low · Classification: Likely gap

- **Scenarios:** all go scenarios.
- **Where:**
    - Template: `templates/components/go/.gitkeep` (empty).
    - `src/scaffold/component.ts:79-101` does NOT skip `.gitkeep` (cf. `database.ts:82-85`
      which does).
- **Observation:** Empty `.gitkeep` lands next to `cmd/`, `pkg/`, `modules/`, etc.
- **Why it matters:** Cosmetic; scaffolder asymmetry with `database.ts`.
- **Mitigation options:**
    1. Skip `.gitkeep` in `scaffold/component.ts` (matches database.ts).
    2. Remove the source `.gitkeep` from the template.
- **Recommended:** Option 1 (skip `.gitkeep` in `scaffold/component.ts`). Matches
  database.ts behavior; preserves the source `.gitkeep` so the template still has the
  directory placeholder.

---

### 38. Worker CI workflow `paths:` lists `edge/d1/**` and `packages/**` unconditionally

Severity: Low · Classification: Benign drift

- **Scenarios:** single-worker, multi-worker.
- **Where:** `templates/.github/workflows/worker/ci.yml.eta:9,15`.
- **Observation:** Without D1 or `packages/`, the path filter never fires for those
  entries. Harmless but noisy.
- **Why it matters:** Minor maintenance smell.
- **Mitigation options:**
    1. Gate path entries on `it.databases.find(d=>d.type==='d1')` / `it.hasComponentType.worker`.
    2. Leave as-is; document.
- **Recommended:** Option 1 (gate the path entries). Tidies up while we're already
  touching workflow templates for other findings.

---

### 39. `compose.yaml` Traefik constraint label is line-wrapped with literal backslash + newline

Severity: Low · Classification: Benign drift

- **Scenarios:** all (visible in every `compose.yaml`).
- **Where:** `compose.yaml:13-14` (output of `compose.yaml.eta` rendering through the
  YAML library).
- **Observation:** `${COMPOSE_PROJECT_NAME}` is line-wrapped with backslash continuation
  inside the YAML string. `docker compose config` parses it fine; future editors / lint
  may flag it.
- **Why it matters:** Cosmetic.
- **Mitigation options:**
    1. Render `compose.yaml.eta` so the label fits on one line.
    2. Switch to YAML block scalar (`>-`) for long labels.
- **Recommended:** Option 1 (fix the renderer so the label fits on one line). Likely a
  yaml.stringify line-width setting; cheap fix.

---

### 40. After `addD1SchemaBinding` rewrites `wrangler.toml`, the comment header and `[env.staging]`/
`[env.production]` section markers disappear

Severity: Low · Classification: Benign drift

- **Scenarios:** true-multi-schema-d1.
- **Where:** `src/scaffold/project-files/wrangler.ts` uses `smol-toml` (no
  comment/whitespace preservation).
- **Observation:** The "Migration-only wrangler.toml — do not add runtime bindings"
  docstring vanishes on first schema add.
- **Why it matters:** A user reading the rewritten wrangler.toml might mistake it for
  the runtime config.
- **Mitigation options:**
    1. Switch to a comment-preserving TOML library.
    2. Re-emit the docstring after rewrite via string manipulation.
    3. Move the docstring into a sibling `README.md`.
- **Recommended:** Option 2 (re-emit the docstring after rewrite via string
  manipulation). Cheaper than swapping libraries and the docstring is short.

---

### 41. D1 `Dockerfile.eta` runs as root and shares `wrangler-state` volume with worker; possible ownership clash

Severity: Medium · Classification: Likely gap

- **Scenarios:** worker-plus-d1, multi-schema-d1, true-multi-schema-d1, full-stack.
- **Where:**
    - `templates/databases/d1/Dockerfile.eta` — no `USER node`; no `mkdir`/`chown` of
      `/app/edge/.wrangler`.
    - Worker `Dockerfile.eta:40-42` does `mkdir -p /app/edge/.wrangler && chown
    node:node /app/edge/.wrangler` then runs as `USER node`.
- **Observation:** Both containers mount the same named volume `wrangler-state`. The
  d1-migrate container runs first (depends_on barrier) as root, so the volume's contents
  are root-owned. The worker boots as `USER node` and may hit permission errors writing
  to `/app/edge/.wrangler`.
- **Why it matters:** Subtle volume-ownership issue surfacing as "permission denied"
  on first stack:up.
- **Mitigation options:**
    1. Add `USER node` + matching `mkdir`/`chown` to the D1 Dockerfile.
    2. Use separate named volumes for d1-migrate state and worker state.
    3. Use `volumes` `:rw` plus a one-shot `chmod` init container.
- **Recommended:** Option 1 (add `USER node` + matching `mkdir`/`chown` to the D1
  Dockerfile). Mirrors the worker Dockerfile.

---

### 42. D1 `tsconfig.json` lacks `declaration: true` / `nodenext` — D1 schema package types may 404

Severity: Medium · Classification: Needs decision

- **Scenarios:** worker-plus-d1, multi-schema-d1, full-stack.
- **Where:**
    - `templates/databases/d1/tsconfig.json.eta:3-7`.
    - `package.json.eta:7-10` exports `./dist/public/schema.d.ts`.
    - Verify whether `@galanov-and-co/config-typescript/base.json` enables
      `declaration: true` — if not, `.d.ts` is not emitted.
- **Observation:** Without `declaration: true`, consumers `import` the schema at runtime
  but get no types — eslint/tsc on the consumer side may fail at the typed import.
- **Why it matters:** Type-driven UX for `@d1/main/schema/public` is broken if the base
  config doesn't enable declarations.
- **Mitigation options:**
    1. Add `"declaration": true` to the D1 tsconfig.
    2. Verify and document the base config invariant.
    3. Drop the typed exports entry and use untyped imports.
- **Recommended:** Option 1 (add `"declaration": true` explicitly to the D1 tsconfig).
  Safe regardless of what the base config does; making consumers' typed imports work is
  the goal.

---

### 43. Worker `wrangler.toml` `[dev] port = 8787` is hardcoded — multi-worker can't run side-by-side on host

Severity: Low · Classification: Likely gap

- **Scenarios:** multi-worker (local-host `wrangler dev`).
- **Where:** `templates/components/worker/wrangler.toml.eta:9`.
- **Observation:** Inside docker containers (isolated), no collision. On host, two
  workers on 8787 fight for the port.
- **Why it matters:** Minor — most multi-worker dev happens via compose.
- **Mitigation options:**
    1. Make port per-worker: `<%= 8787 + index %>` or read from manifest.
    2. Use `0` for auto-assignment in dev.
    3. Document the limitation.
- **Recommended:** Option 3 (document — most multi-worker dev happens via compose where
  the collision doesn't apply). Promote to option 1 if user demand for host-side
  multi-worker materializes.

---

## Intentional differences observed

- `compose.{cloudflare,server}.yaml` → single `compose.yaml`.
- `cloudflare/` → `edge/`, `backend/` → `server/`, `utils/` → `gco-devkit/tools/*`.
- `frontend/` flat → `frontend/<name>/`.
- Documentation (`docs/{core,planning,product}/**`) moved to `gco-devkit`/`gco-docs`,
  surfaced via `gco-mcp`.
- `e2e/full-stack.e2e.test.ts` (4 tests) → `e2e/smoke.e2e.test.ts.eta` (3 tests,
  conditional on spec membership).
- `db:generate` legacy fanout removed at root (per root-only review #5).
- Per-component CI workflows renamed (`backend-api-ci` → `go-api-ci`,
  `workers-api-ci` → `worker-api-ci`, `fe-*` → `frontend-<name>-*`).
- Legacy `base-go-ci.yml` / `base-workers-ci.yml` correctly NOT emitted — they're
  reusable workflows in `gco-devkit`.
- New workflows added: `gco-doctor.yml`, `renovate.yml`.
- `@galanov-and-co/*` catalog deps replace legacy `@packages/*` workspace links.
- Astro `@vitest/coverage-istanbul` over `@vitest/coverage-v8` (decision logged elsewhere).
- Per-component `README.md` / `CHANGELOG.md` omitted (release-please creates them).
- Build artifacts (`.lighthouseci/`, `.astro/`, `.wrangler/`, `dist/`, `node_modules/`,
  `.compliance-reports/`, `.stylelintcache`, `.performance/`) correctly not in template.
- Worker `src/index.ts` minimalist (no health/middleware/handlers modules) — "blank canvas".
- D1 packages not in `release-please-config.json` — finding #24 flags asymmetry but it
  may be intentional ("D1 schemas aren't release targets"); see open questions.
- Workspace skip for go components (correct — Go is not a pnpm package).
- Workspace skip for postgres resources — listed as intentional but conflicts with the
  postgres Dockerfile's pnpm filter (see findings #4 + #5).
- `audit/drizzle.config.ts` relative paths (`schema: './schema.ts'`, `out: './migrations'`)
  resolve correctly relative to the config file.
- The migrate-ready barrier correctly fans out to all migrate services + back-patches
  pre-existing app services.
- Per-frontend CI / VRT / PSI / deploy-staging / deploy-production workflows correctly
  render once per frontend (5 files × N frontends).
- Single shared `worker-deploy.yml` / `go-deploy.yml` per type (workflow_dispatch
  selects the service).
- `worker-plus-d1` and `one-schema-d1` are byte-identical (duplicate spec confirmed).

## Open questions

- For `>1` D1 in a scaffold, what's the intended worker-side binding model? (`DB_<NAME>`?
  `DB_<NAME>_<SCHEMA>`?) Should `addDatabase('d1', ...)` only allow one D1 per project?
- Should `worker:<name>` + `go:<name>` with the same name be a hard validation error,
  or should service keys be type-namespaced (`worker-api`, `go-api`)?
- Should `addComponent('go', ...)` require a `postgres:*` resource (or auto-add one)?
- Where does the per-project OpenAPI spec live? `packages/openapi/` is referenced in 8+
  files but never scaffolded.
- Should component `package.json` names be scoped (`@frontend/<name>`, `@worker/<name>`)
  to avoid cross-type collisions?
- Should multi-postgres map each DB to its own container, or one container with multiple
  init databases?
- Should `addDatabase` enroll D1 packages in release-please? The packages are
  `"private": true` so it only matters for cross-repo schema-type consumption (which
  the `exports` map suggests is intended).
- Should the worker template have an opinionated multi-D1 mode, or should multi-D1 be
  disallowed (channel users to multi-schema-within-one-D1)?
- Multi-frontend routing convention: path-based (`PathPrefix(\`/<name>\`)`) or
  host-based (`Host(\`<name>.localhost\`)`)?
- Per-frontend Cloudflare Pages project naming: suffix the var, read from
  `<componentPath>/package.json`, or new `.gco.spec.json` field?

## Verification commands

```bash
cd /Users/agalanov/Code/gco-devkit

# Per-scenario scaffold (sequential — dev tool has only one .scaffolded-dev-app/)
for spec in \
  "root-only:none" \
  "single-worker:worker:api" \
  "worker-plus-d1:worker:api,d1:main" \
  "multi-worker:worker:api,worker:edge" \
  "go-only:go:api" \
  "multi-go:go:api,go:worker" \
  "frontend-only:frontend:main" \
  "multi-frontend:frontend:main,frontend:admin" \
  "single-postgres:go:api,postgres:main" \
  "multi-postgres:go:api,postgres:main,postgres:analytics" \
  "multi-schema-d1:worker:api,d1:main,d1:audit" \
  "full-stack:frontend:main,worker:api,go:api,d1:main"
do
  slug="${spec%%:*}"
  components="${spec#*:}"
  pnpm -C tools/create-gco-app scaffold:dev -- --components "$components" --published
  rsync -a --delete tools/create-gco-app/.scaffolded-dev-app/ "/tmp/gco-parity-audit/${slug}/"
done

# true-multi-schema-d1: scaffold + add schema
pnpm -C tools/create-gco-app scaffold:dev -- --components worker:api,d1:main --published
( cd tools/create-gco-app/.scaffolded-dev-app && \
  node --import tsx ../src/index.ts add schema main audit )
rsync -a --delete tools/create-gco-app/.scaffolded-dev-app/ /tmp/gco-parity-audit/true-multi-schema-d1/

# Validate every compose.yaml
for d in /tmp/gco-parity-audit/*/; do
  docker compose -f "$d/compose.yaml" config > /dev/null && echo "OK $d" || echo "FAIL $d"
done

# Spot-check critical findings
diff -rq /tmp/gco-parity-audit/worker-plus-d1/ /tmp/gco-parity-audit/one-schema-d1/    # finding: byte-identical
grep -n "PathPrefix\|Host" /tmp/gco-parity-audit/multi-{frontend,worker,go}/compose.yaml  # finding #2
grep -n "packages/" /tmp/gco-parity-audit/full-stack/{edge/workers/api,frontend/main,server/api}/Dockerfile*  # finding #1
grep -nA1 "postgres-migrate" /tmp/gco-parity-audit/single-postgres/compose.yaml  # finding #4
grep -c "api:" /tmp/gco-parity-audit/full-stack/compose.yaml  # finding #6: expect 1, indicating go-api dropped
sed -n '78,82p' /tmp/gco-parity-audit/single-worker/edge/workers/api/wrangler.toml  # finding #8
cat /tmp/gco-parity-audit/full-stack/.github/release-please-config.json | jq '.packages | to_entries | .[] | .value.component'  # finding #7
ls /tmp/gco-parity-audit/full-stack/server/api/go.sum 2>&1  # finding #14: no such file
```
