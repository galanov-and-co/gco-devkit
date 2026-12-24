/**
 * Reads a Worker's effective configuration for one environment with wrangler's own
 * reader (`unstable_readConfig`), at the wrangler version the repository's lockfile pins.
 *
 * Why wrangler and not a TOML parser: `routes`
 * inherit from the top level into a named environment, and an `[env.X]` value replaces
 * rather than merges. A second implementation of those rules would drift from the one
 * that deploys.
 *
 * `unstable_readConfig` is not a stable API, so the reader proves itself on a canary
 * file with a known answer before any real file is trusted. A wrangler that keeps the
 * export but changes what it returns fails here instead of reading every route as absent.
 *
 * wrangler is installed by `install-wrangler-reader.sh` into `$RUNNER_TEMP`, never into
 * the checkout (see `resolve-locked-tool` for why an install in a `catalog:` workspace is
 * out of the question).
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export class ReaderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReaderError';
  }
}

/** The file names wrangler looks for, in wrangler's own order. */
export const CONFIG_FILE_NAMES = ['wrangler.json', 'wrangler.jsonc', 'wrangler.toml'];

export const CANARY_TOML = [
  'name = "gco-canary"',
  'main = "x.ts"',
  'compatibility_date = "2026-01-01"',
  'routes = [ { pattern = "canary.example.com/*", zone_name = "example.com" } ]',
  '[env.staging]',
  '[env.production]',
  'name = "gco-canary-production"',
  'routes = [ { pattern = "example.com/*", zone_name = "example.com" } ]',
  '',
].join('\n');

/** What a working reader returns for the canary: inheritance in staging, replacement in production. */
export const CANARY_EXPECTED = {
  staging: {
    name: 'gco-canary-staging',
    routes: [{ pattern: 'canary.example.com/*', zone_name: 'example.com' }],
  },
  production: {
    name: 'gco-canary-production',
    routes: [{ pattern: 'example.com/*', zone_name: 'example.com' }],
  },
};

/** The config file in `dir`, as wrangler would find it, or undefined. */
export function findConfigFile(dir) {
  for (const name of CONFIG_FILE_NAMES) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** `routes`, or the single `route`, as one list. Entries keep the shape the config gave them. */
export function routesOf(config) {
  if (Array.isArray(config.routes)) return config.routes;
  if (config.route !== undefined && config.route !== null) return [config.route];
  return [];
}

/**
 * What the config declares that only `wrangler deploy` applies, apart from routes, cron
 * schedules and the workers.dev state (the route guard reads those live): one entry per kind,
 * as `<count> <kind>`. Empty when there is none.
 */
export function deployOnlyFeatures(config) {
  const found = [];
  const add = (count, kind) => {
    if (count > 0) found.push(`${count} ${kind}`);
  };
  const list = (value) => (Array.isArray(value) ? value : []);
  add(list(config.migrations).length, 'Durable Object migration(s)');
  const exported = config.exports !== null && typeof config.exports === 'object' ? Object.values(config.exports) : [];
  add(exported.filter((entry) => entry?.type === 'durable-object').length, 'Durable Object export(s)');
  add(list(config.queues?.consumers).length, 'queue consumer(s)');
  add(list(config.workflows).length, 'workflow(s)');
  add(list(config.containers).length, 'container(s)');
  return found;
}

/**
 * The effective name, routes and whether a Worker script exists, for one environment, with
 * what the deploy command depends on: the cron schedules (undefined when undeclared), `workers_dev` and `preview_urls` as
 * written (undefined when absent), and `deployOnlyFeatures`. `read` is `(configPath, env) => config`.
 */
export function effectiveConfig(read, configPath, env) {
  const config = read(configPath, env);
  if (config === null || typeof config !== 'object') {
    throw new ReaderError(`wrangler returned no configuration for ${configPath} --env ${env}`);
  }
  return {
    name: typeof config.name === 'string' ? config.name : undefined,
    routes: routesOf(config),
    hasMain: typeof config.main === 'string' && config.main !== '',
    // undefined when the config has no `crons` key: `wrangler deploy` then leaves the live
    // schedules alone, and only an explicit `crons = []` clears them.
    crons: Array.isArray(config.triggers?.crons) ? config.triggers.crons.filter((c) => typeof c === 'string') : undefined,
    workersDev: config.workers_dev,
    previewUrls: config.preview_urls,
    deployOnly: deployOnlyFeatures(config),
  };
}

/** Throws unless `read` gives the canary's known answer. */
export function checkCanary(read) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gco-wrangler-canary-'));
  try {
    const file = path.join(dir, 'wrangler.toml');
    writeFileSync(file, CANARY_TOML);
    for (const [env, expected] of Object.entries(CANARY_EXPECTED)) {
      const actual = effectiveConfig(read, file, env);
      const same =
        actual.name === expected.name &&
        actual.hasMain &&
        JSON.stringify(actual.routes) === JSON.stringify(expected.routes);
      if (!same) {
        throw new ReaderError(
          `wrangler's config reader gave a wrong answer for the canary (--env ${env}): ` +
            `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}. ` +
            'Its unstable API has changed; update wrangler-reader.mjs before trusting it.',
        );
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Loads wrangler from `<installDir>/node_modules/wrangler`, proves it on the canary, and
 * returns `{ version, read, readRaw }`. `readRaw` parses a config file and resolves nothing; it is
 * undefined in a wrangler without that export, which only leave-routes-out.mjs needs.
 */
export async function loadReader(installDir) {
  const manifest = path.join(installDir, 'node_modules', 'wrangler', 'package.json');
  if (!existsSync(manifest)) {
    throw new ReaderError(`no wrangler is installed under ${installDir}/node_modules`);
  }
  const version = JSON.parse(readFileSync(manifest, 'utf8')).version;
  let wrangler;
  try {
    wrangler = await import(pathToFileURL(createRequire(manifest).resolve('wrangler')).href);
  } catch (error) {
    throw new ReaderError(`importing wrangler ${version} failed: ${String(error).split('\n')[0]}`);
  }
  const readConfig = wrangler.unstable_readConfig;
  if (typeof readConfig !== 'function') {
    throw new ReaderError(`wrangler ${version} has no function export "unstable_readConfig"`);
  }
  const read = (configPath, env) => readConfig({ config: configPath, env }, { hideWarnings: true });
  checkCanary(read);
  const rawConfig = wrangler.experimental_readRawConfig;
  const readRaw =
    typeof rawConfig === 'function'
      ? (configPath) => rawConfig({ config: configPath }, { useRedirectIfAvailable: false }).rawConfig
      : undefined;
  return { version, read, readRaw };
}
