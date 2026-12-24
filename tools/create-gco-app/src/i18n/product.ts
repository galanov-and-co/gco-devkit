/**
 * The scaffolder's touches on a product's languages: it refuses a spec whose `i18n` block the templates cannot serve,
 * `create` drops the template's catalogs for the languages the new product does not ship, and it runs `gco-i18n sync`
 * once the components exist, so a scaffold holds every file `sync` commits and builds before its first install
 * (`devkit/how-to/sync-and-check-locales.md` §2).
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  catalogPath,
  EN_FILE,
  formatReport,
  isNewShape,
  LOCK_FILE,
  preflight,
  readLock,
  readProduct,
  SETS_FILE,
  sync,
  updateLock,
} from '@galanov-and-co/i18n-cli';
import type { SyncResult } from '@galanov-and-co/i18n-cli';
import semver from 'semver';

import { NEEDED_FLOORS } from '../dependencies/needed-floors.js';
import { UPGRADE_HOWTO_URL } from '../dependencies/upgrade-howto.js';
import type { I18nBlock } from '../manifest/read.js';

/**
 * Refuse an `i18n` block that is not of the `maxTier` shape: the templates read their languages from what `sync`
 * writes, and `sync` reads only that shape.
 */
export function requireMaxTierShape(i18n: I18nBlock | undefined, specPath: string): void {
  if (isNewShape(i18n)) return;
  const found = i18n === undefined ? 'has no `i18n` block' : 'has an `i18n` block of the `locales` shape';
  throw new Error(
    `${specPath} ${found}; the website, Worker and mobile templates need the \`maxTier\` shape ` +
      '(`{ "defaultLocale": "en", "maxTier": 1 }`, devkit/how-to/sync-and-check-locales.md §1). ' +
      'Migrate the block, then run the command again.',
  );
}

const I18N_CLI = '@galanov-and-co/i18n-cli';

/** The part of i18n-cli's library that a preflight and a sync call. */
export type I18nTool = Pick<typeof import('@galanov-and-co/i18n-cli'), 'formatReport' | 'preflight' | 'readProduct' | 'sync'>;

/** The i18n-cli create-gco-app depends on: the newest release of its range, whatever release a project pins. */
const BUNDLED: I18nTool = { formatReport, preflight, readProduct, sync };

/**
 * The package.json of the i18n-cli the project at `root` resolves: the nearest install from `root` up, as the preflight
 * looks. `require.resolve` from `root` would also search `NODE_PATH`, where pnpm's bin shims put create-gco-app's own.
 */
function installedManifest(root: string): string | undefined {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'node_modules', I18N_CLI, 'package.json');
    if (existsSync(manifest)) return manifest;
    if (path.dirname(dir) === dir) return undefined;
  }
}

const versionIn = (manifest: string): string =>
  (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version;

/**
 * The i18n-cli that `add` runs on the project at `root`: the one installed there, since the preflight refuses a tool
 * that is not the release the project resolves and a project pins one release (gco-devkit#1988), or the bundled one
 * when none is installed. An installed release of another major, or below the floor the templates need, is refused:
 * its library and what it writes are not the ones this create-gco-app is built on.
 */
export async function projectI18nTool(root: string): Promise<I18nTool> {
  const manifest = installedManifest(root);
  if (manifest === undefined) return BUNDLED;
  const installed = versionIn(manifest);
  const found = `Nothing was changed: the project has ${I18N_CLI} ${installed} installed`;
  const major = semver.major(versionIn(createRequire(import.meta.url).resolve(`${I18N_CLI}/package.json`)));
  if (semver.major(installed) > major) {
    throw new Error(
      `${found}, and this create-gco-app works with ${major}.x. Run the command again with the newest create-gco-app.`,
    );
  }
  const floor = NEEDED_FLOORS[I18N_CLI]!;
  const needed = semver.major(floor) === major ? floor : `${major}.0.0`;
  if (semver.lt(installed, needed)) {
    const catalog = path.join(root, 'pnpm-workspace.yaml');
    const advice =
      semver.major(installed) === major
        ? `Set its entry in the catalog of ${catalog} to ${needed} or later`
        : `If the catalog in ${catalog} holds an older one, take the sections of the upgrade guide the project does ` +
          `not carry yet (${UPGRADE_HOWTO_URL})`;
    throw new Error(
      `${found}, and this add needs ${needed} or later. ${advice}. Then run \`pnpm install\` and the command again.`,
    );
  }
  try {
    // The package resolves its own name through its `exports`.
    return (await import(pathToFileURL(createRequire(manifest).resolve(I18N_CLI)).href)) as I18nTool;
  } catch (error) {
    throw new Error(
      `${found}, but it cannot be loaded: ${error instanceof Error ? error.message : String(error)}\n` +
        "Delete the project's `node_modules`, run `pnpm install`, then run the command again.",
      { cause: error },
    );
  }
}

/**
 * Run `gco-i18n sync`'s preflight on the product at `root` as it stands, before a command writes into it: a problem
 * throws with the tool's own report, so the command refuses with nothing written (gco-devkit#1385).
 */
export function assertProductSyncable(root: string, tool: I18nTool): void {
  const { problems, ready } = tool.preflight(tool.readProduct(root), 'sync');
  if (ready === undefined) throw new Error(tool.formatReport(problems, 'nothing was changed'));
}

/**
 * Run `gco-i18n sync` on the product at `root`; a preflight problem throws with the tool's own report. `create` runs
 * the bundled tool, as nothing is installed yet; `add` passes the project's (`projectI18nTool`).
 */
export function syncProduct(root: string, tool: I18nTool = BUNDLED): SyncResult {
  const product = tool.readProduct(root);
  const { problems, ready } = tool.preflight(product, 'sync');
  if (ready === undefined) throw new Error(tool.formatReport(problems, 'nothing was changed'));
  return tool.sync(product, ready);
}

/**
 * Remove from the fresh scaffold at `root` what the template carries for a language the product does not ship: its
 * catalog, and its entries, signals and catalog hash in the lock. The template holds every language the registry
 * has, a product ships the ones its spec selects, and `gco-i18n check` refuses a catalog no component ships. Returns
 * the languages removed. Only `create` calls it, on files it has just copied: in a product, a catalog outside the
 * set is the owner's to delete.
 */
export function dropUnshippedLanguages(root: string): string[] {
  const product = readProduct(root);
  const { problems, ready } = preflight(product, 'sync');
  if (ready === undefined) throw new Error(formatReport(problems, 'nothing was changed'));
  const shipped = new Set(ready.languages);
  const lockFile = path.join(root, LOCK_FILE);
  const lock = readLock(lockFile);
  const held = readdirSync(path.join(root, path.dirname(EN_FILE)))
    .filter((name) => name.endsWith('.json') && catalogPath(name.slice(0, -'.json'.length)) !== SETS_FILE)
    .map((name) => name.slice(0, -'.json'.length));
  const recorded = Object.keys(lock.files)
    .filter((file) => file !== SETS_FILE && file === catalogPath(path.basename(file, '.json')))
    .map((file) => path.basename(file, '.json'));
  const dropped = [...new Set([...held, ...Object.keys(lock.entries), ...Object.keys(lock.languages), ...recorded])]
    .filter((tag) => !shipped.has(tag))
    .sort();
  if (dropped.length === 0) return dropped;
  for (const tag of dropped) rmSync(path.join(root, catalogPath(tag)), { force: true });
  updateLock(lockFile, (current) => {
    for (const tag of dropped) {
      delete current.entries[tag];
      delete current.languages[tag];
      delete current.files[catalogPath(tag)];
    }
  });
  return dropped;
}
