#!/usr/bin/env node
/**
 * Which config a deploy reads, chosen by the layout of the built output in `dist/`. Callers pass
 * nothing new: the release archive's layout decides.
 *
 *   dist/<env>/[<base>/]config.json, beside workers/default/worker.config.json
 *       a Build Output release (a Vite-built website, `astro build --mode <env>`): deployed by `cf`.
 *       The root `config.json` records the mode the build ran in (`buildContext.mode`), which must
 *       be <env> exactly. The tree is restored into a deploy directory of its own
 *       (`restoreBuildOutput`) and every `cf` call runs there, never in the checkout.
 *   no Build Output under dist/
 *       the static path: `wrangler.toml` with `--env`.
 *   a `server/wrangler.json` anywhere under dist/
 *       refused: a Wrangler SSR build, which the Astro adapter wrote before version 15. CI deploys
 *       no such release; the first Build Output release is the oldest SSR release it can deploy.
 *
 * `node deploy-target.mjs` runs in the service directory with ENVIRONMENT set and writes the step
 * outputs `layout` (static | cf) and `config` (the Build Output root, relative to the service
 * directory; empty on the static path). On the cf path it also restores the tree into DEPLOY_DIR
 * and writes `deploy-dir` and `worker` (the Worker name). verify-deployment, a separate action,
 * calls `deployTarget` itself.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeOutputs } from '../step-output.mjs';

export class TargetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TargetError';
  }
}

/** Where a Wrangler SSR build (the Astro adapter before version 15) wrote its Worker's config. */
const WRANGLER_SSR_CONFIG = path.join('server', 'wrangler.json');

/** Every `server/wrangler.json` under `dist/`, at most two directories below it, relative to `serviceDir`, sorted. */
export function wranglerSsrBuilds(serviceDir, rel = 'dist', depth = 2) {
  const dir = path.join(serviceDir, rel);
  if (!existsSync(dir)) return [];
  const found = existsSync(path.join(dir, WRANGLER_SSR_CONFIG)) ? [path.join(rel, WRANGLER_SSR_CONFIG)] : [];
  if (depth > 0) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) found.push(...wranglerSsrBuilds(serviceDir, path.join(rel, entry.name), depth - 1));
    }
  }
  return found.sort();
}

/** Where a Build Output root keeps its entry Worker's config. */
export const WORKER_CONFIG = path.join('workers', 'default', 'worker.config.json');

/** Where `cf deploy --prebuilt` reads a Build Output, relative to its working directory. */
export const BUILD_OUTPUT_DIR = path.join('.cloudflare', 'output', 'v1');

/** Whether `<serviceDir>/<rel>` is a Build Output root: a `config.json` and the entry Worker's config. */
function isBuildOutput(serviceDir, rel) {
  return existsSync(path.join(serviceDir, rel, 'config.json')) && existsSync(path.join(serviceDir, rel, WORKER_CONFIG));
}

/** `<rel>` and every `<rel>/<x>` under `serviceDir` that is a Build Output root, sorted. */
function buildOutputsIn(serviceDir, rel) {
  const dir = path.join(serviceDir, rel);
  if (!existsSync(dir)) return [];
  const found = isBuildOutput(serviceDir, rel) ? [rel] : [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && isBuildOutput(serviceDir, path.join(rel, entry.name))) found.push(path.join(rel, entry.name));
  }
  return found.sort();
}

/** Every Build Output root under `dist/<x>/`, relative to `serviceDir`. */
export function buildOutputs(serviceDir) {
  const dist = path.join(serviceDir, 'dist');
  if (!existsSync(dist)) return [];
  const found = [];
  for (const entry of readdirSync(dist, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...buildOutputsIn(serviceDir, path.join('dist', entry.name)));
  }
  return found.sort();
}

/** The Build Output's recorded mode and its entry Worker's config. */
export function readBuildOutput(root) {
  const config = JSON.parse(readFileSync(path.join(root, 'config.json'), 'utf-8'));
  const worker = JSON.parse(readFileSync(path.join(root, WORKER_CONFIG), 'utf-8'));
  const mode = config?.buildContext?.mode;
  return { mode: typeof mode === 'string' ? mode : undefined, worker };
}

/** `{ layout, config }` for `environment`; throws TargetError on a layout that cannot be deployed. */
export function deployTarget(serviceDir, environment) {
  if (environment === '' || environment.includes('/') || environment.startsWith('.')) {
    throw new TargetError(`"${environment}" is not an environment name.`);
  }
  const retired = wranglerSsrBuilds(serviceDir);
  if (retired.length > 0) {
    throw new TargetError(
      `dist/ holds a Wrangler SSR build (${retired.join(', ')}), a layout CI no longer deploys. An SSR website ` +
        'deploys a Build Output per environment (cloudflare.config.ts and cf); a release made before its first ' +
        'such release cannot be redeployed by CI.',
    );
  }
  const outputs = buildOutputsIn(serviceDir, path.join('dist', environment));
  if (outputs.length > 0) {
    if (outputs.length > 1) {
      throw new TargetError(`dist/${environment}/ holds more than one Build Output: ${outputs.join(', ')}.`);
    }
    const config = outputs[0];
    const { mode, worker } = readBuildOutput(path.join(serviceDir, config));
    if (mode !== environment) {
      throw new TargetError(
        `${path.join(config, 'config.json')} was built in mode ${mode === undefined ? '(none recorded)' : JSON.stringify(mode)}, ` +
          `not ${environment}: build each environment with \`astro build --mode ${environment}\` into dist/${environment}/.`,
      );
    }
    if (typeof worker?.name !== 'string' || worker.name === '') {
      throw new TargetError(`${path.join(config, WORKER_CONFIG)} names no Worker.`);
    }
    return { layout: 'cf', config, worker: worker.name };
  }
  const elsewhere = buildOutputs(serviceDir);
  if (elsewhere.length > 0) {
    throw new TargetError(`the release holds no Build Output for ${environment} (dist/${environment}/ has none); it has ${elsewhere.join(', ')}.`);
  }
  return { layout: 'static', config: '' };
}

/** Files whose presence in the deploy directory or any directory above it would change what `cf` loads. */
const PROJECT_FILE = /^(cloudflare\.config\.[cm]?[jt]s|package\.json|wrangler\.(toml|jsonc?)|\.env(\..*)?|\.dev\.vars(\..*)?)$/;

/**
 * Throws unless `deployDir` sits outside `checkout` and neither it nor any directory above it holds a
 * project file `cf` would load (`cloudflare.config.*`, a `.env` file, `package.json`, a wrangler config).
 */
export function checkDeployDir(deployDir, checkout) {
  const dir = path.resolve(deployDir);
  if (checkout) {
    const relative = path.relative(path.resolve(checkout), dir);
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
      throw new TargetError(`the deploy directory ${dir} is inside the checkout ${checkout}.`);
    }
  }
  for (let current = dir; ; current = path.dirname(current)) {
    if (existsSync(current)) {
      const found = readdirSync(current).filter((name) => PROJECT_FILE.test(name));
      if (found.length > 0) {
        throw new TargetError(`${current} holds ${found.join(', ')}, which cf would load from the deploy directory ${dir}.`);
      }
    }
    if (path.dirname(current) === current) break;
  }
}

/** Copies the Build Output root into `<deployDir>/.cloudflare/output/v1/`, `deployDir` holding nothing else. */
export function restoreBuildOutput(serviceDir, target, deployDir, checkout) {
  checkDeployDir(deployDir, checkout);
  rmSync(deployDir, { recursive: true, force: true });
  const into = path.join(deployDir, BUILD_OUTPUT_DIR);
  mkdirSync(path.dirname(into), { recursive: true });
  cpSync(path.join(serviceDir, target.config), into, { recursive: true });
  return into;
}

function main() {
  const environment = process.env.ENVIRONMENT ?? '';
  const target = deployTarget(process.cwd(), environment);
  const outputs = { layout: target.layout, config: target.config };
  if (target.layout === 'cf') {
    const deployDir = process.env.DEPLOY_DIR ?? '';
    if (deployDir === '') throw new TargetError('DEPLOY_DIR is not set.');
    restoreBuildOutput(process.cwd(), target, deployDir, process.env.GITHUB_WORKSPACE);
    console.log(`Build Output release: ${target.config} (mode ${environment}), Worker ${target.worker}, restored into ${deployDir}`);
    Object.assign(outputs, { 'deploy-dir': path.resolve(deployDir), worker: target.worker });
  } else {
    console.log(`Static layout: deploying wrangler.toml --env ${environment}`);
  }
  writeOutputs(outputs);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    const text = error instanceof TargetError ? error.message : String(error?.stack ?? error);
    console.log(`::error::Deploy target: ${text}`);
    process.exit(1);
  }
}
