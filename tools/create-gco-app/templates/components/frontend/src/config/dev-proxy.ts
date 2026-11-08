/**
 * Minimal Vite proxy target options (subset of vite's `ProxyOptions`).
 * Defined locally to avoid adding `vite` as an explicit devDependency — it is
 * already available transitively through `@tailwindcss/vite` and `astro`.
 */
interface DevProxyEntry {
  target: string;
  changeOrigin: boolean;
}

const DEFAULT_API_PORT = 8080;
const DEFAULT_WORKERS_PORT = 8787;

function resolvePort(envKey: string, fallbackPort: number): number {
  const raw = process.env[envKey];
  if (raw === undefined || raw === '') {
    return fallbackPort;
  }
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackPort;
}

/**
 * Returns a Vite `server.proxy` configuration for standalone frontend
 * development (`STANDALONE_DEV=true`).
 *
 * - `/server` and `/server/*` route to the Go API on `HOST_API_PORT` (default: 8080). The key is a regular
 *   expression (it starts with `^`), so `/servers` is not proxied.
 * - `/edge/*` routes to the Workers API on `HOST_WORKERS_PORT` (default: 8787). Workers serve only under
 *   `/edge/<name>`, so the key requires the slash, and `/edges` or a frontend at `/edge-admin` is not proxied.
 *
 * In Docker Compose mode (`pnpm stack:up`), Traefik handles both prefixes and
 * this proxy is not applied.
 */
export function resolveDevProxy(): Record<string, DevProxyEntry> {
  return {
    '^/server([/?]|$)': {
      target: `http://localhost:${resolvePort('HOST_API_PORT', DEFAULT_API_PORT)}`,
      changeOrigin: true,
    },
    '^/edge/': {
      target: `http://localhost:${resolvePort('HOST_WORKERS_PORT', DEFAULT_WORKERS_PORT)}`,
      changeOrigin: true,
    },
  };
}
