/**
 * Reads the Worker names and vars an SSR website's `cloudflare.config.ts` deploys, one mode at a time.
 *
 * The file's default export is resolved per mode, as `astro build --mode <mode>` resolves it: `development` is read
 * as the top level and `staging` and `production` as the environments of the same names, so its names compare with a
 * `wrangler.toml`'s (`worker-names.ts`).
 *
 * Two loaders read it:
 *
 * - **`@cloudflare/config`'s own** (`loadAndParseConfig`), from the `cf` this website installs, whenever it resolves:
 *   it validates the file as `cf deploy` and the Vite plugin do. The file imports `cf/config`, which resolves only from
 *   inside the website, so a file to be read with it is written there.
 * - **A stand-in**, in a website that does not install `cf`: static mode, switching to SSR. It evaluates the file with
 *   `cf/config` replaced by plain functions (`defineConfig` returns its argument; each `triggers.*` and `bindings.*`
 *   call returns its options and its kind), so a name or route reads as the file writes it. It validates nothing.
 *
 * Every `cf/config` import of the file must be the one `from 'cf/config'` line the template writes; the stand-in
 * refuses a file without it, rather than reading something it cannot evaluate.
 */

import fs from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { VarKeys, WorkerNames } from './worker-names.ts';

/** SSR mode's config file at the website root. */
export const CLOUDFLARE_CONFIG = 'cloudflare.config.ts';

/** The modes a website's config answers for, and the target each is compared as. */
export const MODE_TARGETS = {
  development: 'top-level',
  staging: '[env.staging]',
  production: '[env.production]',
} as const;

/** Resolves the `worker` of a config file's case for one mode. */
export interface CloudflareConfigLoader {
  /** `@cloudflare/config <version>`, or `stand-in`. */
  readonly version: string;
  /** The resolved `worker` for `mode`. Throws when the file is rejected or has no `worker`. */
  readonly worker: (configPath: string, mode: string) => Promise<Record<string, unknown>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The first `node_modules/<name>/package.json` walking up from `from` (by hand: see `wrangler-worker-names.ts`). */
function findInstalledManifest(from: string, name: string): string | undefined {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'node_modules', name, 'package.json');
    if (fs.existsSync(manifest)) return manifest;
    if (dir === path.dirname(dir)) return undefined;
  }
}

/** The ESM entry a package's `exports['.']` names. */
function importEntry(manifest: string): string | undefined {
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8')) as {
    exports?: Record<string, unknown>;
  };
  const root = pkg.exports?.['.'];
  const entry = isRecord(root) ? (root['import'] ?? root['default']) : root;
  return typeof entry === 'string' ? path.join(path.dirname(manifest), entry) : undefined;
}

/** `cf/config` as plain functions: what the stand-in evaluates a config file against. */
const STAND_IN_MODULE = `
const kind = (type) => (options = {}) => ({ ...options, type });
const byKind = () => new Proxy({}, { get: (_, type) => kind(String(type)) });
export const defineConfig = (config) => config;
export const defineWorker = (worker) => worker;
export const triggers = byKind();
export const bindings = byKind();
export const exports = byKind();
`;

/** The one import line the template writes. */
const CF_CONFIG_IMPORT = /from\s+(['"])cf\/config\1/;

/** A loader that reads the file with `cf/config` replaced by plain functions. */
export function standInLoader(): CloudflareConfigLoader {
  return {
    version: 'stand-in',
    worker: async (configPath, mode) => {
      const text = await readFile(configPath, 'utf8');
      if (!CF_CONFIG_IMPORT.test(text)) {
        throw new Error(`${configPath} does not import 'cf/config'`);
      }
      const dir = await mkdtemp(path.join(os.tmpdir(), 'gco-cf-config-'));
      try {
        const standIn = path.join(dir, 'cf-config.mjs');
        await writeFile(standIn, STAND_IN_MODULE, 'utf8');
        const copy = path.join(dir, 'cloudflare.config.ts');
        await writeFile(
          copy,
          text.replace(CF_CONFIG_IMPORT, `from '${pathToFileURL(standIn).href}'`),
          'utf8',
        );
        const module = (await import(pathToFileURL(copy).href)) as { default?: unknown };
        const exported = module.default;
        const config: unknown =
          typeof exported === 'function'
            ? await (exported as (context: unknown) => unknown)({ mode, isPreview: false })
            : exported;
        if (!isRecord(config) || !isRecord(config['worker'])) {
          throw new Error(`${configPath} resolves no \`worker\` for mode "${mode}"`);
        }
        return config['worker'];
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

/** `cf` resolves from the website root but `@cloudflare/config`'s loader cannot be loaded: an install fault. */
export class ConfigLoaderUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ConfigLoaderUnavailableError';
  }
}

/**
 * `@cloudflare/config`'s loader from the `cf` the website installs, or the stand-in when it installs no `cf`.
 * Throws `ConfigLoaderUnavailableError` when `cf` is installed and its loader is not usable.
 */
export async function loadCloudflareConfigLoader(
  websiteRoot: string,
): Promise<CloudflareConfigLoader> {
  const cf = findInstalledManifest(websiteRoot, 'cf');
  if (cf === undefined) return standInLoader();
  // From cf's real directory: under pnpm, `@cloudflare/config` is cf's dependency, not the website's.
  const manifest = findInstalledManifest(path.dirname(fs.realpathSync(cf)), '@cloudflare/config');
  const entry = manifest === undefined ? undefined : importEntry(manifest);
  if (manifest === undefined || entry === undefined) {
    throw new ConfigLoaderUnavailableError('"@cloudflare/config" does not resolve from cf');
  }
  let loaded: Record<string, unknown>;
  try {
    loaded = (await import(pathToFileURL(entry).href)) as Record<string, unknown>;
  } catch (error) {
    throw new ConfigLoaderUnavailableError(
      `importing @cloudflare/config threw: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`,
    );
  }
  const loadAndParseConfig = loaded['loadAndParseConfig'];
  if (typeof loadAndParseConfig !== 'function') {
    throw new ConfigLoaderUnavailableError(
      '@cloudflare/config has no function export "loadAndParseConfig"',
    );
  }
  const version = (JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version?: unknown }).version;
  return {
    version: `@cloudflare/config ${typeof version === 'string' ? version : 'unknown version'}`,
    worker: async (configPath, mode) => {
      const { config } = await (
        loadAndParseConfig as (p: string, c: unknown) => Promise<{ config: unknown }>
      )(configPath, { mode, isPreview: false });
      if (!isRecord(config) || !isRecord(config['worker'])) {
        throw new Error(`${configPath} resolves no \`worker\` for mode "${mode}"`);
      }
      return config['worker'];
    },
  };
}

function maskPath(message: string, configPath: string, label: string): string {
  const absolute = path.resolve(configPath);
  return [absolute, pathToFileURL(absolute).href, path.relative(process.cwd(), absolute)]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce((masked, spelling) => masked.replaceAll(spelling, label), message);
}

/** Each mode's resolved `worker`. Throws with the loader's message, the path masked by `label`. */
async function workers(
  loader: CloudflareConfigLoader,
  configPath: string,
  label: string,
): Promise<Record<keyof typeof MODE_TARGETS, Record<string, unknown>>> {
  const read = {} as Record<keyof typeof MODE_TARGETS, Record<string, unknown>>;
  try {
    for (const mode of Object.keys(MODE_TARGETS) as (keyof typeof MODE_TARGETS)[]) {
      read[mode] = await loader.worker(configPath, mode);
    }
  } catch (error) {
    throw new Error(
      maskPath(error instanceof Error ? error.message : String(error), configPath, label),
    );
  }
  return read;
}

/** The Worker names of each mode. */
export async function readCloudflareConfigNames(
  loader: CloudflareConfigLoader,
  configPath: string,
  label: string,
): Promise<WorkerNames> {
  const read = await workers(loader, configPath, label);
  const name = (worker: Record<string, unknown>) =>
    typeof worker['name'] === 'string' ? worker['name'] : undefined;
  return {
    topLevel: name(read.development),
    env: { staging: name(read.staging), production: name(read.production) },
  };
}

/** The plain-value bindings (`text`, `json`) each mode's `env` declares: what a `wrangler.toml` calls `vars`. */
export async function readCloudflareConfigVarKeys(
  loader: CloudflareConfigLoader,
  configPath: string,
  label: string,
): Promise<VarKeys> {
  const read = await workers(loader, configPath, label);
  return Object.fromEntries(
    Object.entries(MODE_TARGETS).map(([mode, target]) => {
      const env = read[mode as keyof typeof MODE_TARGETS]['env'];
      const keys = isRecord(env)
        ? Object.entries(env)
            .filter(
              ([, binding]) =>
                isRecord(binding) && ['text', 'json'].includes(String(binding['type'])),
            )
            .map(([key]) => key)
        : [];
      return [target, keys];
    }),
  );
}
