/**
 * Which packages a mode switch installs and removes, and how it brings the
 * install in line with the package.json it has just written. No process is
 * spawned here: the caller passes the pnpm runner, so the template's unit tests
 * can import it without the scaffold's dependencies.
 */

import modePackages from './mode-packages.json';
import type { Mode } from './worker-names.ts';

/** No website declares the Vite plugin: the adapter brings it. A website scaffolded before adapter 15 declares it. */
const CLOUDFLARE_VITE_PLUGIN_PACKAGE = '@cloudflare/vite-plugin';

/** `mode-packages.json`'s names as the specs a switch installs. */
const catalogSpecs = (names: readonly string[]): string[] =>
  names.map((name) => `${name}@catalog:`);

/**
 * Returns the list of dependencies to install and remove for the given mode.
 *
 * Every install is a name in `mode-packages.json`, which `create-gco-app add website` reads too, so that the project's
 * catalog holds each one before a switch needs it. Every install is a `catalog:` spec. A bare spec becomes a `pnpm add`
 * of whatever the registry serves, outside the catalog the scaffold's security floors and Renovate manage. wrangler is
 * retained as a workspace devDependency in both modes (other workspaces use it through `catalog:`), so neither mode
 * removes it.
 *
 * SSR mode installs `cf` beside the adapter: `pnpm deploy:<env>` and the shared deploy run `cf deploy --prebuilt`, and
 * the mode switch reads `cloudflare.config.ts` with its `@cloudflare/config`. Static mode deploys with wrangler and
 * removes both. Neither mode declares `@cloudflare/vite-plugin`, which the adapter depends on.
 *
 * Both modes render the OG image at build time (`src/og/endpoints/static.ts`), so both install satori, satori-html
 * and resvg. A fresh project already declares them, so the install filters them out; a project switched to SSR before
 * SSR prerendered the image has none of them and has `workers-og`, which both modes remove.
 */
export function getDependencyChanges(mode: Mode): { install: string[]; remove: string[] } {
  if (mode === 'ssr') {
    return {
      // workers-types is installed beside the adapter, from the catalog, so its peer range matches wrangler's.
      install: catalogSpecs([...modePackages.ssr, ...modePackages.both]),
      remove: ['workers-og', CLOUDFLARE_VITE_PLUGIN_PACKAGE],
    };
  }
  return {
    install: catalogSpecs(modePackages.both),
    remove: ['workers-og', CLOUDFLARE_VITE_PLUGIN_PACKAGE, ...modePackages.ssr],
  };
}

/**
 * Parses a dependency install spec into package name and optional version range.
 * Examples:
 * - "satori" -> { name: "satori" }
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

export interface PackageJson {
  scripts?: Record<string, string | undefined>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  [key: string]: unknown;
}

/** The package.json sections that declare a dependency. */
const DEPENDENCY_SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const;

/**
 * Returns the currently declared version range for a dependency name (if any).
 */
export function getDeclaredDependencyVersion(pkg: PackageJson, name: string): string | undefined {
  for (const section of DEPENDENCY_SECTIONS) {
    const declaredVersion = pkg[section]?.[name];
    if (declaredVersion) return declaredVersion;
  }
  return undefined;
}

/**
 * Resolves dependency operations for the target mode, filtering no-op actions.
 */
export function resolveDependencyOperations(
  mode: Mode,
  pkg: PackageJson,
): { install: string[]; remove: string[] } {
  const { install, remove } = getDependencyChanges(mode);

  return {
    install: install.filter((depSpec) => {
      const parsed = parseDependencySpec(depSpec);
      const currentVersion = getDeclaredDependencyVersion(pkg, parsed.name);
      if (!currentVersion) {
        return true;
      }
      if (!parsed.version) {
        return false;
      }
      return currentVersion !== parsed.version;
    }),
    remove: remove.filter((depName) => Boolean(getDeclaredDependencyVersion(pkg, depName))),
  };
}

/**
 * The package.json after the change: each install's spec is written into devDependencies, and each removal leaves
 * every dependency section that declares it. devDependencies are sorted as the scaffold template is,
 * so a round trip leaves no diff from pnpm's key order alone. Package names are ASCII identifiers, so they compare
 * by code unit, never the runtime's locale (`portfolio/rules/i18n.md` §4).
 */
export function applyDependencyChange(
  pkg: PackageJson,
  install: readonly string[],
  remove: readonly string[],
): PackageJson {
  const devDependencies = { ...(pkg.devDependencies ?? {}) };
  for (const depSpec of install) {
    const parsed = parseDependencySpec(depSpec);
    if (parsed.version) devDependencies[parsed.name] = parsed.version;
  }
  const next: PackageJson = { ...pkg };
  for (const section of DEPENDENCY_SECTIONS) {
    const declared = section === 'devDependencies' ? devDependencies : pkg[section];
    if (!declared) continue;
    const kept = Object.entries(declared).filter(([name]) => !remove.includes(name));
    if (section === 'devDependencies')
      kept.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    next[section] = Object.fromEntries(kept);
  }
  return next;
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

/** Runs one pnpm command and rejects when it exits non-zero. */
export type RunPnpm = (args: string[]) => Promise<void>;

/** The switch's error when `pnpm peers check` fails; pnpm has printed the unmet peers above it. */
export const PEERS_CHECK_FAILED =
  'pnpm peers check found an unmet peer (listed above). Meet it, then run the switch again.';

/**
 * Installs the change when there is one, then runs `pnpm peers check` on every
 * switch. The install exits 0 on an unmet peer, and the `pnpm add` only warns;
 * the check exits 1 on it, so the switch fails here instead of at the build
 * (gco-devkit#1558). It runs with no change too: a switch run again after a
 * failed check has nothing left to install, and must not complete on the skew.
 *
 * An install that fails calls `undo`, which puts back the package.json the switch changed for it: declarations pnpm
 * could not install would fail every later install too. A failed peers check keeps the change, because by then the
 * lockfile and `node_modules` hold it.
 */
export async function installDependencyChange(
  { install, remove }: { install: readonly string[]; remove: readonly string[] },
  runPnpm: RunPnpm,
  undo: () => Promise<void>,
): Promise<void> {
  if (install.length > 0 || remove.length > 0) {
    try {
      await runPnpm(dependencyPnpmArgs(install));
    } catch (error) {
      await undo();
      throw error;
    }
  }
  try {
    await runPnpm(['peers', 'check']);
  } catch {
    throw new Error(PEERS_CHECK_FAILED);
  }
}
