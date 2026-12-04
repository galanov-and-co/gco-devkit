/**
 * Mode switch script for the website.
 *
 * Usage:
 *   tsx scripts/switch-frontend-mode.ts static
 *   tsx scripts/switch-frontend-mode.ts ssr [--retarget-workers]
 *
 * Runs from the `website/` directory. All file paths are relative to `website/`.
 *
 * Preflight, before anything is written:
 *  0. Render the next wrangler.toml from the mode template. When a wrangler.toml
 *     already exists, read the Worker names of both files with wrangler's own
 *     config reader (`./wrangler-worker-names.ts`) and refuse — exit 1, nothing
 *     changed — if any top-level or `[env.<name>]` name would change, unless
 *     `--retarget-workers` is passed (`./worker-names.ts` has every message).
 *     A missing wrangler.toml (a fresh scaffold) has nothing to compare.
 *
 * Switch sequence (safe even if interrupted between steps):
 *  1. Install new dependencies
 *  2. Remove old dependencies, then run `pnpm peers check`, on every switch,
 *     with or without a change: the install exits 0 on an unmet peer, and the
 *     check fails the switch on it
 *  3. Swap the frontend-mode.ts and src/i18n/server-t.ts re-exports
 *  4. Generate the correct OG route wrapper in src/pages/og/ with generated-file header
 *  5. Write the wrangler.toml rendered in the preflight
 *  6. Drop the previous build's mode artifacts
 *  7. Update package.json preview/deploy scripts, have an SSR build run the bundle-input gate
 *     (`./bundle-input-gate.ts`), and add `build:release` in SSR mode only (`./build-release.ts`)
 *
 * `public/.assetsignore` is not the switch's: `gco-i18n sync` writes and commits it, in both modes.
 */

import { execa } from 'execa';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMPONENT_ROOT } from '../src/i18n/component-root.ts';
import { withReleaseBuild } from './build-release.ts';
import { withBundleInputGate } from './bundle-input-gate.ts';
import { installDependencyChange, parseDependencySpec } from './dependency-install.ts';
import { deployScripts } from './deploy-scripts.ts';
import { removeStaleModeArtifacts } from './mode-artifacts.ts';
import {
  decidePreflight,
  diffVarKeys,
  formatLostVars,
  formatReaderUnavailable,
  parseSwitchArgs,
  SwitchRefusedError,
  wranglerTemplateFilename,
  type Mode,
} from './worker-names.ts';
import { compatibilityDateFor, renderWranglerTomlTemplate } from './wrangler-template.ts';
import {
  compareWorkerNames,
  installedRuntimeCompatibilityDate,
  loadWorkerNameReader,
  ReaderUnavailableError,
} from './wrangler-worker-names.ts';

export { parseMode, wranglerTemplateFilename, type Mode } from './worker-names.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PackageJsonScripts {
  preview?: string;
  'deploy:staging'?: string;
  'deploy:production'?: string;
  [key: string]: string | undefined;
}

export interface PackageJson {
  scripts?: PackageJsonScripts;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  [key: string]: unknown;
}

const ASTRO_CLOUDFLARE_PACKAGE = '@astrojs/cloudflare';
const ASTRO_CLOUDFLARE_SSR_SPEC = '@astrojs/cloudflare@catalog:';
const CLOUDFLARE_WORKERS_TYPES_PACKAGE = '@cloudflare/workers-types';
const CLOUDFLARE_WORKERS_TYPES_SSR_SPEC = '@cloudflare/workers-types@catalog:';
const SATORI_STATIC_SPEC = 'satori@catalog:';
const SATORI_HTML_STATIC_SPEC = 'satori-html@catalog:';
const RESVG_STATIC_SPEC = '@resvg/resvg-js@catalog:';
const DEFAULT_WORKER_NAME = 'website-worker';

// ---------------------------------------------------------------------------
// Pure functions (content generation, validation)
// ---------------------------------------------------------------------------

/**
 * Returns the single-line re-export content for frontend-mode.ts for the given mode.
 */
export function buildFrontendModeContent(mode: Mode): string {
  if (mode === 'static') {
    return `export { modeConfig } from './modes/static.ts';\n`;
  }
  return `export { modeConfig } from './modes/ssr-workers.ts';\n`;
}

/**
 * Returns the one-line re-export of `src/i18n/server-t.ts` for the given mode: the catalogs read from
 * `public/_i18n/` at build (static), or through the `ASSETS` binding per request in workerd (SSR); and the suggestion
 * line, decided in the browser (static) or per request on the server (SSR).
 */
export function buildServerTContent(mode: Mode): string {
  const variant = mode === 'static' ? 'static' : 'ssr-workers';
  return `export { SERVED_LOCALES, serverOffer, serverT } from './server-t/${variant}.ts';\n`;
}

/**
 * Returns the generated-file header comment for the OG endpoint file.
 */
export function buildOgEndpointHeader(mode: Mode): string {
  const sourceFile = mode === 'static' ? 'static.ts' : 'ssr-workers.ts';
  return [
    `// THIS FILE IS GENERATED by \`pnpm mode:${mode}\` — DO NOT EDIT DIRECTLY.`,
    `// Source of truth: src/og/endpoints/${sourceFile}`,
    '',
  ].join('\n');
}

/**
 * Returns the target OG endpoint filename for the given mode.
 * Static mode: [...route].png.ts (PNG file response)
 * SSR mode:    [...route].ts (any response type)
 */
export function ogEndpointTargetFilename(mode: Mode): string {
  return mode === 'static' ? '[...route].png.ts' : '[...route].ts';
}

/**
 * Returns the generated OG route wrapper file content for the given mode.
 */
export function buildOgEndpointFileContent(mode: Mode): string {
  const header = buildOgEndpointHeader(mode);
  if (mode === 'static') {
    return `${header}export { GET, getStaticPaths } from '@/og/endpoints/static.ts';\n`;
  }
  return `${header}export { GET, prerender } from '@/og/endpoints/ssr-workers.ts';\n`;
}

/**
 * Returns a wrangler-safe worker name generated from package.json name.
 * - Removes npm scope
 * - Lowercases
 * - Replaces unsupported characters with "-"
 */
export function sanitizeWorkerName(name: string | undefined): string {
  if (!name) {
    return DEFAULT_WORKER_NAME;
  }

  const withoutScope = name.replace(/^@[^/]+\//, '');
  const normalized = withoutScope
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  return normalized || DEFAULT_WORKER_NAME;
}

/**
 * Returns the list of dependencies to install and remove for the given mode.
 */
export function getDependencyChanges(mode: Mode): { install: string[]; remove: string[] } {
  if (mode === 'ssr') {
    return {
      // wrangler is retained as a workspace devDep in both modes (used by other workspaces via catalog:)
      // Install through workspace catalog so versions stay centrally managed.
      // install workers-types peer compatible with wrangler to avoid unmet peer warnings
      install: ['workers-og', ASTRO_CLOUDFLARE_SSR_SPEC, CLOUDFLARE_WORKERS_TYPES_SSR_SPEC],
      remove: ['satori', 'satori-html', '@resvg/resvg-js'],
    };
  }
  // static
  return {
    // Restore the scaffold's exact catalog declarations. Bare `pnpm add`
    // specs resolve to semver ranges and make static → SSR → static drift in
    // package.json, pnpm-workspace.yaml and the lockfile.
    install: [SATORI_STATIC_SPEC, SATORI_HTML_STATIC_SPEC, RESVG_STATIC_SPEC],
    // wrangler is retained in both modes (used by other workspaces via catalog:) — do not remove
    remove: ['workers-og', ASTRO_CLOUDFLARE_PACKAGE, CLOUDFLARE_WORKERS_TYPES_PACKAGE],
  };
}

/**
 * Collects dependency names declared in package.json across dependency fields.
 */
export function getDeclaredDependencies(pkg: PackageJson): Set<string> {
  const dependencySections = [
    pkg.dependencies,
    pkg.devDependencies,
    pkg.optionalDependencies,
    pkg.peerDependencies,
  ];

  return new Set(dependencySections.flatMap((section) => (section ? Object.keys(section) : [])));
}

/**
 * Returns the currently declared version range for a dependency name (if any).
 */
export function getDeclaredDependencyVersion(pkg: PackageJson, name: string): string | undefined {
  const dependencySections = [
    pkg.dependencies,
    pkg.devDependencies,
    pkg.optionalDependencies,
    pkg.peerDependencies,
  ];

  for (const section of dependencySections) {
    const declaredVersion = section?.[name];
    if (declaredVersion) {
      return declaredVersion;
    }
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
 * Returns the updated scripts object for the given mode.
 * Both modes deploy via `wrangler deploy` (static serves assets-only, ssr runs the
 * Worker), so both get `deploy:staging` / `deploy:production`. `preview` differs:
 * static uses `astro preview`, ssr uses `wrangler dev`. And only an SSR build makes a
 * Worker script, so only its build scripts run the bundle-input gate (`bundle-input-gate.ts`),
 * and only SSR mode has `build:release`, its one build per environment (`build-release.ts`).
 */
export function buildUpdatedScripts(
  mode: Mode,
  current: PackageJsonScripts,
  componentRoot: string = COMPONENT_ROOT,
): PackageJsonScripts {
  // Remove all mode-specific keys first so we can re-add only the correct ones
  const modeSpecificKeys = new Set(['deploy:staging', 'deploy:production']);
  const rest = Object.fromEntries(
    Object.entries(withReleaseBuild(mode, withBundleInputGate(mode, current))).filter(
      ([key]) => !modeSpecificKeys.has(key),
    ),
  ) as PackageJsonScripts;

  // Static: the same as `package.json.eta`, so a switch leaves a fresh scaffold's scripts as they are. SSR: the
  // build's flattened config, with `--config` and no `--env` (`./deploy-scripts.ts`).
  const deploy = deployScripts(mode, componentRoot);

  if (mode === 'static') {
    return {
      ...rest,
      preview: 'astro preview',
      ...deploy,
    };
  }

  // SSR mode: wrangler-based preview + deploy scripts
  return {
    ...rest,
    preview: 'wrangler dev --port 4321',
    ...deploy,
  };
}

// ---------------------------------------------------------------------------
// Side-effect functions (file I/O, pnpm commands)
// ---------------------------------------------------------------------------

const WEBSITE_ROOT = path.resolve(process.env['WEBSITE_ROOT'] ?? process.cwd());

/** Runs a pnpm command from the website root directory. */
async function runPnpm(args: string[]): Promise<void> {
  await execa('pnpm', args, { cwd: WEBSITE_ROOT, stdio: 'inherit' });
}

/** Reads and parses package.json from the website root. */
async function readPackageJson(): Promise<PackageJson> {
  const raw = await fs.readFile(path.join(WEBSITE_ROOT, 'package.json'), 'utf8');
  return JSON.parse(raw) as PackageJson;
}

/** Writes package.json back to the website root. */
async function writePackageJson(pkg: PackageJson): Promise<void> {
  const content = `${JSON.stringify(pkg, null, 2)}\n`;
  await fs.writeFile(path.join(WEBSITE_ROOT, 'package.json'), content, 'utf8');
}

/** Removes a file, silently ignoring ENOENT. */
async function removeFileSilent(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

/** Step 1 & 2: Install new deps, remove old deps. */
async function switchDependencies(mode: Mode): Promise<void> {
  const pkg = await readPackageJson();
  const { install, remove } = resolveDependencyOperations(mode, pkg);
  const devDependencies = { ...(pkg.devDependencies ?? {}) };

  console.log(
    install.length > 0
      ? `[1/7] Installing dependencies: ${install.join(', ')}`
      : '[1/7] Installing dependencies: no changes needed',
  );
  for (const depSpec of install) {
    const parsed = parseDependencySpec(depSpec);
    if (parsed.version) devDependencies[parsed.name] = parsed.version;
  }

  console.log(
    remove.length > 0
      ? `[2/7] Removing dependencies: ${remove.join(', ')}`
      : '[2/7] Removing dependencies: no changes needed',
  );
  if (install.length === 0 && remove.length === 0) {
    await installDependencyChange(install, remove, runPnpm);
    return;
  }

  for (const depName of remove) delete devDependencies[depName];

  // Keep the generated package stable across a round-trip. `pnpm add` updates
  // an existing workspace catalog entry when passed `@catalog:` and `pnpm
  // remove` can rewrite the catalog/lockfile; editing catalog declarations in
  // package.json first lets a plain install resolve against the unchanged
  // source-of-truth catalog. Sorting matches the scaffold template and avoids
  // a package diff caused only by pnpm's key normalization. Package names are
  // ASCII identifiers, so they compare by code unit, never the runtime's locale
  // (`portfolio/rules/i18n.md` §4).
  const sortedDevDependencies = Object.fromEntries(
    Object.entries(devDependencies).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  );
  await writePackageJson({ ...pkg, devDependencies: sortedDevDependencies });

  await installDependencyChange(install, remove, runPnpm);
}

/** Step 3: Write frontend-mode.ts and src/i18n/server-t.ts with the mode's re-exports. */
async function switchFrontendMode(mode: Mode): Promise<void> {
  console.log('[3/7] Updating src/config/frontend-mode.ts and src/i18n/server-t.ts');
  await fs.writeFile(
    path.join(WEBSITE_ROOT, 'src/config/frontend-mode.ts'),
    buildFrontendModeContent(mode),
    'utf8',
  );
  await fs.writeFile(
    path.join(WEBSITE_ROOT, 'src/i18n/server-t.ts'),
    buildServerTContent(mode),
    'utf8',
  );
}

/** Step 4: Generate OG route wrapper in pages/og/ with generated-file header. */
async function switchOgEndpoint(mode: Mode): Promise<void> {
  console.log('[4/7] Updating OG endpoint in src/pages/og/');

  const pagesOgDir = path.join(WEBSITE_ROOT, 'src/pages/og');

  // Remove both possible target files first
  await removeFileSilent(path.join(pagesOgDir, '[...route].png.ts'));
  await removeFileSilent(path.join(pagesOgDir, '[...route].ts'));

  // Write target wrapper with generated-file header
  const content = buildOgEndpointFileContent(mode);
  const targetPath = path.join(pagesOgDir, ogEndpointTargetFilename(mode));
  await fs.writeFile(targetPath, content, 'utf8');
}

/**
 * Preflight: render the next wrangler.toml from the mode-specific template.
 * Rendered once, before step 1, and written by step 5.
 */
async function renderNextWranglerToml(mode: Mode): Promise<{ text: string; packageName: unknown }> {
  const templatePath = path.join(
    WEBSITE_ROOT,
    'src/config/templates',
    wranglerTemplateFilename(mode),
  );
  const template = await fs.readFile(templatePath, 'utf8');
  const pkg = await readPackageJson();
  const workerName =
    typeof pkg['name'] === 'string' ? sanitizeWorkerName(pkg['name']) : DEFAULT_WORKER_NAME;
  const compatibilityDate = compatibilityDateFor(
    new Date(),
    installedRuntimeCompatibilityDate(WEBSITE_ROOT),
  );
  return {
    text: renderWranglerTomlTemplate(template, { workerName, compatibilityDate }),
    packageName: pkg['name'],
  };
}

/**
 * Preflight: refuse a switch that would change a Worker name the existing
 * wrangler.toml deploys to, unless `--retarget-workers` is passed. Throws
 * `SwitchRefusedError` (exit 1, nothing written) or prints the notice.
 */
async function preflightWorkerNames(
  mode: Mode,
  retargetWorkers: boolean,
  next: { text: string; packageName: unknown },
): Promise<void> {
  const currentPath = path.join(WEBSITE_ROOT, 'wrangler.toml');
  if (!existsSync(currentPath)) {
    return;
  }
  let reader;
  try {
    reader = await loadWorkerNameReader(WEBSITE_ROOT);
  } catch (error) {
    if (error instanceof ReaderUnavailableError) {
      throw new SwitchRefusedError(formatReaderUnavailable(WEBSITE_ROOT, error.message));
    }
    throw error;
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gco-mode-switch-'));
  try {
    const result = await compareWorkerNames({
      reader,
      nextText: next.text,
      nextLabel: `src/config/templates/${wranglerTemplateFilename(mode)} (rendered)`,
      currentPath,
      tmpDir,
    });
    const decision = decidePreflight(result, {
      retargetWorkers,
      mode,
      packageName: next.packageName,
    });
    if ('refusal' in decision) {
      throw new SwitchRefusedError(decision.refusal);
    }
    console.log(decision.notice);
    if (result.kind === 'compared') {
      const lost = diffVarKeys(result.currentVars ?? {}, result.nextVars ?? {});
      for (const warning of formatLostVars(mode, lost)) console.warn(warning);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

/** Step 5: Write the wrangler.toml the preflight rendered. */
async function switchWranglerToml(wranglerToml: string): Promise<void> {
  console.log('[5/7] Creating wrangler.toml from template');
  await fs.writeFile(path.join(WEBSITE_ROOT, 'wrangler.toml'), wranglerToml, 'utf8');
}

/**
 * Step 6: Drop the outgoing mode's build artifacts, in both directions: a switch invalidates the previous build,
 * and a stale `.wrangler/deploy/config.json` left by an SSR build stops `wrangler dev` starting in static mode
 * even though the static build succeeded. See `./mode-artifacts.ts`.
 */
async function dropModeArtifacts(): Promise<void> {
  const removed = await removeStaleModeArtifacts(WEBSITE_ROOT);
  console.log(
    removed.length > 0
      ? `[6/7] Removing stale build artifacts: ${removed.join(', ')}`
      : '[6/7] Removing stale build artifacts: none present',
  );
}

/** Step 7: Update package.json scripts. */
async function switchPackageJsonScripts(mode: Mode): Promise<void> {
  console.log('[7/7] Updating package.json scripts');
  const pkg = await readPackageJson();
  const currentScripts = pkg.scripts ?? {};
  const updatedScripts = buildUpdatedScripts(mode, currentScripts);
  await writePackageJson({ ...pkg, scripts: updatedScripts });
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { mode, retargetWorkers } = parseSwitchArgs(process.argv.slice(2));

  console.log(`Switching website to ${mode.toUpperCase()} mode...`);

  const wranglerToml = await renderNextWranglerToml(mode);
  await preflightWorkerNames(mode, retargetWorkers, wranglerToml);

  await switchDependencies(mode);
  await switchFrontendMode(mode);
  await switchOgEndpoint(mode);
  await switchWranglerToml(wranglerToml.text);
  await dropModeArtifacts();
  await switchPackageJsonScripts(mode);

  console.log(`Done. Website is now in ${mode.toUpperCase()} mode.`);
}

// Only run when executed directly (not imported as a module in tests).
// Compares the resolved file path of this module against the entry point
// argument passed to tsx/node.
const thisFile = fileURLToPath(import.meta.url);
const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (thisFile === entryFile) {
  main().catch((error: unknown) => {
    if (error instanceof SwitchRefusedError) {
      console.error(error.message);
    } else {
      console.error(
        `Mode switch failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    process.exit(1);
  });
}
