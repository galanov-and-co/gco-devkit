import semver from 'semver';

/**
 * The two checks every guard on the template catalog shares, so that a second regex in one guard cannot drift from
 * the first.
 *
 * The catalog pins each entry to one exact release, chosen once it has cleared the age gate, and Renovate moves the
 * pin after each new release. So a first-party pin trails its package's workspace version between a release and the
 * Renovate pull request that follows it, a major's included, and every guard accepts that. Only create-gco-app's
 * release gate requires a pin to equal its workspace version.
 */

const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

/** True when `spec` is one exact release, `x.y.z`: no range operator, no union, no prerelease, no protocol. */
export function isExactVersion(spec: unknown): spec is string {
  return typeof spec === 'string' && EXACT_VERSION.test(spec);
}

/**
 * True when the exact `pin` is at or below `workspaceVersion`, the version of the package in this checkout, any
 * major below included. A pin above it names a release that does not exist yet.
 */
export function isAtOrBelowWorkspace(pin: string, workspaceVersion: string): boolean {
  return semver.lte(pin, workspaceVersion);
}
