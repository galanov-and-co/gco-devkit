/**
 * The acceptance run's guard against gco-devkit#1037: an install in a suite scaffold, which is not a repository,
 * must not reach a repository enclosing `$TMPDIR`.
 *
 * The mechanism is driven with lefthook's own postinstall, as the install in a scaffold copy runs it (an explicit
 * `pnpm install`, or the one pnpm 11 starts before a `pnpm run` in a copy without `node_modules`), from a copy laid
 * out as the suite lays one out: `<root>/<suite root>/<mkdtemp>/<project>`, with `<root>` inside a repository.
 */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { INHERITED_GIT_VARIABLES } from '../../src/scaffold/outside-any-repository.js';
import { confineGitBelow } from './outside-any-repository.js';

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

  // Applied once on the run's own environment, so no call site can miss it.
  it('is applied by the acceptance config and by every worker’s setup file', async () => {
    for (const file of ['vitest.acceptance.config.ts', 'acceptance/harness/setup.ts']) {
      const source = await readFile(path.join(PACKAGE_ROOT, file), 'utf-8');
      expect(source, file).toMatch(/^confineGitBelowTmpdir\(\);$/m);
    }
  });
});
