---
description: "Running the whole application stack locally — setup, start, stop, and troubleshooting"
---

# Dev Stack How-To

**Last Updated:** 2026-04-05
**Rule:** [Frontend Testing Rules](../rules/frontend/testing.md) — full-stack E2E section
**Overview:** [Dev Stack Overview](../overview/devops/dev-stack.md)

---

## Usage

```bash
pnpm stack:up          # start stack with Compose Watch (auto port conflict resolution)
pnpm stack:up -- -d    # start detached (no --watch, no streaming logs)
pnpm stack:down        # stop stack (docker compose down)
pnpm stack:logs        # tail logs from all services
```

Docker Compose v2.22+ is required (for `--watch` support). `start-stack.ts` checks the version
automatically and prints upgrade instructions if too old.

---

## Standalone Frontend Dev

Run the frontend outside Docker for faster iteration or when Docker is unavailable:

```bash
cd frontend
STANDALONE_DEV=true pnpm dev
```

`STANDALONE_DEV=true` activates the Vite dev proxy in `astro.config.ts`. The proxy forwards
`/api/*` requests to `http://localhost:<HOST_API_PORT>` (default 8080) and `/edge/*` requests to
`http://localhost:<HOST_WORKERS_PORT>` (default 8787), replicating the Traefik
path-prefix routing without Docker.

When `STANDALONE_DEV` is not set (the Docker Compose path), the proxy is disabled -- Traefik
handles `/api` and `/edge` routing.

You must run the API server separately (e.g., `go run ./cmd/main.go` from `backend/api/`, or
`pnpm wrangler dev` from `cloudflare/workers/api/`).

---

## Troubleshooting

### Debugging Traefik routing

Inspect Traefik logs to see routing decisions and errors:

```bash
docker compose logs traefik
```

Verify a specific route works:

```bash
curl -s http://localhost:3000/api/health    # API via Traefik
curl -s http://localhost:3000/edge/health   # Workers API via Traefik
```

### API fails to start

The API depends on postgres with `service_healthy`. If postgres is slow to initialize, the API
container restarts automatically. Check `pnpm stack:logs` for progress.

### Port conflicts

`pnpm stack:up` resolves conflicts automatically by finding a free port offset and updating `.env`.
To set ports manually, edit `.env` directly before starting.

Keep `COMPOSE_PROJECT_NAME` unset unless you intentionally override Compose naming. If you do
override it, use a unique value per running stack/worktree to preserve Traefik project isolation.

### Frontend HMR not working

Traefik proxies WebSocket connections natively. If HMR does not connect:

- Verify the frontend container is running: `docker compose ps frontend`
- Check Traefik routing: the frontend router must match `Host(localhost)` with `priority=1`
- Check browser console for WebSocket connection errors

If HMR remains broken through Traefik, add a direct host port to the frontend service as a
temporary workaround.

### Wrangler in Docker

When running the Workers API in Docker:

- `wrangler dev --local --ip 0.0.0.0` binds to all interfaces (required for Docker networking).
- D1 local state is bind-mounted at `.wrangler/` for persistence across container restarts.
- If D1 bindings fail, verify the `.wrangler` bind mount exists and is writable.

