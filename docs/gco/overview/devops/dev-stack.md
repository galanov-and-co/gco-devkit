---
description: "Development stack components, service topology, and port management"
---
# Dev Stack Overview

**Last Updated:** 2026-05-17
**Rule:** [Frontend Testing Rules](../../rules/frontend/testing.md) — full-stack E2E section
**How-To:** [Dev Stack How-To](../../how-to/dev-stack.md)

---

## Table of Contents

- [Architecture](#architecture)
- [Routing](#routing)
- [Port Management](#port-management)
- [Compose Watch (File Sync)](#compose-watch-file-sync)
- [Playwright Integration](#playwright-integration)
- [Workers-Based Projects](#workers-based-projects)

---

## Architecture

The local dev stack uses Docker Compose with a Traefik reverse proxy as the single HTTP entrypoint.
All HTTP services (frontend, API) are accessed through one host port. Traefik routes requests
by path prefix or subdomain using Docker labels -- no per-service host ports are needed.

```
Browser  -->  localhost:3000 (Traefik)
                |
                |-- /api/*       -->  api:8080        (Go backend)
                |-- /edge/*      -->  workers-api:8787 (Workers backend)
                |-- /* (default) -->  frontend:4321   (Astro dev server)

              localhost:5432 (Postgres, direct access)
```

Services:

| Service    | Container port | Routing rule                          |
|------------|----------------|---------------------------------------|
| `traefik`  | 80             | Entrypoint (host port `HOST_PORT`)    |
| `api`      | 8080           | `PathPrefix(/api)`                    |
| `workers-api` | 8787        | `PathPrefix(/edge)`                   |
| `frontend` | 4321           | `Host(localhost)` with `priority=1`   |
| `postgres` | 5432           | Direct host port `HOST_POSTGRES_PORT` |

---

## Routing

### Path-prefix routing (API)

Traefik forwards request paths as-is. Prefix ownership is explicit:

- `localhost:3000/api/*` -> Go backend (`api:8080`)
- `localhost:3000/edge/*` -> Workers backend (`workers-api:8787`)

Each backend strips or scopes the prefix in the app layer:

- **Go backend**: `http.StripPrefix("/api", mux)` strips the prefix before route matching
- **Workers backend**: `Hono().basePath('/edge')` matches routes under the `/edge` prefix

Frontend API calls stay same-origin and use prefixed paths directly (`/api/...` for Go, `/edge/...` for Workers).

### Priority

Frontend uses `priority=1` (lowest) so it only catches requests that do not match any other router.
Traefik assigns higher default priorities to more specific rules (`PathPrefix`, `Host` with
non-localhost domains).

### Project isolation

Traefik reads container metadata from the shared Docker socket, which exposes containers from
every Compose project on the host. The provider is constrained via
`--providers.docker.constraints=Label(\`com.docker.compose.project\`,\`${COMPOSE_PROJECT_NAME}\`)`
so it only picks up containers created by this Compose project. This keeps routers from colliding
with parallel stacks (e.g. another project whose frontend also claims `Host(localhost)`), which
would otherwise cause Traefik to load-balance across unreachable containers on foreign networks
and return intermittent 504s. `COMPOSE_PROJECT_NAME` is interpolated at parse time from the
project directory name, so downstream projects inherit isolation without changes.

### Production parity

Production uses the same pattern. The Traefik dynamic config (in the infra repository)
routes `Host(example.com) && PathPrefix(/api)` and forwards the path as-is (no StripPrefix).
The Ansible Traefik template uses `{{ domain }}` to generate environment-specific routing.

---

## Port Management

Only two host ports are exposed:

| Env var              | Default | Purpose                    |
|----------------------|---------|----------------------------|
| `HOST_PORT`          | 3000    | Traefik (all HTTP traffic) |
| `HOST_POSTGRES_PORT` | 5432    | PostgreSQL direct access   |

### Auto-discovery

`start-stack.ts` parses `compose.yaml` for `${HOST_*_PORT:-<default>}` patterns at startup.
Port defaults are discovered from the compose file, not hardcoded. The script also validates that
all host port mappings follow this pattern -- bare mappings like `"8080:80"` cause an error.

### Conflict resolution

1. If the stack is already running, Docker is started directly (ports belong to our containers).
2. If all configured ports are free, Docker starts as-is.
3. If any port is busy, a free offset (1-200) is found, `.env` is updated with new values,
   and Docker starts with the updated configuration.

Override ports manually via `.env` at the project root:

```bash
HOST_PORT=3001
HOST_POSTGRES_PORT=5433
```

### Adding a new HTTP service

Add a new service block to `compose.yaml` with:

1. Traefik labels for routing (no host port).
2. A `develop.watch` section for file sync.

No other files need changes -- `start-stack.ts` auto-discovers ports from compose YAML, and Traefik
picks up new Docker labels automatically.

---

## Compose Watch (File Sync)

Docker Compose Watch (`develop.watch` in `compose.yaml`) syncs host file changes into containers
without full rebuilds. `pnpm stack:up` runs `docker compose up --watch` by default.

### Action types

| Action         | When to use                                            | Effect                                     |
|----------------|--------------------------------------------------------|--------------------------------------------|
| `sync`         | Source files with in-container HMR (frontend, workers) | Copy changed files into container          |
| `sync+restart` | Source files without HMR (Go backend)                  | Copy files + restart the container process |
| `rebuild`      | Dependency files (`package.json`, `go.mod`)            | Full image rebuild + restart               |

### Per-service configuration

| Service    | Watch path                | Action         | Ignore          |
|------------|---------------------------|----------------|-----------------|
| `api`      | `./server/api`           | `sync+restart` | `**/*_test.go`  |
| `api`      | `./server/api/go.mod`    | `rebuild`      | --              |
| `frontend` | `./frontend/src`          | `sync`         | `node_modules/` |
| `frontend` | `./frontend/package.json` | `rebuild`      | --              |

### Why not bind mounts?

Compose Watch replaces volume mounts for source code. Bind mounts have performance issues on macOS
(especially in `node_modules`-heavy projects). State directories that need persistence across
restarts (`.wrangler`, postgres data) still use volumes or bind mounts.

---

## Playwright Integration

E2E tests use the same stack. Docker Compose lifecycle is managed externally -- Playwright does not
spawn or kill containers.

`e2e/playwright.global-setup.ts` reads `HOST_PORT` from `.env` (default 3000) and sets `BASE_URL`.
All test traffic goes through the single Traefik port.

```bash
pnpm stack:up          # start stack
pnpm test:e2e          # run tests from e2e/
```

Detached mode for CI:

```bash
pnpm stack:up -- -d
pnpm test:e2e
```

---

## Workers-Based Projects

For Cloudflare Workers as the primary API (instead of the Go backend):

1. All services live in a single `compose.yaml` — no separate server/edge files.
2. The Workers API uses `PathPrefix(/edge)` on port 8787. Hono's `basePath('/edge')` handles the prefix in the app.
3. A Dockerfile at `edge/workers/<name>/Dockerfile` runs `wrangler dev --local --ip 0.0.0.0`.
4. The `wrangler-state` Docker volume provides D1 local state persistence, shared across workers and migration services.
5. D1 migration services (`d1-migrate-<db>`) run before workers (`depends_on: condition: service_completed_successfully`).
6. Compose Watch syncs `src/` changes (Wrangler has its own HMR); `package.json` triggers rebuild.
