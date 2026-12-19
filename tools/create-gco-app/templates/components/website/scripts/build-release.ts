/**
 * `pnpm build:release`: the release build of an SSR website, one build per environment (gco-devkit#739).
 *
 * In SSR mode `astro build --mode <env>` resolves `cloudflare.config.ts`'s case for that mode and writes its Build
 * Output to `.cloudflare/output/v1/`: the Worker's name, routes and bindings, and the mode it was built in
 * (`config.json`'s `buildContext.mode`). One build cannot serve both environments, so the release holds both, each
 * Build Output copied whole:
 *
 *   dist/staging/      pnpm build:staging      (astro build --mode staging)
 *   dist/production/   pnpm build:production   (astro build --mode production)
 *
 * The Build Output's root is the same for a website built under a base, one of several in a repository: its assets
 * carry the base as a directory (`workers/default/assets/<name>/`), so no base directory is kept.
 *
 * The shared release reusables archive that `dist/` (`gco-release-upload-artifacts.yml` runs this script when
 * package.json declares it), and `deploy-workers` deploys the environment's Build Output with
 * `cf deploy --prebuilt` and no install. The build that was tested is the one deployed.
 *
 * `pnpm mode:ssr` adds the script and `pnpm mode:static` takes it out ({@link withReleaseBuild}): a
 * static build is environment-independent and is released by `pnpm build`.
 *
 * Node built-ins only, so the template's unit tests can import it.
 */

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The script name the release reusable looks for. */
export const BUILD_RELEASE_SCRIPT = 'build:release';

/** Its body, as `pnpm mode:ssr` writes it. */
export const BUILD_RELEASE_COMMAND = 'tsx scripts/build-release.ts';

/** The environments a release carries, each built by its own `build:<env>` script. */
export const RELEASE_ENVIRONMENTS = ['staging', 'production'] as const;

/** Where the builds wait while the next one runs; component-relative, removed when the release is assembled. */
export const RELEASE_WORK_DIR = '.release-build';

/** Where an SSR build writes its Build Output; component-relative. */
export const BUILD_OUTPUT = path.join('.cloudflare', 'output', 'v1');

/** The entry Worker's config inside a Build Output. */
const WORKER_CONFIG = path.join('workers', 'default', 'worker.config.json');

type Scripts = Record<string, string | undefined>;

/** `scripts` with `build:release` in SSR mode and without it in static mode. */
export function withReleaseBuild(mode: 'static' | 'ssr', scripts: Readonly<Scripts>): Scripts {
  const next: Scripts = { ...scripts };
  delete next[BUILD_RELEASE_SCRIPT];
  if (mode === 'ssr') next[BUILD_RELEASE_SCRIPT] = BUILD_RELEASE_COMMAND;
  return next;
}

/** Runs `pnpm run <script>`; returns the exit status. */
export type RunBuild = (script: string, cwd: string) => number;

const runPnpmBuild: RunBuild = (script, cwd) =>
  spawnSync('pnpm', ['run', script], { cwd, stdio: 'inherit' }).status ?? 1;

/**
 * Why the Build Output under `root` is not `environment`'s, or undefined when it is: it was built in that mode and
 * names its Worker.
 */
export function wrongBuild(root: string, environment: string): string | undefined {
  const output = path.join(root, BUILD_OUTPUT);
  if (
    !existsSync(path.join(output, 'config.json')) ||
    !existsSync(path.join(output, WORKER_CONFIG))
  ) {
    return `the ${environment} build wrote no ${BUILD_OUTPUT}/, so it is not an SSR build: is the website in SSR mode (pnpm mode:ssr)?`;
  }
  const config = JSON.parse(readFileSync(path.join(output, 'config.json'), 'utf-8')) as {
    buildContext?: { mode?: unknown };
  };
  const mode = config.buildContext?.mode;
  if (mode !== environment) {
    return `the ${environment} build's ${path.join(BUILD_OUTPUT, 'config.json')} records mode ${JSON.stringify(mode)}: build:${environment} must run astro build --mode ${environment}.`;
  }
  const worker = JSON.parse(readFileSync(path.join(output, WORKER_CONFIG), 'utf-8')) as {
    name?: unknown;
  };
  if (typeof worker.name !== 'string' || worker.name === '') {
    return `the ${environment} build's ${path.join(BUILD_OUTPUT, WORKER_CONFIG)} names no Worker.`;
  }
  return undefined;
}

/** Builds every environment and copies its Build Output into `<root>/dist/<env>/`. Throws on the first failure. */
export function buildRelease(root: string, runBuild: RunBuild = runPnpmBuild): void {
  const dist = path.join(root, 'dist');
  const work = path.join(root, RELEASE_WORK_DIR);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work);
  for (const environment of RELEASE_ENVIRONMENTS) {
    rmSync(path.join(root, BUILD_OUTPUT), { recursive: true, force: true });
    const script = `build:${environment}`;
    const status = runBuild(script, root);
    if (status !== 0) throw new Error(`pnpm run ${script} exited ${status}.`);
    const wrong = wrongBuild(root, environment);
    if (wrong !== undefined) throw new Error(wrong);
    cpSync(path.join(root, BUILD_OUTPUT), path.join(work, environment), { recursive: true });
  }
  rmSync(dist, { recursive: true, force: true });
  renameSync(work, dist);
  console.log(`build:release: ${RELEASE_ENVIRONMENTS.map((env) => `dist/${env}/`).join(', ')}`);
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === thisFile) {
  try {
    buildRelease(process.cwd());
  } catch (error) {
    console.error(
      `build:release failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
