import * as dotenv from 'dotenv';
import path from 'node:path';

/**
 * Playwright global setup for root-level full-stack E2E tests.
 *
 * Loads port configuration from .env at the repo root (if present) and sets
 * BASE_URL environment variable. Docker Compose lifecycle is managed
 * externally — this setup does not spawn or kill any processes.
 *
 * All HTTP services (frontend, API, auth) are accessed through a single
 * Traefik reverse proxy on HOST_PORT (default 3000).
 *
 * Port variable (read from .env or process environment):
 *   HOST_PORT — port the Traefik reverse proxy binds on the host (default 3000)
 *
 * Env var set:
 *   BASE_URL — full URL including protocol and port, e.g. http://localhost:3000
 */

/** Absolute path to the repo root (one level up from e2e/). */
const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const DEFAULT_HOST_PORT = 3000;

function globalSetup(): void {
  // Load .env from repo root if it exists (override: false so existing env vars take precedence).
  dotenv.config({ path: path.join(REPO_ROOT, '.env'), override: false });

  const hostPort = resolvePort('HOST_PORT', DEFAULT_HOST_PORT);

  process.env['BASE_URL'] = `http://localhost:${hostPort}`;

  console.log(`[global-setup] base: ${process.env['BASE_URL']}`);
}

function resolvePort(envVar: string, defaultPort: number): number {
  const raw = process.env[envVar];
  if (raw === undefined || raw === '') {
    return defaultPort;
  }
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultPort;
}

// noinspection JSUnusedGlobalSymbols
export default globalSetup;
