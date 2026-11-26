/**
 * `pnpm build:release`: the release build of an SSR website, one build per environment (gco-devkit#739).
 *
 * In SSR mode the Cloudflare adapter fixes the Worker's environment at build time: built with
 * `CLOUDFLARE_ENV=<env>`, `dist/server/wrangler.json` carries that environment's name, routes and
 * bindings, flattened, and records it as `targetEnvironment`. One build cannot serve both
 * environments, so the release holds both, each build moved whole:
 *
 *   dist/staging/      CLOUDFLARE_ENV=staging pnpm build:staging
 *   dist/production/   CLOUDFLARE_ENV=production pnpm build:production
 *
 * A website built under a base (one of several in a repository) writes its build under
 * `dist/<base>/`, which the move keeps: `dist/<env>/<base>/server/wrangler.json`.
 *
 * The shared release reusables archive that `dist/` (`gco-release-upload-artifacts.yml` runs this
 * script when package.json declares it), and `deploy-workers` deploys the environment's
 * `server/wrangler.json` with `--config` and no install. The build that was tested is the one
 * deployed.
 *
 * `pnpm mode:ssr` adds the script and `pnpm mode:static` takes it out ({@link withReleaseBuild}): a
 * static build is environment-independent and is released by `pnpm build`.
 *
 * Node built-ins only, so the template's unit tests can import it.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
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

/** The config each environment's build writes. */
export const WRITTEN_CONFIG = path.join('server', 'wrangler.json');

type Scripts = Record<string, string | undefined>;

/** `scripts` with `build:release` in SSR mode and without it in static mode. */
export function withReleaseBuild(mode: 'static' | 'ssr', scripts: Readonly<Scripts>): Scripts {
  const next: Scripts = { ...scripts };
  delete next[BUILD_RELEASE_SCRIPT];
  if (mode === 'ssr') next[BUILD_RELEASE_SCRIPT] = BUILD_RELEASE_COMMAND;
  return next;
}

/** Runs `pnpm run <script>` with `CLOUDFLARE_ENV` set; returns the exit status. */
export type RunBuild = (script: string, environment: string, cwd: string) => number;

const runPnpmBuild: RunBuild = (script, environment, cwd) =>
  spawnSync('pnpm', ['run', script], {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, CLOUDFLARE_ENV: environment },
  }).status ?? 1;

/** The config a build in `dir` wrote: `server/wrangler.json`, and one under each base, relative to `dir`. */
export function writtenConfigs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const found = existsSync(path.join(dir, WRITTEN_CONFIG)) ? [WRITTEN_CONFIG] : [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(path.join(dir, entry.name, WRITTEN_CONFIG))) {
      found.push(path.join(entry.name, WRITTEN_CONFIG));
    }
  }
  return found.sort();
}

/**
 * Why the build in `dir` is not `environment`'s SSR build, or undefined when it is: it wrote one
 * Worker config, and the adapter recorded the environment it flattened as `targetEnvironment`.
 */
export function wrongBuild(dir: string, environment: string): string | undefined {
  const written = writtenConfigs(dir);
  if (written.length === 0) {
    return `the ${environment} build wrote no dist/[<base>/]${WRITTEN_CONFIG}, so it is not an SSR build: is the website in SSR mode (pnpm mode:ssr)?`;
  }
  if (written.length > 1) {
    return `the ${environment} build wrote more than one Worker config: ${written.map((file) => `dist/${file}`).join(', ')}.`;
  }
  const file = written[0] ?? '';
  const config = JSON.parse(readFileSync(path.join(dir, file), 'utf-8')) as {
    targetEnvironment?: unknown;
  };
  if (config.targetEnvironment !== environment) {
    return `the ${environment} build's dist/${file} is for ${JSON.stringify(config.targetEnvironment)}: CLOUDFLARE_ENV did not reach the build.`;
  }
  return undefined;
}

/** Builds every environment into `<root>/dist/<env>/`. Throws on the first failed or wrong build. */
export function buildRelease(root: string, runBuild: RunBuild = runPnpmBuild): void {
  const dist = path.join(root, 'dist');
  const work = path.join(root, RELEASE_WORK_DIR);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work);
  for (const environment of RELEASE_ENVIRONMENTS) {
    rmSync(dist, { recursive: true, force: true });
    const script = `build:${environment}`;
    const status = runBuild(script, environment, root);
    if (status !== 0)
      throw new Error(`pnpm run ${script} (CLOUDFLARE_ENV=${environment}) exited ${status}.`);
    const wrong = wrongBuild(dist, environment);
    if (wrong !== undefined) throw new Error(wrong);
    renameSync(dist, path.join(work, environment));
  }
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
