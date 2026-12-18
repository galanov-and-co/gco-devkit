#!/usr/bin/env node
/**
 * Which wrangler config a deploy reads, chosen by the layout of the built output in `dist/`
 * (gco-devkit#739). Callers pass nothing new: the release archive's layout decides.
 *
 *   dist/<env>/[<base>/]config.json, beside workers/default/worker.config.json
 *       a Build Output release (a Vite-built website, `astro build --mode <env>`): deployed by `cf`.
 *       The root `config.json` records the mode the build ran in (`buildContext.mode`), which must
 *       be <env> exactly. The tree is restored into a deploy directory of its own
 *       (`restoreBuildOutput`) and every `cf` call runs there, never in the checkout.
 *   dist/<env>/[<base>/]server/wrangler.json
 *       an SSR release: one build per environment, each built by `build:release` with
 *       CLOUDFLARE_ENV=<env> and moved whole into dist/<env>/ (a website built under a base, one of
 *       several in a repository, writes its build under dist/<base>/). The adapter flattened that
 *       environment's name, routes and bindings into the file and recorded it as
 *       `targetEnvironment`, which must be <env>. The deploy reads the file with `--config` and NO
 *       `--env`: wrangler applies `--env` to it again and names the Worker `<name>-<env>-<env>`
 *       (wrangler 4.164.0).
 *   no wrangler.json under dist/
 *       the static path, unchanged: `wrangler.toml` with `--env`.
 *   any other wrangler.json
 *       refused. One without `targetEnvironment` is an SSR build made without CLOUDFLARE_ENV (the
 *       top-level Worker, no routes); otherwise the release holds no build for this environment.
 *
 * `node deploy-target.mjs` runs in the service directory with ENVIRONMENT set and writes the step
 * outputs `layout` (static | ssr | cf) and `config` (the SSR config or the Build Output root,
 * relative to the service directory; empty on the static path). On the cf path it also restores
 * the tree into DEPLOY_DIR and writes `deploy-dir` and `worker` (the Worker name). On the SSR path
 * the deploy step, the route guard and the read-back take that `config` output as
 * WRANGLER_CONFIG; verify-deployment, a separate action, calls `deployTarget` itself.
 */

import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export class TargetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TargetError';
  }
}

const WRITTEN = path.join('server', 'wrangler.json');

/** `<rel>/server/wrangler.json` and every `<rel>/<x>/server/wrangler.json` under `serviceDir`, sorted. */
function configsIn(serviceDir, rel) {
  const dir = path.join(serviceDir, rel);
  if (!existsSync(dir)) return [];
  const found = existsSync(path.join(dir, WRITTEN)) ? [path.join(rel, WRITTEN)] : [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(path.join(dir, entry.name, WRITTEN))) {
      found.push(path.join(rel, entry.name, WRITTEN));
    }
  }
  return found.sort();
}

/** Every `wrangler.json` an SSR build wrote under `dist/`, two directories deep at most, relative to `serviceDir`. */
export function writtenConfigs(serviceDir) {
  const found = configsIn(serviceDir, 'dist');
  const dist = path.join(serviceDir, 'dist');
  if (existsSync(dist)) {
    for (const entry of readdirSync(dist, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        for (const file of configsIn(serviceDir, path.join('dist', entry.name))) {
          if (!found.includes(file)) found.push(file);
        }
      }
    }
  }
  return found.sort();
}

/** The environment the adapter flattened into `file` (its `targetEnvironment`), or undefined. */
export function builtFor(serviceDir, file) {
  const written = JSON.parse(readFileSync(path.join(serviceDir, file), 'utf-8'));
  return typeof written.targetEnvironment === 'string' ? written.targetEnvironment : undefined;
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
  const outputs = buildOutputsIn(serviceDir, path.join('dist', environment));
  if (outputs.length > 0) {
    if (outputs.length > 1) {
      throw new TargetError(`dist/${environment}/ holds more than one Build Output: ${outputs.join(', ')}.`);
    }
    if (configsIn(serviceDir, path.join('dist', environment)).length > 0) {
      throw new TargetError(`dist/${environment}/ holds both a Build Output and a Wrangler SSR config; a release holds one.`);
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
  const own = configsIn(serviceDir, path.join('dist', environment));
  if (own.length > 1) {
    throw new TargetError(`dist/${environment}/ holds more than one Worker config: ${own.join(', ')}.`);
  }
  if (own.length === 1) {
    const config = own[0];
    const built = builtFor(serviceDir, config);
    if (built !== environment) {
      throw new TargetError(
        `${config} was built for ${built === undefined ? 'no environment (no CLOUDFLARE_ENV)' : JSON.stringify(built)}, ` +
          `not ${environment}: release an SSR website through its \`build:release\` script.`,
      );
    }
    return { layout: 'ssr', config };
  }
  const found = writtenConfigs(serviceDir);
  if (found.length === 0) return { layout: 'static', config: '' };
  const unflattened = found.filter((file) => builtFor(serviceDir, file) === undefined);
  if (unflattened.length > 0) {
    throw new TargetError(
      `dist/ holds an SSR build made without CLOUDFLARE_ENV (${unflattened.join(', ')}): it deploys the ` +
        'top-level Worker with no routes. Release an SSR website through its `build:release` script ' +
        '(`pnpm mode:ssr` writes it), which builds each environment into dist/<env>/.',
    );
  }
  throw new TargetError(`the release holds no SSR build for ${environment} (dist/${environment}/ has none); it has ${found.join(', ')}.`);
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

/** The wrangler arguments that select the config: `--config <file>` for SSR, `--env <env>` otherwise. */
export function wranglerTarget(target, environment) {
  return target.layout === 'ssr' ? ['--config', target.config] : ['--env', environment];
}

/** The environment wrangler's config reader takes: none for the flattened SSR config. */
export function readerEnvironment(target, environment) {
  return target.layout === 'ssr' ? undefined : environment;
}

function main() {
  const environment = process.env.ENVIRONMENT ?? '';
  const target = deployTarget(process.cwd(), environment);
  let outputs = `layout=${target.layout}\nconfig=${target.config}\n`;
  if (target.layout === 'cf') {
    const deployDir = process.env.DEPLOY_DIR ?? '';
    if (deployDir === '') throw new TargetError('DEPLOY_DIR is not set.');
    restoreBuildOutput(process.cwd(), target, deployDir, process.env.GITHUB_WORKSPACE);
    console.log(`Build Output release: ${target.config} (mode ${environment}), Worker ${target.worker}, restored into ${deployDir}`);
    outputs += `deploy-dir=${path.resolve(deployDir)}\nworker=${target.worker}\n`;
  } else {
    console.log(
      target.layout === 'ssr'
        ? `SSR release: deploying ${target.config} (--config, no --env)`
        : `Static layout: deploying wrangler.toml --env ${environment}`,
    );
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (error) {
    const text = error instanceof TargetError ? error.message : String(error?.stack ?? error);
    console.log(`::error::Deploy target: ${text}`);
    process.exit(1);
  }
}
