/**
 * build — an SSR website's release deploys through `deploy-workers` from a checkout with nothing
 * installed (gco-devkit#739).
 *
 * In SSR mode the adapter fixes the Worker's environment at build time, so the release holds one
 * build per environment: `build:release` (which `pnpm mode:ssr` writes, and
 * `gco-release-upload-artifacts.yml` runs) builds each with CLOUDFLARE_ENV and moves it whole into
 * dist/<env>/. The deploy then runs in the release tag's checkout with that dist/ and no install.
 *
 * This row builds the release on a copy of the shared `fullMultiStack` scaffold's `website/main`
 * (a website built under its base, so its builds sit at dist/<env>/main/), copies it again WITHOUT
 * any `node_modules`, and runs the `deploy-workers` action's own step scripts there, read from
 * `action.yml`, for staging and production:
 *  - "Choose the Worker config" picks dist/<env>/main/server/wrangler.json (layout ssr);
 *  - the route guard, through wrangler's own config reader and a local stand-in for Cloudflare's
 *    zone, route and trigger reads, reads that file's Worker name and routes, which equal
 *    wrangler.toml's [env.<env>] (a route bound to any other name fails the guard);
 *  - the deploy step's dry run (the locked wrangler, run by path) exits 0, uploads the built
 *    server entry, and reads the assets from the environment's own client/;
 *  - `wrangler versions upload --config <that file> --dry-run`, the upload of the deploy step's
 *    `versions` branch, exits 0, bundles the server entry and names the declared Worker (never
 *    <name>-<env>-<env>).
 *
 * A control: one SSR build made without CLOUDFLARE_ENV, as `pnpm build` writes it, is refused by
 * "Choose the Worker config" before anything is read or uploaded.
 *
 * No live deploy runs here: the account, token and route are the caller's. The live staging deploy
 * of this layout is recorded on the pull request that added this row.
 */

import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile, chmod } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { uploadListFromWranglerLog } from '@galanov-and-co/i18n/build';
import { parse as parseToml } from 'smol-toml';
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

interface Step {
  name?: string;
  run?: string;
}

async function actionStep(name: string): Promise<string> {
  const action = parseYaml(await readFile(path.join(ACTION_DIR, 'action.yml'), 'utf-8')) as {
    runs: { steps: Step[] };
  };
  const step = action.runs.steps.find((s) => s.name === name);
  if (step?.run === undefined) throw new Error(`deploy-workers/action.yml: no "${name}" step`);
  return step.run;
}

async function runOrThrow(cwd: string, args: string[], label: string): Promise<void> {
  const timeout = 15 * 60_000;
  const result = await runCommand('pnpm', args, { cwd, timeout, unsetEnv: isTestRunnerEnv });
  if (result.exitCode !== 0) throw new Error(commandFailureMessage(label, result, timeout));
}

/** The installed wrangler's package directory: the deploy checkout has no `node_modules` to find it in. */
function wranglerPackage(installedWebsite: string): string {
  const require = createRequire(path.join(installedWebsite, 'package.json'));
  return path.dirname(require.resolve('wrangler/package.json'));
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
    const script = /^\/accounts\/acct1\/workers\/scripts\/([^/]+)\/(schedules|subdomain)$/.exec(url.pathname);
    if (script) {
      scriptReads.push(decodeURIComponent(script[1] ?? ''));
      ok(script[2] === 'schedules' ? { schedules: [] } : { enabled: false, previews_enabled: false });
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ success: false, errors: [{ code: 7003, message: `no stand-in for ${url.pathname}` }] }));
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    }),
  );
}

// ---- the deploy-workers steps, as the composite runs them ----------------------------------------

interface Declared {
  name: string;
  routes: { pattern: string; zone_name: string }[];
}

async function declared(website: string, environment: string): Promise<Declared> {
  const toml = parseToml(await readFile(path.join(website, 'wrangler.toml'), 'utf-8')) as unknown as {
    env: Record<string, Declared>;
  };
  const env = toml.env[environment];
  if (env === undefined) throw new Error(`wrangler.toml declares no [env.${environment}]`);
  return env;
}

/** "Choose the Worker config", in the service directory. */
async function chooseConfig(website: string, environment: string, scratch: string) {
  const githubOutput = path.join(await mkdtemp(path.join(scratch, 'target-')), 'out');
  await writeFile(githubOutput, '');
  const result = await runCommand('bash', ['--noprofile', '--norc', '-e', '-c', await actionStep('Choose the Worker config')], {
    cwd: website,
    timeout: 60_000,
    env: { GITHUB_ACTION_PATH: ACTION_DIR, ENVIRONMENT: environment, GITHUB_OUTPUT: githubOutput },
    unsetEnv: isTestRunnerEnv,
  });
  return { ...result, outputs: await outputs(githubOutput) };
}

/** The route guard's pre mode with wrangler's real config reader, against the stand-in. */
async function routeGuard(website: string, environment: string, config: string, readerDir: string, scratch: string) {
  const githubOutput = path.join(await mkdtemp(path.join(scratch, 'guard-')), 'out');
  await writeFile(githubOutput, '');
  const result = await runCommand('node', [path.join(ACTION_DIR, 'route-guard.mjs'), 'pre'], {
    cwd: website,
    timeout: 2 * 60_000,
    env: {
      READER_DIR: readerDir,
      ENVIRONMENT: environment,
      ROUTE_CHANGE: 'false',
      CLOUDFLARE_API_TOKEN: 'test-token',
      CLOUDFLARE_API_BASE_URL: base,
      GITHUB_OUTPUT: githubOutput,
      WRANGLER_CONFIG: config,
    },
    unsetEnv: isTestRunnerEnv,
  });
  return { ...result, outputs: await outputs(githubOutput) };
}

/**
 * The deploy step as a dry run. Its `npx --yes "$WRANGLER_SPEC"` is a stand-in that runs the installed
 * wrangler by path: the dry run reads the checkout, not the registry.
 */
async function deployDryRun(website: string, environment: string, config: string, wrangler: string, scratch: string) {
  const dir = await mkdtemp(path.join(scratch, `deploy-${environment}-`));
  const bin = path.join(dir, 'bin');
  const temp = path.join(dir, 'temp');
  await mkdir(bin, { recursive: true });
  await mkdir(temp, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(wrangler, 'package.json'), 'utf-8')) as {
    bin: Record<string, string>;
  };
  const cli = path.join(wrangler, manifest.bin['wrangler'] ?? 'bin/wrangler.js');
  await writeFile(path.join(bin, 'npx'), `#!/usr/bin/env bash\nshift 2\nexec node '${cli}' "$@"\n`);
  await chmod(path.join(bin, 'npx'), 0o755);
  const result = await runCommand('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', await actionStep('Deploy to ${{ inputs.environment }}')], {
    cwd: website,
    timeout: 5 * 60_000,
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: path.join(dir, 'github-output'),
      CLOUDFLARE_API_TOKEN: 'test-token',
      ENVIRONMENT: environment,
      WRANGLER_SPEC: 'wrangler@locked',
      DRY_RUN: 'true',
      COMMAND: '',
      WRANGLER_CONFIG: config,
      WRANGLER_LOG: 'debug',
      WRANGLER_SEND_METRICS: 'false',
    },
    unsetEnv: (name) => name === 'CLOUDFLARE_ENV' || isTestRunnerEnv(name),
  });
  return { ...result, outdir: path.join(temp, 'gco-wrangler-dry-run') };
}

/**
 * `wrangler versions upload --config <config> --dry-run`, the upload the deploy step's `versions` branch runs (the
 * route guard picks it when only the Worker version changes), with the same target arguments and nothing installed.
 * Returns the Worker name wrangler wrote to its output file, the name a real upload would version.
 */
async function versionsUploadDryRun(website: string, environment: string, config: string, wrangler: string, scratch: string) {
  const dir = await mkdtemp(path.join(scratch, `versions-${environment}-`));
  const outputFile = path.join(dir, 'wrangler-output.ndjson');
  const manifest = JSON.parse(await readFile(path.join(wrangler, 'package.json'), 'utf-8')) as {
    bin: Record<string, string>;
  };
  const cli = path.join(wrangler, manifest.bin['wrangler'] ?? 'bin/wrangler.js');
  const outdir = path.join(dir, 'out');
  const result = await runCommand('node', [cli, 'versions', 'upload', '--config', config, '--dry-run', '--outdir', outdir], {
    cwd: website,
    timeout: 5 * 60_000,
    env: {
      PATH: process.env['PATH'] ?? '',
      CLOUDFLARE_API_TOKEN: 'test-token',
      WRANGLER_OUTPUT_FILE_PATH: outputFile,
      WRANGLER_SEND_METRICS: 'false',
    },
    unsetEnv: (name) => name === 'CLOUDFLARE_ENV' || isTestRunnerEnv(name),
  });
  let workerName: string | undefined;
  if (existsSync(outputFile)) {
    for (const line of (await readFile(outputFile, 'utf-8')).split('\n')) {
      if (!line.trim()) continue;
      const entry = JSON.parse(line) as { type?: string; worker_name?: string };
      if (entry.type === 'version-upload') workerName = entry.worker_name;
    }
  }
  return { ...result, outdir, workerName };
}

/** The deploy's tree: the built copy without any `node_modules`, and without what only a build or install leaves. */
async function deployCheckout(projectDir: string, body: (website: string) => Promise<void>): Promise<void> {
  await withMutatedCopy(
    projectDir,
    async (copy) => {
      const website = path.join(copy, websiteDir(WEBSITE));
      for (const leftover of ['.wrangler', '.astro', '.release-build']) {
        await rm(path.join(website, leftover), { recursive: true, force: true });
      }
      expect(existsSync(path.join(website, 'node_modules')), 'the deploy copy has node_modules').toBe(false);
      expect(existsSync(path.join(copy, 'node_modules')), 'the deploy copy has a root node_modules').toBe(false);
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
    `build:release lays out dist/<env>/; each environment's own config is chosen, guarded and dry-run, and a single build is refused (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (installed) => {
          const built = path.join(installed, websiteDir(WEBSITE));
          await runOrThrow(built, ['run', 'mode:ssr'], 'mode:ssr');
          const scripts = (JSON.parse(await readFile(path.join(built, 'package.json'), 'utf-8')) as {
            scripts: Record<string, string>;
          }).scripts;
          expect(scripts['build:release'], 'mode:ssr wrote no build:release').toBe('tsx scripts/build-release.ts');
          await rm(path.join(built, 'dist'), { recursive: true, force: true });
          await runOrThrow(built, ['run', 'build:release'], 'build:release');
          expect((await readdir(path.join(built, 'dist'))).sort(), 'the release layout').toEqual(['production', 'staging']);

          const scratch = await mkdtemp(path.join(path.dirname(installed), 'scratch-'));
          const wrangler = wranglerPackage(built);
          const readerDir = path.join(scratch, 'reader');
          await mkdir(path.join(readerDir, 'node_modules'), { recursive: true });
          await symlink(wrangler, path.join(readerDir, 'node_modules', 'wrangler'));

          await deployCheckout(installed, async (website) => {
            for (const environment of ENVIRONMENTS) {
              const own = path.join('dist', environment, WEBSITE, 'server', 'wrangler.json');
              const chosen = await chooseConfig(website, environment, scratch);
              expect(chosen.exitCode, `${environment}: choose the config\n${chosen.output}`).toBe(0);
              expect(chosen.outputs, `${environment}: the config chosen`).toEqual({ layout: 'ssr', config: own });

              const want = await declared(website, environment);
              const [zone] = [...new Set(want.routes.map((route) => route.zone_name))];
              expect(want.routes.length, `${environment}: wrangler.toml declares no route`).toBeGreaterThan(0);
              // Live already holds the declared routes, bound to the declared name: the guard passes only if the
              // config it reads names that Worker (a pattern bound to another Worker fails it).
              live = { zone: zone ?? '', routes: want.routes.map((route) => ({ pattern: route.pattern, script: want.name })) };
              scriptReads.length = 0;
              const guard = await routeGuard(website, environment, own, readerDir, scratch);
              expect(guard.exitCode, `${environment}: the route guard\n${guard.output}`).toBe(0);
              expect(guard.outputs['routes'], `${environment}: the routes the guard read`).toBe(
                want.routes.map((route) => route.pattern).join(', '),
              );
              if (guard.outputs['command'] === 'versions') expect(new Set(scriptReads)).toEqual(new Set([want.name]));

              const dryRun = await deployDryRun(website, environment, own, wrangler, scratch);
              expect(dryRun.exitCode, `${environment}: the deploy dry run\n${dryRun.output.slice(-3000)}`).toBe(0);
              expect(existsSync(path.join(dryRun.outdir, 'entry.mjs')), `${environment}: the dry run uploads no entry.mjs`).toBe(
                true,
              );
              const assets = uploadListFromWranglerLog(dryRun.output);
              expect(assets.files.length, `${environment}: the dry run read no assets`).toBeGreaterThan(0);
              expect(
                dryRun.output,
                `${environment}: the assets were not read from the environment's own client/`,
              ).toContain(path.join('dist', environment, WEBSITE, 'client'));

              // The versions path, which a release that changes only the Worker version takes.
              const versions = await versionsUploadDryRun(website, environment, own, wrangler, scratch);
              expect(versions.exitCode, `${environment}: versions upload --dry-run\n${versions.output.slice(-3000)}`).toBe(0);
              expect(existsSync(path.join(versions.outdir, 'entry.mjs')), `${environment}: versions upload bundles no entry.mjs`).toBe(
                true,
              );
              expect(versions.workerName, `${environment}: the Worker versions upload names`).toBe(want.name);
              console.log(
                `[ssr-release-deploy] ${environment}: ${own}, Worker ${want.name}, routes ${guard.outputs['routes']}, ` +
                  `dry run exit 0, ${assets.files.length} assets; versions upload --dry-run exit 0, Worker ${versions.workerName}`,
              );
            }
          });

          // Control: the single build `pnpm build` writes, made without CLOUDFLARE_ENV, laid out as a release would
          // be if build:release were skipped.
          await rm(path.join(built, 'dist'), { recursive: true, force: true });
          await runOrThrow(built, ['run', 'build'], 'build');
          await deployCheckout(installed, async (website) => {
            const chosen = await chooseConfig(website, 'staging', scratch);
            expect(chosen.exitCode, `control: a single build was chosen\n${chosen.output}`).toBe(1);
            expect(chosen.output).toMatch(/::error::Deploy target: dist\/ holds an SSR build made without CLOUDFLARE_ENV/);
            expect(chosen.outputs).toEqual({});
            console.log('[ssr-release-deploy] control, single build: refused before any read');
          });
        },
        { label: 'ssr-release-deploy-build' },
      );
    },
    ROW_TIMEOUT,
  );
});
