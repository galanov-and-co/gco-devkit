#!/usr/bin/env tsx
/**
 * Lint the templates with the generated project's own ESLint (gco-devkit#1323).
 *
 * create-gco-app's `lint:code` ignores `templates/**`: a template is not a project, so its TypeScript has no
 * rendered `package.json`, no generated sources and none of the plugins its config loads. A template file that
 * breaks a generated project's rule therefore passed every devkit fast gate and failed only in the acceptance run
 * tier, an hour into CI (gco-devkit#1173, #1321, #1559).
 *
 * This renders two scaffolds from this checkout's templates ({@link SHAPES}), links this checkout's packages into
 * each, installs, runs the root `openapi:codegen` where the project has one, and runs `lint:code` in every
 * workspace that carries an ESLint config. The shapes render every component that ships an ESLint config and the
 * render cells {@link uncoveredCells} names; the worker bound to two or more D1s is left out
 * ({@link EXCLUDED_CELLS}).
 *
 * Every command runs outside any repository (gco-devkit#1037), so the scaffold's lefthook postinstall never reaches
 * the checkout's hooks. On the fleet the scaffolds go under `$RUNNER_TEMP`, on the runner's `_work` mount, so pnpm
 * uses the runner's bound store as the job's own install does. Its installs do not go through `ci-install.mjs`: the
 * step's `timeout-minutes` bounds them, see devkit-ci.yml.
 *
 * It composes the `src/` leaf modules the way `scripts/dev-scaffold.ts` does and never imports the acceptance
 * harness's generate or exec modules.
 */

import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, rm, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  refuseNodeModulesAboveBase,
  type SuiteBase,
  suiteBase,
} from '../acceptance/harness/suite-base.js';
import { addBinding } from '../src/add.js';
import { createProject, type CreateOptions } from '../src/create.js';
import { useLocalDeps } from '../src/dev/deps.js';
import { boundDatabaseNames } from '../src/manifest/bindings.js';
import { readManifest } from '../src/manifest/read.js';
import { nodeReleaseAgeDeps } from '../src/release-age/node-deps.js';
import { installWithReleaseAgeRetry, type ReleaseAgeDeps } from '../src/release-age/retry.js';
import { applyRunEnvironment, outsideAnyRepository } from '../src/scaffold/outside-any-repository.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const DEVKIT_ROOT = path.resolve(PACKAGE_ROOT, '../..');

/** One scaffold the gate renders and lints. */
export interface Shape {
  /** The project's directory name in the gate directory. */
  readonly name: string;
  readonly components: CreateOptions['components'];
  readonly databases: CreateOptions['databases'];
  /** The D1s each worker is bound to after render, by `add binding`; a worker not named is unbound. */
  readonly bindings: Readonly<Record<string, readonly string[]>>;
  /** Workspaces the rendered project must lint; a missing one fails the gate. */
  readonly workspaces: readonly string[];
}

/**
 * The two scaffolds. With two D1s create binds neither worker, so `add binding api main` leaves `api` in the
 * D1-bound render cell and `edge` in the unbound one. The mobile-only project renders the mobile no-API cell and
 * the no-HTTP-component `e2e` cell. The two-worker project runs first: the mobile-only project's packages are
 * nearly a subset of its, so a release-age wait, if any, comes in the first.
 */
export const SHAPES: readonly Shape[] = [
  {
    name: 'two-worker',
    components: { website: ['main'], worker: ['api', 'edge'], mobile: ['app'] },
    databases: { d1: ['main', 'audit'] },
    bindings: { api: ['main'] },
    workspaces: ['e2e', 'edge/workers/api', 'edge/workers/edge', 'mobile/app', 'website/main'],
  },
  {
    name: 'mobile-only',
    components: { mobile: ['app'] },
    databases: {},
    bindings: {},
    workspaces: ['e2e', 'mobile/app'],
  },
];

/** A render cell the templates branch on, and whether a shape renders it. */
interface Cell {
  readonly name: string;
  readonly renderedBy: (shape: Shape) => boolean;
}

const has = (shape: Shape, type: keyof CreateOptions['components']) => (shape.components[type]?.length ?? 0) > 0;
const boundCounts = (shape: Shape) => (shape.components.worker ?? []).map((w) => shape.bindings[w]?.length ?? 0);
const hasHttp = (shape: Shape) => has(shape, 'website') || has(shape, 'worker') || has(shape, 'go');

/**
 * The cells of the TypeScript templates that render differently by shape: the worker's binding branches
 * (`componentDatabases`), mobile's API clients (`apis.length`) and the root `e2e` smoke test's HTTP branch.
 */
const CELLS: readonly Cell[] = [
  { name: 'worker bound to one D1', renderedBy: (s) => boundCounts(s).includes(1) },
  { name: 'worker with no D1 binding', renderedBy: (s) => boundCounts(s).includes(0) },
  { name: 'worker bound to two or more D1s', renderedBy: (s) => boundCounts(s).some((n) => n >= 2) },
  { name: 'mobile with an API', renderedBy: (s) => has(s, 'mobile') && (has(s, 'worker') || has(s, 'go')) },
  { name: 'mobile with no API', renderedBy: (s) => has(s, 'mobile') && !has(s, 'worker') && !has(s, 'go') },
  { name: 'e2e with an HTTP component', renderedBy: hasHttp },
  { name: 'e2e with no HTTP component', renderedBy: (s) => !hasHttp(s) },
];

/** Cells the gate leaves unrendered, each with the reason. */
export const EXCLUDED_CELLS: Readonly<Record<string, string>> = {
  'worker bound to two or more D1s':
    "red on main: eslint.config.js.eta writes one 'local/schema-ownership' key per bound database into one rules " +
    'object, so the generated config has a duplicate key; galanov-and-co/gco-devkit#251 fixes it and adds the cell',
};

const ESLINT_CONFIG = /^eslint\.config\.(?:js|mjs|cjs|ts|mts|cts)(?:\.eta)?$/;

/** Every `eslint.config.*` (`.eta` included) under `dir`, relative to `root`, skipping `node_modules`. */
async function eslintConfigs(root: string, dir = root): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await eslintConfigs(root, full)));
    else if (ESLINT_CONFIG.test(entry.name)) out.push(path.relative(root, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/**
 * What `shapes` leave unlinted: each template `eslint.config.*` whose component no shape renders (the root `e2e`
 * is in every project), and each render cell of {@link CELLS} no shape renders, less {@link EXCLUDED_CELLS}.
 */
export async function uncoveredCells(templatesDir: string, shapes: readonly Shape[]): Promise<string[]> {
  const problems: string[] = [];
  for (const config of await eslintConfigs(templatesDir)) {
    const component = /^components\/([^/]+)\//.exec(config)?.[1];
    if (component !== undefined) {
      const rendered = shapes.some((s) => has(s, component as keyof CreateOptions['components']));
      if (!rendered) problems.push(`${config}: no shape renders ${component}`);
    } else if (!config.startsWith('root/e2e/') || shapes.length === 0) {
      problems.push(`${config}: no shape renders it`);
    }
  }
  for (const cell of CELLS) {
    if (cell.name in EXCLUDED_CELLS) continue;
    if (!shapes.some(cell.renderedBy)) problems.push(`${cell.name}: no shape renders it`);
  }
  return problems;
}

/**
 * Every workspace of the project at `projectDir` that carries an ESLint config, relative and sorted. Throws for
 * one with no `lint:code`: its config would go unlinted.
 */
export async function lintWorkspaces(projectDir: string): Promise<string[]> {
  const dirs = [...new Set((await eslintConfigs(projectDir)).map((c) => path.posix.dirname(c)))].sort();
  for (const dir of dirs) {
    const manifest = JSON.parse(await readFile(path.join(projectDir, dir, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    if (manifest.scripts?.['lint:code'] === undefined) {
      throw new Error(`${dir} carries an ESLint config and has no lint:code script`);
    }
  }
  return dirs;
}

/** Throws when `found` is empty or lacks one of the shape's expected workspaces. */
export function requireExpectedWorkspaces(shape: Shape, found: readonly string[]): void {
  if (found.length === 0) throw new Error(`${shape.name}: no workspace carries an ESLint config`);
  const missing = shape.workspaces.filter((w) => !found.includes(w));
  if (missing.length > 0) throw new Error(`${shape.name}: expected lint workspaces missing: ${missing.join(', ')}`);
}

/** One `pnpm` command. */
export interface Command {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

export interface CommandResult {
  readonly exitCode: number | null;
  /** Combined stdout and stderr. */
  readonly output: string;
}

/** Every side effect the gate has, injected so the unit test drives it against fixtures. */
export interface GateDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly pid: number;
  readonly devkitRoot: string;
  readonly suiteBase: () => SuiteBase;
  readonly createProject: (options: CreateOptions) => Promise<unknown>;
  readonly addBinding: (component: string, database: string, options: { projectRoot: string }) => Promise<unknown>;
  /** The D1s each worker of the rendered project is bound to, from its spec. */
  readonly readBindings: (projectRoot: string) => Promise<Record<string, string[]>>;
  readonly useLocalDeps: (options: { consumerRoot: string; devkitRoot: string; force: boolean }) => Promise<unknown>;
  /** Runs every `pnpm` command the gate starts. */
  readonly run: (command: Command) => Promise<CommandResult>;
  /**
   * The release-age lookups. They run their own `pnpm config get` and `pnpm view`, outside {@link GateDeps.run},
   * with the same environment as the install they serve.
   */
  readonly releaseAgeDeps: (options: { cwd: string; env: NodeJS.ProcessEnv; log: (line: string) => void }) => ReleaseAgeDeps;
  readonly log: (line: string) => void;
}

class StepFailed extends Error {}

/** The base the gate directory goes in: `$RUNNER_TEMP` in CI, else the acceptance suite's base. */
async function gateBase(deps: GateDeps): Promise<SuiteBase> {
  const runnerTemp = deps.env['RUNNER_TEMP'];
  const base = runnerTemp ? { dir: await realpath(runnerTemp), relocated: false } : deps.suiteBase();
  // Guards only the relocated macOS base: a node_modules above it would resolve a scaffold's undeclared import.
  refuseNodeModulesAboveBase(base);
  return base;
}

async function step<T>(name: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof StepFailed) throw error;
    throw new StepFailed(`${name} threw: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function failure(label: string, result: CommandResult): StepFailed {
  return new StepFailed(`${label} exited with code ${String(result.exitCode)}\n${result.output}`);
}

type Runner = (cwd: string, args: string[]) => Promise<CommandResult>;

/** Runs `pnpm` through the injected runner in `projectDir`'s environment, outside any repository. */
function projectRunner(projectDir: string, deps: GateDeps): { env: NodeJS.ProcessEnv; run: Runner } {
  const env = applyRunEnvironment(outsideAnyRepository(projectDir, deps.env), deps.env);
  return { env, run: (cwd, args) => deps.run({ cwd, args, env }) };
}

const RUNNER_STORE = '/actions-runner/_work/.pnpm-store';

/**
 * In CI only, logs `du -sk` of `target` under `lint:templates: du <reading>`, to measure the store growth the gate
 * causes. A failing `du` is logged, never fatal: it is a measurement, not a check.
 */
async function logSize(deps: GateDeps, run: Runner, cwd: string, reading: string, target: string): Promise<void> {
  if (!deps.env['RUNNER_TEMP']) return;
  const du = await run(cwd, ['exec', 'du', '-sk', target]);
  const prefix = `lint:templates: du ${reading}:`;
  if (du.exitCode === 0) deps.log(`${prefix} ${du.output.trim()}`);
  else deps.log(`${prefix} du exited with code ${String(du.exitCode)}: ${du.output.trim()}`);
}

/** Renders, links, installs, generates and lints one shape in `projectDir`. */
async function lintShape(shape: Shape, projectDir: string, deps: GateDeps): Promise<void> {
  deps.log(`lint:templates: ${shape.name}: rendering`);
  await step('createProject', () =>
    deps.createProject({
      projectName: 'app',
      org: 'galanov-and-co',
      domain: 'app.invalid',
      targetDir: projectDir,
      components: shape.components,
      databases: shape.databases,
      install: false,
      git: false,
      seedWiki: false,
    }),
  );
  for (const [component, databases] of Object.entries(shape.bindings)) {
    for (const database of databases) {
      await step(`addBinding ${component} ${database}`, () => deps.addBinding(component, database, { projectRoot: projectDir }));
    }
  }
  const bindings = await step('reading the worker bindings', () => deps.readBindings(projectDir));
  for (const worker of shape.components.worker ?? []) {
    const actual = [...(bindings[worker] ?? [])].sort().join(',');
    const expected = [...(shape.bindings[worker] ?? [])].sort().join(',');
    if (actual !== expected) {
      throw new StepFailed(
        `${shape.name}: worker ${worker} bindings are [${actual}], not [${expected}]: the shape no longer renders its cells`,
      );
    }
  }
  await step('useLocalDeps', () => deps.useLocalDeps({ consumerRoot: projectDir, devkitRoot: deps.devkitRoot, force: true }));

  const { env, run } = projectRunner(projectDir, deps);

  const lockfileArgs = ['install', '--lockfile-only', '--ignore-scripts', '--reporter=append-only'];
  deps.log(`lint:templates: ${shape.name}: pnpm ${lockfileArgs.join(' ')}`);
  const lockfile = await installWithReleaseAgeRetry(
    () => run(projectDir, lockfileArgs),
    deps.releaseAgeDeps({ cwd: projectDir, env, log: deps.log }),
  );
  if (lockfile.exitCode !== 0) throw failure(`pnpm ${lockfileArgs.join(' ')}`, lockfile);

  const installArgs = ['install', '--frozen-lockfile', '--reporter=append-only'];
  if (shape.name === 'two-worker') await logSize(deps, run, projectDir, 'store before two-worker install', RUNNER_STORE);
  deps.log(`lint:templates: ${shape.name}: pnpm ${installArgs.join(' ')}`);
  const install = await run(projectDir, installArgs);
  if (install.exitCode !== 0) throw failure(`pnpm ${installArgs.join(' ')}`, install);
  if (shape.name === 'mobile-only') await logSize(deps, run, projectDir, 'store after mobile-only install', RUNNER_STORE);
  // The store and the download count show on the fleet whether the runner's bound store served the install.
  // The scaffold's pinned pnpm does not print its store during an install, so the gate asks for it.
  const progress = install.output.split('\n').filter((l) => /Progress: resolved .* done/.test(l)).at(-1);
  if (progress !== undefined) deps.log(progress.trim());
  deps.log(`lint:templates: ${shape.name}: pnpm store path (project root)`);
  const store = await run(projectDir, ['store', 'path']);
  if (store.exitCode !== 0) throw failure('pnpm store path', store);
  deps.log(store.output.trim());

  const root = JSON.parse(await readFile(path.join(projectDir, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  if (root.scripts?.['openapi:codegen'] !== undefined) {
    deps.log(`lint:templates: ${shape.name}: pnpm run openapi:codegen`);
    const codegen = await run(projectDir, ['run', 'openapi:codegen']);
    if (codegen.exitCode !== 0) throw failure('pnpm run openapi:codegen', codegen);
  }

  const workspaces = await step('listing the lint workspaces', () => lintWorkspaces(projectDir));
  requireExpectedWorkspaces(shape, workspaces);
  deps.log(`lint:templates: ${shape.name}: pnpm run lint:code in ${workspaces.join(', ')}`);
  // Concurrent, and every exit is read: one red workspace never hides another.
  const results = await Promise.all(
    workspaces.map(async (workspace) => ({ workspace, result: await run(path.join(projectDir, workspace), ['run', 'lint:code']) })),
  );
  const red = results.filter(({ result }) => result.exitCode !== 0);
  if (red.length > 0) {
    throw new StepFailed(
      red.map(({ workspace, result }) => `${workspace}: pnpm run lint:code exited with code ${String(result.exitCode)}\n${result.output}`).join('\n'),
    );
  }
}

/** Runs the gate; returns the process exit code. */
export async function lintTemplates(deps: GateDeps): Promise<number> {
  const base = await gateBase(deps);
  const gateDir = await realpath(await mkdtemp(path.join(base.dir, `cga-template-lint-${String(deps.pid)}-`)));
  let current = '';
  try {
    for (const shape of SHAPES) {
      current = shape.name;
      await lintShape(shape, path.join(gateDir, shape.name), deps);
    }
  } catch (error) {
    deps.log(`lint:templates: ${current}: ${error instanceof Error ? error.message : String(error)}`);
    deps.log(`lint:templates: failed; the scaffolds are kept in ${gateDir}`);
    return 1;
  }
  const lastProject = path.join(gateDir, current);
  await logSize(deps, projectRunner(lastProject, deps).run, lastProject, 'gate directory', gateDir);
  await rm(gateDir, { recursive: true, force: true });
  deps.log('lint:templates: every template TypeScript file the two shapes render passes its generated ESLint');
  return 0;
}

function runPnpm(command: Command): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      'pnpm',
      [...command.args],
      { cwd: command.cwd, env: command.env, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
        resolve({ exitCode: code, output: `${stdout}${stderr}` });
      },
    );
  });
}

async function readBindings(projectRoot: string): Promise<Record<string, string[]>> {
  const manifest = await readManifest(projectRoot);
  return Object.fromEntries(
    manifest.spec.components.filter((c) => c.type === 'worker').map((c) => [c.name, boundDatabaseNames(c)]),
  );
}

const entrypoint = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entrypoint === fileURLToPath(import.meta.url)) {
  const log = (line: string) => {
    console.log(line);
  };
  lintTemplates({
    env: process.env,
    pid: process.pid,
    devkitRoot: DEVKIT_ROOT,
    suiteBase,
    createProject,
    addBinding,
    readBindings,
    useLocalDeps,
    run: runPnpm,
    releaseAgeDeps: nodeReleaseAgeDeps,
    log,
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
