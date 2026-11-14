/**
 * build — a static frontend deploys from a checkout with nothing installed.
 *
 * `deploy-workers` runs `wrangler deploy --env <env>` in the release tag's
 * checkout with the release archive extracted into `dist/` and no install
 * (`.github/actions/deploy-workers/action.yml`). The locale router imports
 * `@galanov-and-co/i18n/routing`, so a deploy that bundled it from source there
 * failed with `Could not resolve` (gco-iam frontend 2.1.0, run 38146201795),
 * while every row that ran `wrangler deploy --dry-run` inside an installed
 * scaffold stayed green. The build now bundles the Worker into
 * `dist/_worker/index.js`, and staging and production deploy it with
 * `no_bundle` (`scripts/worker-bundle.ts`).
 *
 * This row runs the deploy's conditions: the shared `fullMultiStack`
 * scaffold's `frontend/main` is switched to static mode and built on one copy,
 * then copied again WITHOUT any `node_modules` and with nothing but the tracked
 * tree and `dist/`, where each environment is dry-run with the locked wrangler.
 * Per environment it holds:
 *  - exit 0;
 *  - the script wrangler would upload is byte-identical to `dist/_worker/index.js`;
 *  - it uploads no other module (`no_bundle` uploads every module beside `main`);
 *  - the asset upload holds nothing under `_worker/` (`dist/.assetsignore`),
 *    and the listing did read the bundle, so the absence is not vacuous.
 *
 * Two controls on further copies, each red: `no_bundle` taken out (wrangler
 * re-bundles, and the upload is not the built bytes), and the environments'
 * `main` and `no_bundle` both taken out, the config before the fix, which fails
 * the way CI did.
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { uploadListFromWranglerLog } from '@galanov-and-co/i18n/build';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  commandFailureMessage,
  frontendDir,
  isTestRunnerEnv,
  loadSharedScaffolds,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.Build);

const FRONTEND = 'main';
const ENVIRONMENTS = ['staging', 'production'] as const;
const BUNDLE = 'dist/_worker/index.js';
const ROW_TIMEOUT = 40 * 60_000;
/** What the deploy failed with before the fix (gco-iam run 38146201795). */
const UNRESOLVED_ROUTER = 'Could not resolve "@galanov-and-co/i18n/routing"';

async function runOrThrow(cwd: string, args: string[], label: string): Promise<void> {
  const timeout = 12 * 60_000;
  const result = await runCommand('pnpm', args, { cwd, timeout, unsetEnv: isTestRunnerEnv });
  if (result.exitCode !== 0) throw new Error(commandFailureMessage(label, result, timeout));
}

/** The installed wrangler's CLI, run by path: the deploy checkout has no `node_modules` to find it in. */
function wranglerCli(installedFrontend: string): string {
  const require = createRequire(path.join(installedFrontend, 'package.json'));
  const manifest = require.resolve('wrangler/package.json');
  const { bin } = require(manifest) as { bin: Record<string, string> };
  return path.join(path.dirname(manifest), bin['wrangler'] ?? 'bin/wrangler.js');
}

interface DryRun {
  exitCode: number;
  output: string;
  outdir: string;
}

/** `deploy-workers`' command for one environment, as a dry run into a fresh `--outdir`, at debug level. */
async function dryRun(cli: string, cwd: string, environment: string, scratch: string): Promise<DryRun> {
  const outdir = path.join(await mkdtemp(path.join(scratch, `dry-run-${environment}-`)), 'out');
  const result = await runCommand(
    process.execPath,
    [cli, 'deploy', '--dry-run', '--env', environment, '--outdir', outdir],
    {
      cwd,
      timeout: 5 * 60_000,
      env: { WRANGLER_LOG: 'debug', WRANGLER_SEND_METRICS: 'false' },
      unsetEnv: (name) => name === 'CLOUDFLARE_ENV' || isTestRunnerEnv(name),
    },
  );
  return { exitCode: result.exitCode, output: result.output, outdir };
}

/** Every way the dry run differs from a deploy of the built bundle; empty when it is one. */
async function problems(cwd: string, run: DryRun): Promise<string[]> {
  if (run.exitCode !== 0) return [`exit ${run.exitCode}:\n${run.output.slice(-3000)}`];
  const found: string[] = [];
  const modules = (await readdir(run.outdir)).filter((file) => file !== 'README.md').sort();
  if (JSON.stringify(modules) !== JSON.stringify(['index.js'])) {
    found.push(`the upload's modules are ${JSON.stringify(modules)}, not the bundle alone`);
  }
  if (modules.includes('index.js')) {
    const uploaded = await readFile(path.join(run.outdir, 'index.js'));
    if (!uploaded.equals(await readFile(path.join(cwd, BUNDLE)))) {
      found.push(`the uploaded script is not ${BUNDLE}`);
    }
  }
  const assets = uploadListFromWranglerLog(run.output);
  const leaked = assets.files.filter((file) => file.startsWith('_worker/'));
  if (leaked.length > 0) found.push(`the bundle uploads as a public asset: ${leaked.join(', ')}`);
  if (!assets.ignored.includes('_worker/index.js')) {
    found.push(`the asset listing never read the bundle; ignored: ${JSON.stringify(assets.ignored)}`);
  }
  return found;
}

/** The deploy's tree: the built copy without any `node_modules`, and without what only a build or install leaves. */
async function deployCheckout(projectDir: string, body: (frontend: string) => Promise<void>): Promise<void> {
  await withMutatedCopy(
    projectDir,
    async (copy) => {
      const frontend = path.join(copy, frontendDir(FRONTEND));
      for (const leftover of ['.wrangler', '.astro']) {
        await rm(path.join(frontend, leftover), { recursive: true, force: true });
      }
      expect(existsSync(path.join(frontend, 'node_modules')), 'the deploy copy has node_modules').toBe(false);
      expect(existsSync(path.join(copy, 'node_modules')), 'the deploy copy has a root node_modules').toBe(false);
      await body(frontend);
    },
    { label: 'no-install-deploy', excludeNodeModules: true },
  );
}

/** Each environment's block of `wrangler.toml` with `pattern` lines dropped. */
async function dropFromEnvironments(frontend: string, pattern: RegExp): Promise<void> {
  const file = path.join(frontend, 'wrangler.toml');
  const lines = (await readFile(file, 'utf-8')).split('\n');
  let inEnvironment = false;
  const kept = lines.filter((line) => {
    if (line.startsWith('[')) inEnvironment = /^\[env\.(staging|production)\]$/.test(line);
    return !(inEnvironment && pattern.test(line));
  });
  expect(kept.length, `nothing matched ${pattern} in the environments`).toBeLessThan(lines.length);
  await writeFile(file, kept.join('\n'), 'utf-8');
}

describe('build — a static frontend deploys from a checkout with nothing installed', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
  });

  it.skipIf(gate.skip)(
    `staging and production dry runs upload the built Worker as it is, and controls without no_bundle go red (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (installed) => {
          const built = path.join(installed, frontendDir(FRONTEND));
          await runOrThrow(built, ['run', 'mode:static'], 'mode:static');
          await rm(path.join(built, 'dist'), { recursive: true, force: true });
          await runOrThrow(built, ['run', 'build'], 'build');
          expect(existsSync(path.join(built, BUNDLE)), `the build wrote no ${BUNDLE}`).toBe(true);
          expect(
            (await readFile(path.join(built, 'dist/.assetsignore'), 'utf-8')).split('\n'),
            'dist/.assetsignore',
          ).toContain('_worker/');
          const cli = wranglerCli(built);
          const scratch = await mkdtemp(path.join(path.dirname(installed), 'scratch-'));

          await deployCheckout(installed, async (frontend) => {
            // The router's bare import is what the deploy checkout cannot resolve: the row tests that case.
            expect(await readFile(path.join(frontend, 'src/locale-router.ts'), 'utf-8')).toContain(
              "from '@galanov-and-co/i18n/routing'",
            );
            for (const environment of ENVIRONMENTS) {
              const run = await dryRun(cli, frontend, environment, scratch);
              expect(await problems(frontend, run), `${environment}: the no-install dry run`).toEqual([]);
              console.log(`[no-install-deploy] ${environment}: exit 0, uploads ${BUNDLE} as built, no _worker asset`);
            }
          });

          await deployCheckout(installed, async (frontend) => {
            await dropFromEnvironments(frontend, /^no_bundle = true$/);
            const found = await problems(frontend, await dryRun(cli, frontend, 'staging', scratch));
            expect(found, 'control: no no_bundle').toContain(`the uploaded script is not ${BUNDLE}`);
            console.log(`[no-install-deploy] control, no_bundle out: ${JSON.stringify(found)}`);
          });

          await deployCheckout(installed, async (frontend) => {
            await dropFromEnvironments(frontend, /^(main = |no_bundle = )/);
            const run = await dryRun(cli, frontend, 'staging', scratch);
            expect(run.exitCode, `control: the config before the fix deployed:\n${run.output.slice(-3000)}`).not.toBe(0);
            expect(run.output).toContain(UNRESOLVED_ROUTER);
            console.log(`[no-install-deploy] control, source main: exit ${run.exitCode}, ${UNRESOLVED_ROUTER}`);
          });
        },
        { label: 'no-install-deploy-build', excludeNodeModules: false },
      );
    },
    ROW_TIMEOUT,
  );
});
