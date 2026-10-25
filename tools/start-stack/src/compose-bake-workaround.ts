/**
 * TEMPORARY workaround for Compose releases whose bake builds refuse a file-sourced build secret
 * (gco-devkit#1100). Retirement is tracked in gco-devkit#1109: remove this module and its callers
 * once a Compose release carrying docker/compose#14325 ships.
 *
 * Compose builds through buildx bake, and from Buildx 0.37.2 bake enforces its `fs.read` entitlement
 * under the progress mode Compose uses. Compose before docker/compose#14325 grants `fs.read` for build
 * contexts but not for secret files, so a build that mounts the npmrc secret fails
 * (docker/compose#14285). Setting `BUILDX_BAKE_ENTITLEMENTS_FS=0` switches off bake's filesystem
 * entitlement checks for that run, and Buildx reads it only from the process environment, never from
 * `.env`.
 *
 * Scope: every Compose from start-stack's 2.22.0 floor up to, not including, the first release that
 * carries #14325. Buildx is not checked: below 0.37.2 bake skips the check under Compose's progress
 * mode, so the variable switches off nothing there. Unparseable and development versions are left
 * alone.
 *
 * This module imports nothing outside `node:` so the create-gco-app acceptance harness can import it
 * from source and share this one check.
 */

import { spawnSync } from 'node:child_process';

/** The Buildx variable that switches off bake's filesystem entitlement checks. */
export const BAKE_FS_ENTITLEMENT_ENV = 'BUILDX_BAKE_ENTITLEMENTS_FS';

/**
 * The first Compose release that carries docker/compose#14325. PROVISIONAL: 5.7.0 is the release
 * expected to carry it (v5.6.1 does not). Set it to the actual first fixed release once it ships
 * (gco-devkit#1109).
 */
const FIRST_FIXED_COMPOSE: readonly [number, number, number] = [5, 7, 0];

/** The oldest Compose start-stack accepts; nothing older is given the variable. */
const OLDEST_COMPOSE: readonly [number, number, number] = [2, 22, 0];

/**
 * `major.minor.patch` with an optional leading `v` and an optional `-suffix` (a prerelease such as
 * `-rc.1`, or a vendor build such as `-desktop.1`). A prerelease is judged by its release: an rc of
 * the first fixed release is expected to carry the fix, an rc of an earlier one is not.
 */
const COMPOSE_VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

/** Bound on `docker compose version`: a Docker Desktop credential helper can hang the CLI. */
const VERSION_TIMEOUT_MS = 20_000;

function compare(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * True when `version` (the output of `docker compose version --short`) is a Compose that lacks
 * docker/compose#14325: at least 2.22.0 and older than the first fixed release. `null` — the version
 * command failed — and unparseable or development versions are never affected.
 */
export function needsBakeFsEntitlementWorkaround(version: string | null): boolean {
  const match = version === null ? null : COMPOSE_VERSION.exec(version.trim());
  if (!match) {
    return false;
  }
  const release = [Number(match[1]), Number(match[2]), Number(match[3])];
  return compare(release, OLDEST_COMPOSE) >= 0 && compare(release, FIRST_FIXED_COMPOSE) < 0;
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
