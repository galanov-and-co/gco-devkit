import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { INHERITED_GIT_VARIABLES } from '../src/scaffold/outside-any-repository.js';
import {
  type Command,
  type CommandResult,
  EXCLUDED_CELLS,
  type GateDeps,
  lintTemplates,
  lintWorkspaces,
  requireExpectedWorkspaces,
  type Shape,
  SHAPES,
  uncoveredCells,
} from './lint-templates.js';

const TEMPLATES = path.resolve(import.meta.dirname, '..', 'templates');

const made: string[] = [];

afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'cga-lint-templates-test-')));
  made.push(dir);
  return dir;
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** A workspace with an ESLint config and, unless told otherwise, a `lint:code` script. */
async function workspace(root: string, rel: string, config = 'eslint.config.js', lintCode = true): Promise<void> {
  await writeJson(path.join(root, rel, 'package.json'), {
    name: rel,
    scripts: lintCode ? { 'lint:code': 'eslint . --max-warnings 0' } : { test: 'vitest run' },
  });
  await writeFile(path.join(root, rel, config), 'export default [];\n');
}

const withShapes = (shapes: readonly Shape[]) => shapes;
const twoWorker = SHAPES[0]!;
const mobileOnly = SHAPES[1]!;

describe('T1: uncoveredCells', () => {
  it('the gate shapes render every component carrying an ESLint config and every lintable cell', async () => {
    expect(await uncoveredCells(TEMPLATES, SHAPES)).toEqual([]);
  });

  it('the only cell left out is the worker bound to two or more D1s, citing gco-devkit#251', () => {
    expect(Object.keys(EXCLUDED_CELLS)).toEqual(['worker bound to two or more D1s']);
    expect(EXCLUDED_CELLS['worker bound to two or more D1s']).toContain('galanov-and-co/gco-devkit#251');
  });

  it('names a component with an ESLint config that no shape renders', async () => {
    const noMobile = withShapes([
      { ...twoWorker, components: { ...twoWorker.components, mobile: [] } },
      { ...mobileOnly, components: { mobile: [] } },
    ]);
    expect(await uncoveredCells(TEMPLATES, noMobile)).toEqual(
      expect.arrayContaining(['components/mobile/eslint.config.mjs.eta: no shape renders mobile']),
    );
  });

  it('names the D1-bound worker cell when no worker is bound', async () => {
    const unbound = withShapes([{ ...twoWorker, bindings: {} }, mobileOnly]);
    expect(await uncoveredCells(TEMPLATES, unbound)).toEqual(['worker bound to one D1: no shape renders it']);
  });

  it('names the unbound worker cell when every worker is bound', async () => {
    const allBound = withShapes([{ ...twoWorker, bindings: { api: ['main'], edge: ['audit'] } }, mobileOnly]);
    expect(await uncoveredCells(TEMPLATES, allBound)).toEqual(['worker with no D1 binding: no shape renders it']);
  });

  it('names the mobile no-API and the no-HTTP e2e cells without the mobile-only shape', async () => {
    expect(await uncoveredCells(TEMPLATES, [twoWorker])).toEqual([
      'mobile with no API: no shape renders it',
      'e2e with no HTTP component: no shape renders it',
    ]);
  });

  it('names an extra component carrying an ESLint config', async () => {
    const tree = await tempDir();
    for (const rel of [
      'components/website/eslint.config.js',
      'components/worker/eslint.config.js.eta',
      'components/mobile/eslint.config.mjs.eta',
      'components/durable-object/eslint.config.js',
      'root/e2e/eslint.config.js',
    ]) {
      await mkdir(path.dirname(path.join(tree, rel)), { recursive: true });
      await writeFile(path.join(tree, rel), '');
    }
    expect(await uncoveredCells(tree, SHAPES)).toEqual([
      'components/durable-object/eslint.config.js: no shape renders durable-object',
    ]);
  });

  it('names a config outside every component, so a future one under databases/ is caught', async () => {
    const tree = await tempDir();
    await mkdir(path.join(tree, 'databases/d1/public'), { recursive: true });
    await writeFile(path.join(tree, 'databases/d1/public/eslint.config.js'), '');
    expect(await uncoveredCells(tree, SHAPES)).toEqual([
      'databases/d1/public/eslint.config.js: no shape renders it',
    ]);
  });
});

describe('T2: lintWorkspaces and requireExpectedWorkspaces', () => {
  async function fixtureProject(): Promise<string> {
    const root = await tempDir();
    await writeJson(path.join(root, 'package.json'), { name: 'app', scripts: {} });
    await workspace(root, 'website/main');
    await workspace(root, 'edge/workers/api');
    await workspace(root, 'edge/workers/edge');
    await workspace(root, 'mobile/app', 'eslint.config.mjs');
    await workspace(root, 'e2e');
    // No ESLint config: not a lint workspace.
    await writeJson(path.join(root, 'edge/d1/main/public/package.json'), { name: 'public' });
    // Never walked.
    await workspace(root, 'node_modules/some-dep');
    await workspace(root, 'website/main/node_modules/other-dep');
    return root;
  }

  it('lists every workspace carrying an ESLint config, sorted', async () => {
    expect(await lintWorkspaces(await fixtureProject())).toEqual([
      'e2e',
      'edge/workers/api',
      'edge/workers/edge',
      'mobile/app',
      'website/main',
    ]);
  });

  it('refuses a workspace carrying an ESLint config and no lint:code', async () => {
    const root = await fixtureProject();
    await workspace(root, 'packages/openapi', 'eslint.config.js', false);
    await expect(lintWorkspaces(root)).rejects.toThrow(/packages\/openapi.*no lint:code/);
  });

  it("accepts each shape's expected workspaces and refuses an empty list or a missing one", async () => {
    const found = await lintWorkspaces(await fixtureProject());
    expect(() => {
      requireExpectedWorkspaces(twoWorker, found);
    }).not.toThrow();
    expect(() => {
      requireExpectedWorkspaces(mobileOnly, ['e2e', 'mobile/app']);
    }).not.toThrow();
    expect(() => {
      requireExpectedWorkspaces(mobileOnly, []);
    }).toThrow(/no workspace/);
    expect(() => {
      requireExpectedWorkspaces(twoWorker, found.filter((w) => w !== 'edge/workers/edge'));
    }).toThrow(/edge\/workers\/edge/);
  });
});

/**
 * Every command goes through the injected runner, so its cwd and environment are seen here. The one exception:
 * the release-age lookups (`pnpm config get` and `pnpm view`, `nodeReleaseAgeDeps`) run their own pnpm, and are
 * handed the same environment as the install they serve, not the runner.
 */
describe('T3: lintTemplates', () => {
  interface Harness {
    readonly calls: Command[];
    /** The environment each release-age lookup set was handed. */
    readonly lookupEnvs: NodeJS.ProcessEnv[];
    readonly logs: string[];
    readonly deps: GateDeps;
  }

  /**
   * Injected deps against fixture projects. `createProject` writes each shape's workspaces, and a root
   * `openapi:codegen` when the shape has a worker; `fail` makes the matching command exit 1 or the named step throw;
   * `omit` (`<shape>/<workspace>`) is a workspace the render leaves out.
   */
  function harness(options: { base: string; env?: NodeJS.ProcessEnv; fail?: string; omit?: string }): Harness {
    const calls: Command[] = [];
    const lookupEnvs: NodeJS.ProcessEnv[] = [];
    const logs: string[] = [];
    const bound = new Map<string, Record<string, string[]>>();
    const deps: GateDeps = {
      env: options.env ?? {},
      pid: 4242,
      devkitRoot: '/devkit',
      suiteBase: () => ({ dir: options.base, relocated: false }),
      createProject: async (create) => {
        if (options.fail === 'createProject') throw new Error('render broke');
        const root = create.targetDir;
        const workers = create.components.worker ?? [];
        await writeJson(path.join(root, 'package.json'), {
          name: create.projectName,
          scripts: workers.length > 0 ? { 'openapi:codegen': 'pnpm exec openapi-codegen' } : {},
        });
        const write = async (rel: string, config?: string) => {
          if (`${path.basename(root)}/${rel}` !== options.omit) await workspace(root, rel, config);
        };
        for (const name of create.components.website ?? []) await write(`website/${name}`);
        for (const name of workers) await write(`edge/workers/${name}`);
        for (const name of create.components.mobile ?? []) await write(`mobile/${name}`, 'eslint.config.mjs');
        await write('e2e');
        bound.set(root, {});
        return { unboundComponents: [], openapiCodegenPending: false };
      },
      addBinding: async (component, database, { projectRoot }) => {
        if (options.fail === 'addBinding') throw new Error('binding broke');
        const current = bound.get(projectRoot) ?? {};
        current[component] = [...(current[component] ?? []), database];
        bound.set(projectRoot, current);
        await Promise.resolve();
      },
      readBindings: async (projectRoot) => {
        await Promise.resolve();
        return bound.get(projectRoot) ?? {};
      },
      useLocalDeps: async () => {
        if (options.fail === 'useLocalDeps') throw new Error('link broke');
        await Promise.resolve();
      },
      run: async (command): Promise<CommandResult> => {
        calls.push(command);
        await Promise.resolve();
        const line = `pnpm ${command.args.join(' ')}`;
        const failing = options.fail !== undefined && line.startsWith(options.fail.split('@')[0]!) &&
          (!options.fail.includes('@') || command.cwd.endsWith(options.fail.split('@')[1]!));
        return {
          exitCode: failing ? 1 : 0,
          output: line.includes('--frozen-lockfile')
            ? 'Progress: resolved 10, reused 10, downloaded 0, added 10, done\n'
            : line === 'pnpm store path'
              ? '/store/v11\n'
              : `${line} output\n`,
        };
      },
      releaseAgeDeps: ({ env }) => {
        lookupEnvs.push(env);
        return {
          gateMinutes: () => Promise.resolve(10_080),
          publishedAt: () => Promise.reject(new Error('no lookup in this test')),
          now: () => new Date(),
          sleep: () => Promise.resolve(),
          log: (line) => logs.push(line),
        };
      },
      log: (line) => logs.push(line),
    };
    return { calls, lookupEnvs, logs, deps };
  }

  const relCalls = (calls: Command[], dir: string) =>
    calls.map((c) => `${path.relative(dir, c.cwd)}: pnpm ${c.args.join(' ')}`);

  it('runs every command in the gate directory, outside any repository, in order, and removes the directory', async () => {
    const base = await tempDir();
    const inherited: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      GIT_DIR: '/enclosing/.git',
      GIT_WORK_TREE: '/enclosing',
      GIT_COMMON_DIR: '/enclosing/.git',
      GIT_INDEX_FILE: '/enclosing/.git/index',
    };
    const { calls, lookupEnvs, deps } = harness({ base, env: inherited });
    expect(await lintTemplates(deps)).toBe(0);

    const gateDirs = new Set(calls.map((c) => c.cwd.split(path.sep).slice(0, base.split(path.sep).length + 1).join(path.sep)));
    expect(gateDirs.size).toBe(1);
    const gateDir = [...gateDirs][0]!;
    expect(path.dirname(gateDir)).toBe(base);
    expect(path.basename(gateDir)).toMatch(/^cga-template-lint-4242-[A-Za-z0-9]{6}$/);

    for (const call of calls) {
      expect(call.cwd.startsWith(`${gateDir}${path.sep}`)).toBe(true);
      expect(call.env['GIT_CEILING_DIRECTORIES']?.split(path.delimiter)[0]).toBe(gateDir);
      for (const name of INHERITED_GIT_VARIABLES) expect(call.env[name], name).toBeUndefined();
      expect(call.env['PATH']).toBe('/usr/bin');
    }

    // The release-age lookups, outside the runner, get the lockfile install's environment: one set per project.
    const lockfileEnvs = calls.filter((c) => c.args.includes('--lockfile-only')).map((c) => c.env);
    expect(lookupEnvs).toEqual(lockfileEnvs);
    expect(lookupEnvs).toHaveLength(2);

    // The store each frozen install used, read right after it in the same directory and environment.
    const frozen = calls.filter((c) => c.args.includes('--frozen-lockfile'));
    const storePath = calls.filter((c) => c.args.join(' ') === 'store path');
    expect(storePath).toHaveLength(2);
    storePath.forEach((call, n) => {
      expect(calls.indexOf(call)).toBe(calls.indexOf(frozen[n]!) + 1);
      expect(call.cwd).toBe(frozen[n]!.cwd);
      expect(call.env).toEqual(frozen[n]!.env);
    });

    const lint = 'pnpm run lint:code';
    expect(relCalls(calls, gateDir)).toEqual([
      'two-worker: pnpm install --lockfile-only --ignore-scripts --reporter=append-only',
      'two-worker: pnpm install --frozen-lockfile --reporter=append-only',
      'two-worker: pnpm store path',
      'two-worker: pnpm run openapi:codegen',
      `two-worker/e2e: ${lint}`,
      `two-worker/edge/workers/api: ${lint}`,
      `two-worker/edge/workers/edge: ${lint}`,
      `two-worker/mobile/app: ${lint}`,
      `two-worker/website/main: ${lint}`,
      'mobile-only: pnpm install --lockfile-only --ignore-scripts --reporter=append-only',
      'mobile-only: pnpm install --frozen-lockfile --reporter=append-only',
      'mobile-only: pnpm store path',
      `mobile-only/e2e: ${lint}`,
      `mobile-only/mobile/app: ${lint}`,
    ]);
    expect(await exists(gateDir)).toBe(false);
  });

  it('with RUNNER_TEMP set, runs du on the store around the installs and on the gate directory, through the runner', async () => {
    const runnerTemp = await tempDir();
    const { calls, logs, deps } = harness({ base: await tempDir(), env: { RUNNER_TEMP: runnerTemp } });
    expect(await lintTemplates(deps)).toBe(0);
    const gateDir = path.dirname(calls[0]!.cwd);
    const lint = 'pnpm run lint:code';
    const store = '/actions-runner/_work/.pnpm-store';
    expect(relCalls(calls, gateDir)).toEqual([
      'two-worker: pnpm install --lockfile-only --ignore-scripts --reporter=append-only',
      `two-worker: pnpm exec du -sk ${store}`,
      'two-worker: pnpm install --frozen-lockfile --reporter=append-only',
      'two-worker: pnpm store path',
      'two-worker: pnpm run openapi:codegen',
      `two-worker/e2e: ${lint}`,
      `two-worker/edge/workers/api: ${lint}`,
      `two-worker/edge/workers/edge: ${lint}`,
      `two-worker/mobile/app: ${lint}`,
      `two-worker/website/main: ${lint}`,
      'mobile-only: pnpm install --lockfile-only --ignore-scripts --reporter=append-only',
      'mobile-only: pnpm install --frozen-lockfile --reporter=append-only',
      `mobile-only: pnpm exec du -sk ${store}`,
      'mobile-only: pnpm store path',
      `mobile-only/e2e: ${lint}`,
      `mobile-only/mobile/app: ${lint}`,
      `mobile-only: pnpm exec du -sk ${gateDir}`,
    ]);
    expect(logs.filter((l) => l.startsWith('lint:templates: du '))).toEqual([
      `lint:templates: du store before two-worker install: pnpm exec du -sk ${store} output`,
      `lint:templates: du store after mobile-only install: pnpm exec du -sk ${store} output`,
      `lint:templates: du gate directory: pnpm exec du -sk ${gateDir} output`,
    ]);
    expect(await exists(gateDir)).toBe(false);
  });

  it('with RUNNER_TEMP set, logs a failing du and still passes', async () => {
    const runnerTemp = await tempDir();
    const { logs, deps } = harness({ base: await tempDir(), env: { RUNNER_TEMP: runnerTemp }, fail: 'pnpm exec du' });
    expect(await lintTemplates(deps)).toBe(0);
    const du = logs.filter((l) => l.startsWith('lint:templates: du '));
    expect(du).toHaveLength(3);
    for (const line of du) expect(line).toMatch(/: du exited with code 1: pnpm exec du -sk \S+ output$/);
  });

  it("logs the store each frozen install used and the install's final progress line", async () => {
    const { logs, deps } = harness({ base: await tempDir() });
    expect(await lintTemplates(deps)).toBe(0);
    for (const shape of ['two-worker', 'mobile-only']) {
      const at = logs.indexOf(`lint:templates: ${shape}: pnpm store path (project root)`);
      expect(at, shape).toBeGreaterThanOrEqual(0);
      expect(logs[at + 1]).toBe('/store/v11');
    }
    expect(logs.filter((l) => /Progress: resolved .* done/.test(l))).toHaveLength(2);
  });

  it('roots the gate directory under RUNNER_TEMP when it is set', async () => {
    const base = await tempDir();
    const runnerTemp = await tempDir();
    const { calls, deps } = harness({ base, env: { RUNNER_TEMP: runnerTemp } });
    expect(await lintTemplates(deps)).toBe(0);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.cwd.startsWith(`${runnerTemp}${path.sep}cga-template-lint-`)).toBe(true);
    expect(await readdir(base)).toEqual([]);
  });

  for (const [fail, named] of [
    ['pnpm install --lockfile-only', 'pnpm install --lockfile-only --ignore-scripts'],
    ['pnpm install --frozen-lockfile', 'pnpm install --frozen-lockfile'],
    ['pnpm run openapi:codegen', 'pnpm run openapi:codegen'],
    ['pnpm run lint:code@edge/workers/edge', 'edge/workers/edge: pnpm run lint:code'],
    ['createProject', 'createProject'],
    ['addBinding', 'addBinding'],
    ['useLocalDeps', 'useLocalDeps'],
    ['pnpm store path', 'pnpm store path'],
  ] as const) {
    it(`fails naming ${named}, and keeps its directory, when ${fail} fails`, async () => {
      const base = await tempDir();
      const { logs, deps } = harness({ base, fail });
      expect(await lintTemplates(deps)).toBe(1);
      const failure = logs.join('\n');
      expect(failure).toContain(named);
      const kept = await readdir(base);
      expect(kept).toHaveLength(1);
      expect(failure).toContain(path.join(base, kept[0]!));
    });
  }

  for (const omit of ['two-worker/edge/workers/edge', 'mobile-only/mobile/app']) {
    it(`fails naming ${omit}, and keeps its directory, when the render leaves it out`, async () => {
      const base = await tempDir();
      const { calls, logs, deps } = harness({ base, omit });
      expect(await lintTemplates(deps)).toBe(1);
      const failure = logs.join('\n');
      expect(failure).toContain(omit.slice(omit.indexOf('/') + 1));
      expect(failure).toMatch(/expected lint workspaces missing/);
      const kept = await readdir(base);
      expect(kept).toHaveLength(1);
      expect(failure).toContain(path.join(base, kept[0]!));
      // No lint ran in the project missing a workspace.
      const project = path.join(base, kept[0]!, omit.slice(0, omit.indexOf('/')));
      expect(calls.filter((c) => c.cwd.startsWith(project) && c.args.join(' ') === 'run lint:code')).toEqual([]);
    });
  }

  it('fails when the bindings after render are not the shape the cells assume', async () => {
    const base = await tempDir();
    const { logs, deps } = harness({ base });
    const wrong: GateDeps = { ...deps, readBindings: () => Promise.resolve({ api: ['main'], edge: ['audit'] }) };
    expect(await lintTemplates(wrong)).toBe(1);
    expect(logs.join('\n')).toMatch(/bindings/);
  });

  it('runs a lint in every workspace even when one fails, and fails on it', async () => {
    const base = await tempDir();
    const { calls, deps } = harness({ base, fail: 'pnpm run lint:code@e2e' });
    expect(await lintTemplates(deps)).toBe(1);
    // The first scaffold's five lints all ran; the second scaffold did not start.
    expect(calls.filter((c) => c.args.join(' ') === 'run lint:code')).toHaveLength(5);
  });
});
