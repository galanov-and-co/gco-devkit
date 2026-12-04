#!/usr/bin/env node
/**
 * Which wrangler config a deploy reads, chosen by the layout of the built output in `dist/`
 * (gco-devkit#739). Callers pass nothing new: the release archive's layout decides.
 *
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
 * outputs `layout` (static | ssr) and `config` (the SSR config, relative to the service directory;
 * empty on the static path). The deploy step, the route guard and the read-back take that `config`
 * output as WRANGLER_CONFIG; verify-deployment, a separate action, calls `deployTarget` itself.
 */

import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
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

/** `{ layout, config }` for `environment`; throws TargetError on a layout that cannot be deployed. */
export function deployTarget(serviceDir, environment) {
  if (environment === '' || environment.includes('/') || environment.startsWith('.')) {
    throw new TargetError(`"${environment}" is not an environment name.`);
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
  console.log(
    target.layout === 'ssr'
      ? `SSR release: deploying ${target.config} (--config, no --env)`
      : `Static layout: deploying wrangler.toml --env ${environment}`,
  );
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `layout=${target.layout}\nconfig=${target.config}\n`);
  }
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
