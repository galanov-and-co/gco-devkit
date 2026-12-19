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
 *  0. Render the next config file from the mode template: `wrangler.toml` (static) or `cloudflare.config.ts` (SSR).
 *     For each of the two that already exists, read the Worker names of it and of the next file, a `wrangler.toml`
 *     with wrangler's own config reader (`./wrangler-worker-names.ts`) and a `cloudflare.config.ts` with
 *     `@cloudflare/config`'s loader (`./cloudflare-config-names.ts`), and refuse — exit 1, nothing changed — if any
 *     top-level or environment name would change, unless `--retarget-workers` is passed (`./worker-names.ts` has
 *     every message). A website with neither file (a fresh scaffold) has nothing to compare.
 *
 * Switch sequence (safe even if interrupted between steps):
 *  1. Install new dependencies
 *  2. Remove old dependencies, then run `pnpm peers check`, on every switch,
 *     with or without a change: the install exits 0 on an unmet peer, and the
 *     check fails the switch on it
 *  3. Swap the frontend-mode.ts and src/i18n/server-t.ts re-exports
 *  4. Generate the correct OG route wrapper in src/pages/og/ with generated-file header
 *  5. Write the config file rendered in the preflight and delete the other mode's
 *  6. Drop the previous build's mode artifacts, the SSR Build Output among them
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

import { withReleaseBuild } from './build-release.ts';
import { withBundleInputGate } from './bundle-input-gate.ts';
import {
  CLOUDFLARE_CONFIG,
  ConfigLoaderUnavailableError,
  loadCloudflareConfigLoader,
  readCloudflareConfigNames,
  readCloudflareConfigVarKeys,
  type CloudflareConfigLoader,
} from './cloudflare-config-names.ts';
import {
  applyDependencyChange,
  installDependencyChange,
  type PackageJson,
  resolveDependencyOperations,
} from './dependency-install.ts';
import { deployScripts, withBuildMode } from './deploy-scripts.ts';
import { buildFrontendModeContent } from './frontend-mode.ts';
import { removeStaleModeArtifacts } from './mode-artifacts.ts';
import { buildOgEndpointFileContent, OG_ENDPOINT_FILENAME } from './og-endpoint.ts';
import {
  compareConfigNames,
  configFilename,
  decidePreflight,
  diffVarKeys,
  formatLostVars,
  formatReaderFault,
  formatReaderUnavailable,
  modeTemplateFilename,
  parseSwitchArgs,
  SwitchRefusedError,
  type ConfigSide,
  type Mode,
} from './worker-names.ts';
import { compatibilityDateFor, renderModeTemplate } from './wrangler-template.ts';
import {
  checkReaderCanary,
  installedRuntimeCompatibilityDate,
  loadWorkerNameReader,
  ReaderUnavailableError,
  wranglerSide,
  type WorkerNameReader,
} from './wrangler-worker-names.ts';

export { configFilename, modeTemplateFilename, parseMode, type Mode } from './worker-names.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PackageJsonScripts {
  preview?: string;
  'deploy:staging'?: string;
  'deploy:production'?: string;
  [key: string]: string | undefined;
}

const DEFAULT_WORKER_NAME = 'website-worker';

// ---------------------------------------------------------------------------
// Pure functions (content generation, validation)
// ---------------------------------------------------------------------------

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
 * Returns the updated scripts object for the given mode. Both modes get `deploy:staging` / `deploy:production`
 * (`./deploy-scripts.ts`): static deploys `wrangler.toml` with `wrangler deploy`, SSR the mode's Build Output with
 * `cf deploy --prebuilt`. Both preview with `astro preview`: in SSR mode it serves the last build's Worker, which the
 * plain `build` makes in the `development` mode. Only an SSR build makes a Worker script, so only its build scripts
 * run the bundle-input gate (`bundle-input-gate.ts`), and only SSR mode has `build:release`, its one build per
 * environment (`build-release.ts`).
 */
export function buildUpdatedScripts(mode: Mode, current: PackageJsonScripts): PackageJsonScripts {
  // Remove all mode-specific keys first so we can re-add only the correct ones
  const modeSpecificKeys = new Set(['deploy:staging', 'deploy:production']);
  const rest = Object.fromEntries(
    Object.entries(
      withReleaseBuild(mode, withBundleInputGate(mode, withBuildMode(mode, current))),
    ).filter(([key]) => !modeSpecificKeys.has(key)),
  ) as PackageJsonScripts;

  // Static: the same as `package.json.eta`, so a switch leaves a fresh scaffold's scripts as they are.
  return {
    ...rest,
    preview: 'astro preview',
    ...deployScripts(mode),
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

  console.log(
    install.length > 0
      ? `[1/7] Installing dependencies: ${install.join(', ')}`
      : '[1/7] Installing dependencies: no changes needed',
  );
  console.log(
    remove.length > 0
      ? `[2/7] Removing dependencies: ${remove.join(', ')}`
      : '[2/7] Removing dependencies: no changes needed',
  );
  if (install.length === 0 && remove.length === 0) {
    await installDependencyChange(install, remove, runPnpm);
    return;
  }

  // The declarations go into package.json first, so a plain install resolves them against the unchanged workspace
  // catalog: `pnpm add <name>@catalog:` rewrites the catalog entry, and `pnpm remove` can rewrite catalog and lockfile.
  await writePackageJson(applyDependencyChange(pkg, install, remove));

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

  // The route file SSR mode had before both modes shared `OG_ENDPOINT_FILENAME`.
  await removeFileSilent(path.join(pagesOgDir, '[...route].ts'));
  await fs.writeFile(
    path.join(pagesOgDir, OG_ENDPOINT_FILENAME),
    buildOgEndpointFileContent(mode),
    'utf8',
  );
}

/**
 * Preflight: render the next config file from the mode-specific template.
 * Rendered once, before step 1, and written by step 5.
 */
async function renderNextConfig(mode: Mode): Promise<{ text: string; packageName: unknown }> {
  const templatePath = path.join(WEBSITE_ROOT, 'src/config/templates', modeTemplateFilename(mode));
  const template = await fs.readFile(templatePath, 'utf8');
  const pkg = await readPackageJson();
  const workerName =
    typeof pkg['name'] === 'string' ? sanitizeWorkerName(pkg['name']) : DEFAULT_WORKER_NAME;
  const compatibilityDate = compatibilityDateFor(
    new Date(),
    installedRuntimeCompatibilityDate(WEBSITE_ROOT),
  );
  return {
    text: renderModeTemplate(template, { workerName, compatibilityDate }),
    packageName: pkg['name'],
  };
}

/** The readers a preflight loads, each once and only when a file of its kind is read. */
class Readers {
  #wrangler: Promise<WorkerNameReader> | undefined;
  #cloudflare: Promise<CloudflareConfigLoader> | undefined;

  /** wrangler's reader, proved on its canary first: a fault refuses the switch. */
  wrangler(tmpDir: string): Promise<WorkerNameReader> {
    this.#wrangler ??= (async () => {
      let reader: WorkerNameReader;
      try {
        reader = await loadWorkerNameReader(WEBSITE_ROOT);
      } catch (error) {
        if (error instanceof ReaderUnavailableError) {
          throw new SwitchRefusedError(formatReaderUnavailable(WEBSITE_ROOT, error.message));
        }
        throw error;
      }
      const fault = await checkReaderCanary(reader, path.join(tmpDir, 'canary'));
      if (fault !== undefined) throw new SwitchRefusedError(formatReaderFault(fault));
      return reader;
    })();
    return this.#wrangler;
  }

  cloudflare(): Promise<CloudflareConfigLoader> {
    this.#cloudflare ??= loadCloudflareConfigLoader(WEBSITE_ROOT).catch((error: unknown) => {
      if (error instanceof ConfigLoaderUnavailableError) {
        throw new SwitchRefusedError(
          formatReaderUnavailable(WEBSITE_ROOT, error.message, '@cloudflare/config'),
        );
      }
      throw error;
    });
    return this.#cloudflare;
  }
}

/** One config file as a side of the comparison, read by its kind's reader, its rejections naming `label`. */
async function sideOf(
  readers: Readers,
  file: string,
  configPath: string,
  label: string,
  tmpDir: string,
): Promise<ConfigSide> {
  if (file === 'wrangler.toml')
    return wranglerSide(await readers.wrangler(tmpDir), configPath, label);
  const loader = await readers.cloudflare();
  return {
    names: () => readCloudflareConfigNames(loader, configPath, label),
    varKeys: () => readCloudflareConfigVarKeys(loader, configPath, label),
  };
}

/**
 * Preflight: refuse a switch that would change a Worker name an existing config file deploys to, unless
 * `--retarget-workers` is passed. Throws `SwitchRefusedError` (exit 1, nothing written) or prints the notice.
 *
 * The next file is written where it is read: a `cloudflare.config.ts` imports `cf/config`, which resolves only from
 * inside the website, so it goes under `.cloudflare/` (gitignored), and is removed with the rest of the preflight's
 * files.
 */
async function preflightWorkerNames(
  mode: Mode,
  retargetWorkers: boolean,
  next: { text: string; packageName: unknown },
): Promise<void> {
  const currentFiles = ['wrangler.toml', CLOUDFLARE_CONFIG].filter((file) =>
    existsSync(path.join(WEBSITE_ROOT, file)),
  );
  if (currentFiles.length === 0) {
    return;
  }
  const nextFile = configFilename(mode);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gco-mode-switch-'));
  await fs.mkdir(path.join(WEBSITE_ROOT, '.cloudflare'), { recursive: true });
  const nextDir = await fs.mkdtemp(path.join(WEBSITE_ROOT, '.cloudflare', 'mode-switch-'));
  try {
    const nextPath = path.join(nextDir, nextFile);
    await fs.writeFile(nextPath, next.text, 'utf8');
    const readers = new Readers();
    for (const currentFile of currentFiles) {
      const result = await compareConfigNames({
        next: await sideOf(
          readers,
          nextFile,
          nextPath,
          `src/config/templates/${modeTemplateFilename(mode)} (rendered)`,
          tmpDir,
        ),
        current: await sideOf(
          readers,
          currentFile,
          path.join(WEBSITE_ROOT, currentFile),
          currentFile,
          tmpDir,
        ),
      });
      const decision = decidePreflight(result, {
        retargetWorkers,
        mode,
        packageName: next.packageName,
        currentFile,
      });
      if ('refusal' in decision) {
        throw new SwitchRefusedError(decision.refusal);
      }
      console.log(decision.notice);
      if (result.kind === 'compared') {
        const lost = diffVarKeys(result.currentVars ?? {}, result.nextVars ?? {});
        for (const warning of formatLostVars(mode, lost)) console.warn(warning);
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
    await fs.rm(nextDir, { recursive: true, force: true });
  }
}

/** Step 5: Write the config file the preflight rendered, and delete the other mode's. */
async function switchConfigFile(mode: Mode, text: string): Promise<void> {
  const file = configFilename(mode);
  const other = configFilename(mode === 'static' ? 'ssr' : 'static');
  console.log(`[5/7] Creating ${file} from template, removing ${other}`);
  await fs.writeFile(path.join(WEBSITE_ROOT, file), text, 'utf8');
  await removeFileSilent(path.join(WEBSITE_ROOT, other));
}

/**
 * Step 6: Drop the outgoing mode's build artifacts, in both directions: a switch invalidates the previous build. See
 * `./mode-artifacts.ts`.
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

  const nextConfig = await renderNextConfig(mode);
  await preflightWorkerNames(mode, retargetWorkers, nextConfig);

  await switchDependencies(mode);
  await switchFrontendMode(mode);
  await switchOgEndpoint(mode);
  await switchConfigFile(mode, nextConfig.text);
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
