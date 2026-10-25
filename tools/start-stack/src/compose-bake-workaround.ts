/**
 * TEMPORARY workaround for Compose release lines whose bake builds refuse a file-sourced build secret
 * (gco-devkit#1100). Remove this module and its callers once a Compose release carrying
 * docker/compose#14325 ships.
 *
 * Compose 5.x always builds through buildx bake, and from Buildx 0.37.2 bake enforces its `fs.read`
 * entitlement under the progress mode Compose uses. Compose 5.6.x grants `fs.read` for build contexts
 * but not for secret files, so a build that mounts the npmrc secret fails. Setting
 * `BUILDX_BAKE_ENTITLEMENTS_FS=0` switches off bake's filesystem entitlement checks for that run, and
 * Buildx reads it only from the process environment, never from `.env`.
 *
 * Scope follows devcontainers/cli#1335: every stable patch release of 5.6 and 2.38, nothing else.
 * Other versions, prereleases and development builds are left alone, so a fixed release turns the
 * workaround off by itself.
 *
 * This module imports nothing outside `node:` so the create-gco-app acceptance harness can import it
 * from source and share this one check.
 */

import { spawnSync } from 'node:child_process';

/** The Buildx variable that switches off bake's filesystem entitlement checks. */
export const BAKE_FS_ENTITLEMENT_ENV = 'BUILDX_BAKE_ENTITLEMENTS_FS';

/** Stable patch releases of the affected Compose minors, with an optional leading `v`. */
const AFFECTED_COMPOSE_VERSION = /^v?(?:2\.38|5\.6)\.\d+$/;

/** Bound on `docker compose version`: a Docker Desktop credential helper can hang the CLI. */
const VERSION_TIMEOUT_MS = 20_000;

/**
 * True when `version` (the output of `docker compose version --short`) is a release line that lacks
 * docker/compose#14325. `null` — the version command failed — is never affected.
 */
export function needsBakeFsEntitlementWorkaround(version: string | null): boolean {
  return version !== null && AFFECTED_COMPOSE_VERSION.test(version.trim());
}

/**
 * Runs `docker compose version --short` and returns its trimmed output, or `null` when the command
 * fails, times out or prints nothing.
 */
export function readComposeShortVersion(): string | null {
  const result = spawnSync('docker', ['compose', 'version', '--short'], {
    encoding: 'utf8',
    timeout: VERSION_TIMEOUT_MS,
  });
  if (result.error || result.status !== 0) {
    return null;
  }
  const version = (result.stdout ?? '').trim();
  return version.length > 0 ? version : null;
}

/**
 * The variables to add to a compose build's process environment: `BUILDX_BAKE_ENTITLEMENTS_FS=0` on
 * an affected Compose, nothing otherwise. A value the environment already sets is the developer's
 * choice and is never overridden.
 */
export function bakeWorkaroundEnv(
  version: string | null,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  if (!needsBakeFsEntitlementWorkaround(version) || env[BAKE_FS_ENTITLEMENT_ENV] !== undefined) {
    return {};
  }
  return { [BAKE_FS_ENTITLEMENT_ENV]: '0' };
}
