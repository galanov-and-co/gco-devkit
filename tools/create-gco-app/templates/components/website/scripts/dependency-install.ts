/**
 * How the mode switch brings the install in line with the package.json it has
 * just written. No process is spawned here, so the template's unit tests can
 * import it without the scaffold's dependencies.
 */

/**
 * Parses a dependency install spec into package name and optional version range.
 * Examples:
 * - "workers-og" -> { name: "workers-og" }
 * - "@astrojs/cloudflare@catalog:" -> { name: "@astrojs/cloudflare", version: "catalog:" }
 */
export function parseDependencySpec(spec: string): { name: string; version?: string } {
  if (spec.startsWith('@')) {
    const versionSeparator = spec.indexOf('@', 1);
    if (versionSeparator === -1) {
      return { name: spec };
    }
    return {
      name: spec.slice(0, versionSeparator),
      version: spec.slice(versionSeparator + 1),
    };
  }

  const versionSeparator = spec.indexOf('@');
  if (versionSeparator === -1) {
    return { name: spec };
  }
  return {
    name: spec.slice(0, versionSeparator),
    version: spec.slice(versionSeparator + 1),
  };
}

/**
 * The pnpm command that brings the install in line with the package.json the
 * switch has just written; the switch calls it only when a dependency changed.
 * A spec with no version is added by name; otherwise the specs are already in
 * package.json and an install resolves them. That install must update the
 * lockfile, so it says `--no-frozen-lockfile`: pnpm makes a bare install frozen
 * wherever `CI` is set, which refuses exactly this change with
 * ERR_PNPM_OUTDATED_LOCKFILE.
 */
export function dependencyPnpmArgs(install: readonly string[]): string[] {
  const bareInstalls = install.filter((depSpec) => !parseDependencySpec(depSpec).version);
  if (bareInstalls.length > 0) return ['add', '--save-dev', ...bareInstalls];
  return ['install', '--no-frozen-lockfile'];
}
