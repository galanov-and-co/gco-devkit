#!/usr/bin/env node
/**
 * Leaves the routes out of the config a deploy hands to its tool, when the route guard found the live routes equal to
 * the declared ones (`leave-routes-out`). `wrangler deploy` and `cf deploy` write the Worker's whole route list
 * whenever their config declares any, unchanged ones too, and a deploy token may only be allowed to read routes. With
 * no route in the config both write none and delete none, so the live routes stay bound.
 *
 * All or nothing: the write replaces the whole list, so a deploy that adds or removes one route gets every declared one.
 *
 * Runs in the service directory with ENVIRONMENT set, and changes no file of the checkout or the release:
 *
 *   wrangler  writes a copy of the wrangler config, `DEPLOY_CONFIG`, beside it, since wrangler resolves every path from
 *             the config's directory; the step output `config` names it for `wrangler deploy --config`. wrangler parses
 *             the config, with its version from READER_DIR, and reads both files again: a copy that differs in
 *             anything but its routes is refused and removed.
 *   cf        (DEPLOY_DIR set) rewrites the Worker config of the restored Build Output in DEPLOY_DIR, itself a copy.
 *
 * Both tools turn workers.dev on for a Worker with no route unless the config says otherwise, so the copy always says:
 * what the config declares, or off.
 */

import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeOutputs } from '../step-output.mjs';
import { BUILD_OUTPUT_DIR, WORKER_CONFIG } from './deploy-target.mjs';
import { ReaderError, findConfigFile, loadReader, routesOf } from './wrangler-reader.mjs';

/** The copy's file name: one wrangler finds only when `--config` names it. */
export const DEPLOY_CONFIG = 'wrangler.gco-deploy.json';

function omitRoutes({ route: _route, routes: _routes, ...rest }) {
  return rest;
}

/**
 * The raw wrangler config with no route for `environment`: none of its own and none to inherit from the top level.
 * `workersDev` is what the config declares for the environment, or undefined.
 */
export function wranglerWithoutRoutes(raw, environment, workersDev) {
  const config = omitRoutes(raw);
  const own = raw.env?.[environment];
  if (own === undefined) return { ...config, workers_dev: workersDev ?? false };
  return {
    ...config,
    env: { ...raw.env, [environment]: { ...omitRoutes(own), workers_dev: workersDev ?? false } },
  };
}

/** A Build Output's Worker config with no route: its `fetch` triggers are the routes. */
export function workerWithoutRoutes(worker) {
  return {
    ...worker,
    triggers: (worker.triggers ?? []).filter((trigger) => trigger?.type !== 'fetch'),
    workersDev: worker.workersDev ?? false,
  };
}

/** Everything of a config as wrangler reads it, apart from its routes, the workers.dev default and its own path. */
function rest({ route: _route, routes: _routes, workers_dev: _dev, configPath: _path, userConfigPath: _user, ...config }) {
  return JSON.stringify(config);
}

/**
 * Writes the copy of `configPath` beside it and returns its path. The deploy step removes it; one refused here is
 * removed at once, since no deploy follows. `reader` is `loadReader`'s answer.
 */
export function writeDeployConfig(configPath, environment, { version, read, readRaw }) {
  if (readRaw === undefined) {
    throw new ReaderError(
      `wrangler ${version} has no function export "experimental_readRawConfig", so the unchanged routes cannot be ` +
        'left out of its config.',
    );
  }
  const declared = read(configPath, environment);
  const copy = path.join(path.dirname(configPath), DEPLOY_CONFIG);
  writeFileSync(
    copy,
    `${JSON.stringify(wranglerWithoutRoutes(readRaw(configPath), environment, declared.workers_dev), null, 2)}\n`,
  );
  try {
    const handed = read(copy, environment);
    if (routesOf(handed).length > 0 || rest(handed) !== rest(declared)) {
      throw new ReaderError(
        `wrangler ${version} reads the copy of ${configPath} without its routes as another configuration ` +
          `(--env ${environment}). Nothing was deployed.`,
      );
    }
  } catch (error) {
    rmSync(copy, { force: true });
    throw error;
  }
  return copy;
}

async function main() {
  const environment = process.env.ENVIRONMENT ?? '';
  if (environment === '') throw new ReaderError('ENVIRONMENT is not set.');
  const deployDir = process.env.DEPLOY_DIR ?? '';
  if (deployDir !== '') {
    const file = path.join(deployDir, BUILD_OUTPUT_DIR, WORKER_CONFIG);
    writeFileSync(file, `${JSON.stringify(workerWithoutRoutes(JSON.parse(readFileSync(file, 'utf8'))), null, 2)}\n`);
    console.log(`The routes are unchanged and left out of ${file}, so cf writes none.`);
    return;
  }
  const configPath = findConfigFile(process.cwd());
  if (configPath === undefined) throw new ReaderError(`no wrangler config in ${process.cwd()}.`);
  const copy = writeDeployConfig(configPath, environment, await loadReader(process.env.READER_DIR ?? ''));
  console.log(`The routes are unchanged and left out of ${copy}, so wrangler writes none.`);
  writeOutputs({ config: copy });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    const text = error instanceof ReaderError ? error.message : String(error?.stack ?? error);
    for (const line of text.split('\n')) console.log(`::error::Leave routes out: ${line}`);
    process.exit(1);
  });
}
