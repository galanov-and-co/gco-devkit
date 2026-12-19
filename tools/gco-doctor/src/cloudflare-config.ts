import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Resolves an SSR website's `cloudflare.config.ts` for one mode, as `astro build --mode <mode>` and `cf deploy`
 * resolve it: its default export, called with `{ mode, isPreview: false }`, gives the `worker` that mode deploys.
 *
 * With the `cf` the website installs, `@cloudflare/config`'s own `loadAndParseConfig` reads it and validates it. A
 * website that installs no `cf` yet is read by a stand-in: the file is evaluated with `cf/config` replaced by plain
 * functions (`defineConfig` returns its argument, each `triggers.*` and `bindings.*` call its options and its kind),
 * which validates nothing. The template's mode switch reads it the same two ways
 * (`templates/components/website/scripts/cloudflare-config-names.ts` in create-gco-app).
 */

export const CLOUDFLARE_CONFIG = 'cloudflare.config.ts';

export type Worker = Record<string, unknown>;

/** Resolves the `worker` of the file's case for `mode`. Throws when the file is rejected or names no `worker`. */
export type ResolveWorker = (configPath: string, mode: string) => Promise<Worker>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function workerOf(config: unknown, configPath: string, mode: string): Worker {
  if (!isRecord(config) || !isRecord(config['worker'])) {
    throw new Error(`${path.basename(configPath)} resolves no \`worker\` for mode "${mode}"`);
  }
  return config['worker'];
}

/** The first `node_modules/<name>/package.json` walking up from `from`. */
function installedManifest(from: string, name: string): string | undefined {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'node_modules', name, 'package.json');
    if (existsSync(manifest)) return manifest;
    if (dir === path.dirname(dir)) return undefined;
  }
}

const STAND_IN_MODULE = `
const kind = (type) => (options = {}) => ({ ...options, type });
const byKind = () => new Proxy({}, { get: (_, type) => kind(String(type)) });
export const defineConfig = (config) => config;
export const defineWorker = (worker) => worker;
export const triggers = byKind();
export const bindings = byKind();
export const exports = byKind();
`;

const CF_CONFIG_IMPORT = /from\s+(['"])cf\/config\1/;

/** The stand-in: the file evaluated against plain `cf/config` functions. */
export const standInResolver: ResolveWorker = async (configPath, mode) => {
  const text = await readFile(configPath, 'utf-8');
  if (!CF_CONFIG_IMPORT.test(text)) throw new Error(`${path.basename(configPath)} does not import 'cf/config'`);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gco-doctor-cf-config-'));
  try {
    const standIn = path.join(dir, 'cf-config.mjs');
    await writeFile(standIn, STAND_IN_MODULE, 'utf-8');
    const copy = path.join(dir, CLOUDFLARE_CONFIG);
    await writeFile(copy, text.replace(CF_CONFIG_IMPORT, `from '${pathToFileURL(standIn).href}'`), 'utf-8');
    const exported = ((await import(pathToFileURL(copy).href)) as { default?: unknown }).default;
    const config: unknown =
      typeof exported === 'function'
        ? await (exported as (context: unknown) => unknown)({ mode, isPreview: false })
        : exported;
    return workerOf(config, configPath, mode);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** `@cloudflare/config`'s loader from the `cf` installed for `componentDir`, else the stand-in. */
export async function resolverFor(componentDir: string): Promise<ResolveWorker> {
  const cf = installedManifest(componentDir, 'cf');
  if (cf === undefined) return standInResolver;
  // Under pnpm `@cloudflare/config` is cf's dependency, found from cf's real directory.
  const manifest = installedManifest(path.dirname(realpathSync(cf)), '@cloudflare/config');
  if (manifest === undefined) throw new Error('"@cloudflare/config" does not resolve from the installed cf');
  const root = (JSON.parse(readFileSync(manifest, 'utf-8')) as { exports?: Record<string, unknown> }).exports?.['.'];
  const entry = isRecord(root) ? (root['import'] ?? root['default']) : root;
  if (typeof entry !== 'string') throw new Error('@cloudflare/config names no import entry');
  const loaded = (await import(pathToFileURL(path.join(path.dirname(manifest), entry)).href)) as Record<string, unknown>;
  const load = loaded['loadAndParseConfig'];
  if (typeof load !== 'function') throw new Error('@cloudflare/config has no function export "loadAndParseConfig"');
  return async (configPath, mode) => {
    const { config } = (await (load as (p: string, c: unknown) => Promise<{ config: unknown }>)(configPath, {
      mode,
      isPreview: false,
    })) as { config: unknown };
    return workerOf(config, configPath, mode);
  };
}
