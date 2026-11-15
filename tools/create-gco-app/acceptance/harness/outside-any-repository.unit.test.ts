/**
 * The acceptance run's guard against gco-devkit#1037: an install in a suite scaffold, which is not a repository,
 * must not reach a repository enclosing `$TMPDIR`.
 *
 * The mechanism is driven with lefthook's own postinstall, as the install in a scaffold copy runs it (an explicit
 * `pnpm install`, or the one pnpm 11 starts before a `pnpm run` in a copy without `node_modules`), from a copy laid
 * out as the suite lays one out: `<root>/<suite root>/<mkdtemp>/<project>`, with `<root>` inside a repository.
 */

import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { INHERITED_GIT_VARIABLES } from '../../src/scaffold/outside-any-repository.js';
import { confineGitBelow } from './outside-any-repository.js';
import { suiteBase } from './suite-base.js';

const execFileAsync = promisify(execFile);
const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');

const lefthookRequire = createRequire(path.join(PACKAGE_ROOT, '..', '..', 'node_modules', 'lefthook', 'package.json'));
const LEFTHOOK_POSTINSTALL = lefthookRequire.resolve('./postinstall.js');

const HOOKS = ['pre-commit', 'commit-msg', 'pre-push'];

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/**
 * This process's environment as a developer machine has it: no git variables, the postinstall enabled. No global
 * or system git config: a `core.hooksPath` there would move where lefthook writes.
 */
function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, LEFTHOOK: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  for (const name of INHERITED_GIT_VARIABLES) delete env[name];
  delete env['GIT_CEILING_DIRECTORIES'];
  return env;
}

/** A repository with sentinel hooks and a lefthook config naming them, holding `root`, and a copy under `root`. */
async function layout(): Promise<{ repo: string; root: string; copy: string }> {
  const repo = await mkdtemp(path.join(tmpdir(), 'cga-confine-'));
  dirs.push(repo);
  await execFileAsync('git', ['init', '-q'], { cwd: repo, env: baseEnv() });
  await writeFile(
    path.join(repo, 'lefthook.yml'),
    HOOKS.map((name) => `${name}:\n  jobs:\n    - run: 'true'\n`).join(''),
  );
  for (const name of HOOKS) {
    await writeFile(path.join(repo, '.git', 'hooks', name), `#!/bin/sh\n# sentinel ${name}\n`, { mode: 0o755 });
  }
  const root = path.join(repo, 'tmp');
  const copy = path.join(root, 'cga-acceptance-x', 'copy-y', 'project');
  await mkdir(copy, { recursive: true });
  return { repo, root, copy };
}

async function hookFiles(repo: string): Promise<Record<string, string>> {
  const dir = path.join(repo, '.git', 'hooks');
  const files: Record<string, string> = {};
  for (const name of (await readdir(dir)).sort()) files[name] = await readFile(path.join(dir, name), 'utf-8');
  return files;
}

function postinstall(copy: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  return execFileAsync(process.execPath, [LEFTHOOK_POSTINSTALL], { cwd: copy, env: { ...env, INIT_CWD: copy } });
}

describe('confineGitBelow — the acceptance run’s guard (gco-devkit#1037)', () => {
  it('without it, the postinstall in a suite copy overwrites the enclosing repository’s hooks', async () => {
    const { repo, copy } = await layout();
    const before = await hookFiles(repo);

    await postinstall(copy, baseEnv());

    // The control: the test can see the defect it guards.
    expect(await hookFiles(repo)).not.toEqual(before);
  });

  it('with it, the same postinstall leaves them unchanged', async () => {
    const { repo, root, copy } = await layout();
    const before = await hookFiles(repo);
    const env = baseEnv();

    confineGitBelow(root, env);
    await postinstall(copy, env);

    expect(await hookFiles(repo)).toEqual(before);
  });

  it('still finds a repository the suite makes below the root', async () => {
    const { root, copy } = await layout();
    const env = baseEnv();
    await execFileAsync('git', ['init', '-q'], { cwd: copy, env });

    confineGitBelow(root, env);
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], { cwd: copy, env });
    expect(stdout.trim().endsWith(path.join('copy-y', 'project'))).toBe(true);
  });

  it('removes GIT_DIR and the rest in place, and is idempotent', async () => {
    const { repo, root } = await layout();
    const env: NodeJS.ProcessEnv = {
      ...baseEnv(),
      GIT_DIR: path.join(repo, '.git'),
      GIT_WORK_TREE: repo,
      GIT_COMMON_DIR: path.join(repo, '.git'),
      GIT_INDEX_FILE: path.join(repo, '.git', 'index'),
    };

    confineGitBelow(root, env);
    const once = env['GIT_CEILING_DIRECTORIES'];
    confineGitBelow(root, env);

    for (const name of INHERITED_GIT_VARIABLES) expect(env[name], name).toBeUndefined();
    expect(env['GIT_CEILING_DIRECTORIES']).toBe(once);
  });
});

describe('the acceptance run, started with git variables exported', () => {
  /**
   * A child vitest that loads the real acceptance config, keeps its pool and setup files, and swaps its global setup
   * and tests for two probes that record what they see: the global setup runs in the process that loaded the config,
   * the test in a forked worker. `GCO_ACCEPTANCE_ALLOW_SKIPS` keeps the config from probing for capabilities. The run
   * is started as from a hook in a linked worktree, with a `git -c` hooks path and identity on top.
   */
  const RECORDED = [
    'GIT_CEILING_DIRECTORIES',
    ...INHERITED_GIT_VARIABLES,
    'GIT_CONFIG_KEY_0',
    'GIT_CONFIG_VALUE_0',
    'GIT_CONFIG_KEY_1',
  ];

  async function runProbes(): Promise<Record<'global' | 'worker', Record<string, string | undefined>>> {
    const dir = await mkdtemp(path.join(tmpdir(), 'cga-confine-run-'));
    dirs.push(dir);
    await symlink(path.join(PACKAGE_ROOT, 'node_modules'), path.join(dir, 'node_modules'));
    const record = (file: string) =>
      `writeFileSync(${JSON.stringify(path.join(dir, file))}, JSON.stringify({ pid: String(process.pid), ` +
      `...Object.fromEntries(${JSON.stringify(RECORDED)}` +
      `.map((name) => [name, process.env[name]])) }));`;
    await writeFile(
      path.join(dir, 'global.probe.mjs'),
      `import { writeFileSync } from 'node:fs';\nexport default function () { ${record('global.json')} }\n`,
    );
    await writeFile(
      path.join(dir, 'env.probe.test.mjs'),
      `import { writeFileSync } from 'node:fs';\nimport { it } from 'vitest';\n` +
        `it('records the worker environment', () => { ${record('worker.json')} });\n`,
    );
    const config = pathToFileURL(path.join(PACKAGE_ROOT, 'vitest.acceptance.config.ts')).href;
    await writeFile(
      path.join(dir, 'probe.config.mts'),
      `import base from ${JSON.stringify(config)};\n` +
        `const t = base.test;\n` +
        `export default { root: ${JSON.stringify(dir)}, test: { environment: t.environment, pool: t.pool, ` +
        `fileParallelism: t.fileParallelism, maxWorkers: t.maxWorkers, ` +
        `setupFiles: t.setupFiles.map((f) => ${JSON.stringify(PACKAGE_ROOT)} + '/' + f), ` +
        `globalSetup: ['./global.probe.mjs'], include: ['*.probe.test.mjs'], reporters: ['default'] } };\n`,
    );

    const env: NodeJS.ProcessEnv = { ...baseEnv(), GCO_ACCEPTANCE_ALLOW_SKIPS: '1' };
    for (const name of Object.keys(env)) if (name.startsWith('VITEST')) delete env[name];
    Object.assign(env, {
      GIT_DIR: '/elsewhere/.git',
      GIT_WORK_TREE: '/elsewhere',
      GIT_COMMON_DIR: '/elsewhere/.git',
      GIT_INDEX_FILE: '/elsewhere/.git/index',
      GIT_CONFIG_PARAMETERS: "'core.hookspath'='/elsewhere/.git/hooks' 'user.name'='Passed On'",
    });
    const vitest = path.join(PACKAGE_ROOT, 'node_modules', 'vitest', 'vitest.mjs');
    // The runner loader resolves the config's `.js` imports to their `.ts` sources, as the acceptance run's own load does.
    await execFileAsync(process.execPath, [vitest, 'run', '--config', 'probe.config.mts', '--configLoader', 'runner'], {
      cwd: dir,
      env,
    });

    const read = async (file: string) =>
      JSON.parse(await readFile(path.join(dir, file), 'utf-8')) as Record<string, string | undefined>;
    return { global: await read('global.json'), worker: await read('worker.json') };
  }

  it('holds the guard in its global setup and in every worker it forks', async () => {
    const seen = await runProbes();
    const ceiling = realpathSync.native(tmpdir());
    // On macOS the scaffolds live in the relocated base (gco-devkit#536), under the home directory.
    const base = suiteBase().dir;

    expect(seen.worker['pid']).not.toBe(seen.global['pid']);
    for (const [where, env] of Object.entries(seen)) {
      expect(env['GIT_CEILING_DIRECTORIES']?.split(path.delimiter) ?? [], where).toContain(ceiling);
      expect(env['GIT_CEILING_DIRECTORIES']?.split(path.delimiter) ?? [], where).toContain(base);
      for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_CONFIG_PARAMETERS']) {
        expect(env[name], `${where} ${name}`).toBeUndefined();
      }
      // The hooks path dropped, the identity passed on.
      expect([env['GIT_CONFIG_COUNT'], env['GIT_CONFIG_KEY_0'], env['GIT_CONFIG_VALUE_0']], where).toEqual([
        '1',
        'user.name',
        'Passed On',
      ]);
      expect(env['GIT_CONFIG_KEY_1'], where).toBeUndefined();
    }
  }, 120_000);
});
