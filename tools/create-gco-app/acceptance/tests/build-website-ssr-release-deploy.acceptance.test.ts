/**
 * build — an SSR website's release deploys through `deploy-workers` from a checkout with nothing
 * installed.
 *
 * In SSR mode `astro build --mode <env>` writes that mode's Build Output (the Worker's name, routes
 * and bindings), so the release holds one build per environment: `build:release` (which
 * `pnpm mode:ssr` writes, and `gco-release-upload-artifacts.yml` runs) builds each and copies its
 * `.cloudflare/output/v1/` whole into dist/<env>/. The deploy then runs in the release tag's
 * checkout with that dist/ and no install.
 *
 * This row builds the release on a copy of the shared `fullMultiStack` scaffold's `website/main`
 * (a website built under its base), copies it again WITHOUT any `node_modules`, and runs the
 * deploy's own step scripts there, read from the actions' `action.yml`, for staging and production:
 *  - "Choose the Worker config" picks the Build Output in dist/<env>/ (layout cf), names the
 *    Worker, and restores the Build Output alone into a deploy directory outside the checkout;
 *  - the route guard, against a local stand-in for Cloudflare's zone, route and trigger reads,
 *    reads that Build Output's routes, bound to its Worker (a route bound to any other name fails
 *    the guard), and chooses the `cf` deploy, with the routes left out since they are unchanged;
 *  - "Leave unchanged routes out of the deploy" takes them out of the restored Build Output alone;
 *  - `deploy-build-output`'s deploy step as a dry run (the website's installed cf, run by path, in
 *    place of the lockfile install) exits 0 in the deploy directory and reads the environment's
 *    assets there.
 *
 * A control: the plain `pnpm build`, whose Build Output is the `development` mode's, laid out as a
 * staging release is refused by "Choose the Worker config" before anything is read or uploaded.
 *
 * No live deploy runs here: the account, token and route are the caller's.
 */

import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import {
  commandFailureMessage,
  websiteDir,
  isTestRunnerEnv,
  loadSharedScaffolds,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  type GeneratedScaffold,
  WITHOUT_NODE_MODULES,
} from '../harness/index.js';

const gate = requireTier(Tier.Build);

const WEBSITE = 'main';
const ENVIRONMENTS = ['staging', 'production'] as const;
const ROW_TIMEOUT = 40 * 60_000;
const ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/deploy-workers');
const CF_ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/deploy-build-output');
const BUILD_OUTPUT = path.join('.cloudflare', 'output', 'v1');
const WORKER_CONFIG = path.join('workers', 'default', 'worker.config.json');

interface Step {
  name?: string;
  run?: string;
}

async function actionStep(name: string, dir: string = ACTION_DIR): Promise<string> {
  const action = parseYaml(await readFile(path.join(dir, 'action.yml'), 'utf-8')) as {
    runs: { steps: Step[] };
  };
  const step = action.runs.steps.find((s) => s.name === name);
  if (step?.run === undefined)
    throw new Error(`${path.basename(dir)}/action.yml: no "${name}" step`);
  return step.run;
}

async function runOrThrow(cwd: string, args: string[], label: string): Promise<void> {
  const timeout = 15 * 60_000;
  const result = await runCommand('pnpm', args, { cwd, timeout, unsetEnv: isTestRunnerEnv });
  if (result.exitCode !== 0) throw new Error(commandFailureMessage(label, result, timeout));
}

/** Step outputs a composite step wrote to GITHUB_OUTPUT. */
async function outputs(file: string): Promise<Record<string, string>> {
  const text = await readFile(file, 'utf-8').catch(() => '');
  return Object.fromEntries(
    text
      .split('\n')
      .filter((line) => line.includes('='))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
}

// ---- a stand-in for Cloudflare's zone, route and trigger reads -----------------------------------

interface LiveRoute {
  pattern: string;
  script: string;
}
let live: { zone: string; routes: LiveRoute[] } = { zone: '', routes: [] };
const scriptReads: string[] = [];
let server: Server;
let base = '';

function startStandIn(): Promise<void> {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    res.setHeader('content-type', 'application/json');
    const ok = (result: unknown) => res.end(JSON.stringify({ success: true, result }));
    if (url.pathname === '/zones') {
      const name = url.searchParams.get('name') ?? '';
      ok(name === live.zone ? [{ id: 'z1', name, account: { id: 'acct1' } }] : []);
      return;
    }
    if (url.pathname === '/zones/z1/workers/routes') {
      ok(live.routes.map((route, i) => ({ id: `r${i}`, ...route })));
      return;
    }
    const script = /^\/accounts\/acct1\/workers\/scripts\/([^/]+)\/(schedules|subdomain)$/.exec(
      url.pathname,
    );
    if (script) {
      scriptReads.push(decodeURIComponent(script[1] ?? ''));
      ok(
        script[2] === 'schedules' ? { schedules: [] } : { enabled: false, previews_enabled: false },
      );
      return;
    }
    res.statusCode = 404;
    res.end(
      JSON.stringify({
        success: false,
        errors: [{ code: 7003, message: `no stand-in for ${url.pathname}` }],
      }),
    );
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    }),
  );
}

// ---- the deploy steps, as the composites run them -------------------------------------------------

interface Trigger {
  type: string;
  pattern: string;
  zone: string;
}

/** The Worker name and routes an environment's Build Output under `root` declares. */
async function declared(root: string): Promise<{ name: string; triggers: Trigger[] }> {
  return JSON.parse(await readFile(path.join(root, WORKER_CONFIG), 'utf-8')) as {
    name: string;
    triggers: Trigger[];
  };
}

/** "Choose the Worker config", in the service directory, restoring a Build Output into `deployDir`. */
async function chooseConfig(
  website: string,
  environment: string,
  deployDir: string,
  scratch: string,
) {
  const githubOutput = path.join(await mkdtemp(path.join(scratch, 'target-')), 'out');
  await writeFile(githubOutput, '');
  const result = await runCommand(
    'bash',
    ['--noprofile', '--norc', '-e', '-c', await actionStep('Choose the Worker config')],
    {
      cwd: website,
      timeout: 60_000,
      env: {
        GITHUB_ACTION_PATH: ACTION_DIR,
        ENVIRONMENT: environment,
        GITHUB_OUTPUT: githubOutput,
        DEPLOY_DIR: deployDir,
        GITHUB_WORKSPACE: path.dirname(path.dirname(website)),
      },
      unsetEnv: isTestRunnerEnv,
    },
  );
  return { ...result, outputs: await outputs(githubOutput) };
}

/** "Leave unchanged routes out of the deploy", on the Build Output restored into `deployDir`. */
async function leaveRoutesOut(website: string, environment: string, deployDir: string) {
  return runCommand(
    'bash',
    [
      '--noprofile',
      '--norc',
      '-e',
      '-c',
      await actionStep('Leave unchanged routes out of the deploy'),
    ],
    {
      cwd: website,
      timeout: 60_000,
      env: {
        GITHUB_ACTION_PATH: ACTION_DIR,
        ENVIRONMENT: environment,
        READER_DIR: '',
        DEPLOY_DIR: deployDir,
      },
      unsetEnv: isTestRunnerEnv,
    },
  );
}

/** The route guard's pre mode on the release's Build Output, against the stand-in. */
async function routeGuard(
  website: string,
  environment: string,
  buildOutput: string,
  scratch: string,
) {
  const githubOutput = path.join(await mkdtemp(path.join(scratch, 'guard-')), 'out');
  await writeFile(githubOutput, '');
  const result = await runCommand('node', [path.join(ACTION_DIR, 'route-guard.mjs'), 'pre'], {
    cwd: website,
    timeout: 2 * 60_000,
    env: {
      READER_DIR: '',
      ENVIRONMENT: environment,
      ROUTE_CHANGE: 'false',
      CLOUDFLARE_API_TOKEN: 'test-token',
      CLOUDFLARE_API_BASE_URL: base,
      GITHUB_OUTPUT: githubOutput,
      BUILD_OUTPUT: buildOutput,
    },
    unsetEnv: isTestRunnerEnv,
  });
  return { ...result, outputs: await outputs(githubOutput) };
}

/**
 * `deploy-build-output`'s deploy step as a dry run, in the deploy directory. `CF_BIN` is the website's installed cf,
 * standing in for the closure `resolve-locked-tool` installs from the lockfile: the dry run reads the Build Output,
 * not the registry.
 */
async function cfDryRun(deployDir: string, environment: string, cfBin: string, scratch: string) {
  const temp = await mkdtemp(path.join(scratch, `cf-${environment}-`));
  return runCommand(
    'bash',
    [
      '--noprofile',
      '--norc',
      '-c',
      await actionStep('Deploy to ${{ inputs.environment }} with cf', CF_ACTION_DIR),
    ],
    {
      cwd: deployDir,
      timeout: 5 * 60_000,
      env: {
        RUNNER_TEMP: temp,
        CLOUDFLARE_API_TOKEN: '',
        CLOUDFLARE_ACCOUNT_ID: '',
        CF_SEND_TELEMETRY: 'false',
        CLOUDFLARE_DEPENDENCIES_INSTRUMENTATION: 'false',
        CF_BIN: cfBin,
        CF_SPEC: 'cf@locked',
        DRY_RUN: 'true',
        COMMAND: '',
      },
      unsetEnv: isTestRunnerEnv,
    },
  );
}

/** The deploy's tree: the built copy without any `node_modules`, and without what only a build or install leaves. */
async function deployCheckout(
  projectDir: string,
  body: (website: string) => Promise<void>,
): Promise<void> {
  await withMutatedCopy(
    projectDir,
    async (copy) => {
      const website = path.join(copy, websiteDir(WEBSITE));
      for (const leftover of ['.wrangler', '.astro', '.release-build', '.cloudflare']) {
        await rm(path.join(website, leftover), { recursive: true, force: true });
      }
      expect(
        existsSync(path.join(website, 'node_modules')),
        'the deploy copy has node_modules',
      ).toBe(false);
      expect(
        existsSync(path.join(copy, 'node_modules')),
        'the deploy copy has a root node_modules',
      ).toBe(false);
      await body(website);
    },
    { label: 'ssr-release-deploy', reads: WITHOUT_NODE_MODULES },
  );
}

describe('build — an SSR website release deploys through deploy-workers with nothing installed', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
    await startStandIn();
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it.skipIf(gate.skip)(
    `build:release lays out dist/<env>/; each environment's Build Output is chosen, guarded and dry-run with cf, and a development build is refused (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (installed) => {
          const built = path.join(installed, websiteDir(WEBSITE));
          await runOrThrow(built, ['run', 'mode:ssr'], 'mode:ssr');
          const scripts = (
            JSON.parse(await readFile(path.join(built, 'package.json'), 'utf-8')) as {
              scripts: Record<string, string>;
            }
          ).scripts;
          expect(scripts['build:release'], 'mode:ssr wrote no build:release').toBe(
            'tsx scripts/build-release.ts',
          );
          await rm(path.join(built, 'dist'), { recursive: true, force: true });
          await runOrThrow(built, ['run', 'build:release'], 'build:release');
          expect((await readdir(path.join(built, 'dist'))).sort(), 'the release layout').toEqual([
            'production',
            'staging',
          ]);

          // Outside every checkout, as a runner's temp directory is: cf must find no project file above it.
          const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'gco-ssr-release-')));
          const cfBin = await realpath(path.join(built, 'node_modules/.bin/cf'));
          try {
            await deployCheckout(installed, async (website) => {
              for (const environment of ENVIRONMENTS) {
                const own = path.join('dist', environment);
                const want = await declared(path.join(website, own));
                expect(want.name, `${environment}: the Worker its Build Output names`).toMatch(
                  new RegExp(`-${WEBSITE}-${environment}$`),
                );
                expect(
                  want.triggers.length,
                  `${environment}: its Build Output declares no route`,
                ).toBeGreaterThan(0);

                const deployDir = path.join(scratch, `deploy-${environment}`);
                const chosen = await chooseConfig(website, environment, deployDir, scratch);
                expect(chosen.exitCode, `${environment}: choose the config\n${chosen.output}`).toBe(
                  0,
                );
                expect(chosen.outputs, `${environment}: the config chosen`).toEqual({
                  layout: 'cf',
                  config: own,
                  'deploy-dir': deployDir,
                  worker: want.name,
                });
                expect(
                  await readdir(deployDir),
                  `${environment}: the deploy directory holds the Build Output alone`,
                ).toEqual(['.cloudflare']);

                // Live already holds the declared routes, bound to the declared name: the guard passes only if the
                // Build Output it reads names that Worker (a pattern bound to another Worker fails it).
                const [zone] = [...new Set(want.triggers.map((trigger) => trigger.zone))];
                live = {
                  zone: zone ?? '',
                  routes: want.triggers.map((trigger) => ({
                    pattern: trigger.pattern,
                    script: want.name,
                  })),
                };
                scriptReads.length = 0;
                const guard = await routeGuard(website, environment, own, scratch);
                expect(guard.exitCode, `${environment}: the route guard\n${guard.output}`).toBe(0);
                expect(guard.outputs['routes'], `${environment}: the routes the guard read`).toBe(
                  want.triggers.map((trigger) => trigger.pattern).join(', '),
                );
                expect(guard.outputs['command'], `${environment}: the deploy the guard chose`).toBe(
                  'cf',
                );

                expect(
                  guard.outputs['leave-routes-out'],
                  `${environment}: the routes are unchanged`,
                ).toBe('true');
                const left = await leaveRoutesOut(website, environment, deployDir);
                expect(left.exitCode, `${environment}: leave routes out\n${left.output}`).toBe(0);
                const handed = await declared(path.join(deployDir, BUILD_OUTPUT));
                expect(
                  handed.triggers.filter((trigger) => trigger.type === 'fetch'),
                  `${environment}: the routes cf gets`,
                ).toEqual([]);
                expect(
                  await declared(path.join(website, own)),
                  `${environment}: the release's Build Output changed`,
                ).toEqual(want);

                const dryRun = await cfDryRun(deployDir, environment, cfBin, scratch);
                expect(
                  dryRun.exitCode,
                  `${environment}: the cf dry run\n${dryRun.output.slice(-3000)}`,
                ).toBe(0);
                expect(dryRun.output, `${environment}: cf reached its dry-run exit`).toContain(
                  '--dry-run: exiting now.',
                );
                const assets = /Read (\d+) files from the assets directory (\S+)/.exec(
                  dryRun.output,
                );
                expect(assets?.[2], `${environment}: the assets cf read`).toBe(
                  path.join(deployDir, BUILD_OUTPUT, 'workers', 'default', 'assets'),
                );
                expect(
                  Number(assets?.[1]),
                  `${environment}: the dry run read no assets`,
                ).toBeGreaterThan(0);
                console.log(
                  `[ssr-release-deploy] ${environment}: ${own}, Worker ${want.name}, routes ${guard.outputs['routes']}, ` +
                    `cf dry run exit 0, ${assets?.[1]} assets`,
                );
              }
            });

            // Control: the plain `pnpm build`, the `development` Build Output, laid out as a staging release would be
            // if build:release were skipped.
            await rm(path.join(built, 'dist'), { recursive: true, force: true });
            await runOrThrow(built, ['run', 'build'], 'build');
            await cp(path.join(built, BUILD_OUTPUT), path.join(built, 'dist', 'staging'), {
              recursive: true,
            });
            await deployCheckout(installed, async (website) => {
              const deployDir = path.join(scratch, 'deploy-control');
              const chosen = await chooseConfig(website, 'staging', deployDir, scratch);
              expect(
                chosen.exitCode,
                `control: a development build was chosen\n${chosen.output}`,
              ).toBe(1);
              expect(chosen.output).toContain(
                `::error::Deploy target: ${path.join('dist', 'staging', 'config.json')} was built in mode "development", not staging`,
              );
              expect(chosen.outputs).toEqual({});
              expect(existsSync(deployDir), 'control: a deploy directory was restored').toBe(false);
              console.log(
                '[ssr-release-deploy] control, development build: refused before any read',
              );
            });
          } finally {
            await rm(scratch, { recursive: true, force: true });
          }
        },
        { label: 'ssr-release-deploy-build' },
      );
    },
    ROW_TIMEOUT,
  );
});
