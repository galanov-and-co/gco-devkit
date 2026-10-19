import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyRunEnvironment,
  noRepositoryAbove,
  outsideAnyRepository,
  INHERITED_GIT_VARIABLES,
  shellLine,
} from './outside-any-repository.js';

const execFileAsync = promisify(execFile);

/** This process's environment without the variables git exports to hooks and `rebase --exec`. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of INHERITED_GIT_VARIABLES) delete env[name];
  delete env['GIT_CEILING_DIRECTORIES'];
  return env;
}

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** A repository with an empty `tree` inside it, as a scaffold sits in the umbrella before its `git init`. */
async function treeInRepository(): Promise<{ repo: string; tree: string }> {
  const repo = await mkdtemp(path.join(tmpdir(), 'cga-outside-repo-'));
  dirs.push(repo);
  await execFileAsync('git', ['init', '-q'], { cwd: repo, env: cleanEnv() });
  const tree = path.join(repo, 'tree');
  await mkdir(tree);
  return { repo, tree };
}

function gitDir(cwd: string, env: NodeJS.ProcessEnv): Promise<{ stdout: string }> {
  return execFileAsync('git', ['rev-parse', '--git-dir'], { cwd, env });
}

/** `p` with its letters' case swapped, when this volume opens that spelling too; otherwise `undefined`. */
function otherCase(p: string): string | undefined {
  const swapped = [...p].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('');
  return swapped !== p && existsSync(swapped) ? swapped : undefined;
}

describe('outsideAnyRepository', () => {
  it('stops git at the tree, so the enclosing repository is not found from it', async () => {
    const { tree } = await treeInRepository();
    // Inherited as it is: the tree is inside the repository.
    await expect(gitDir(tree, cleanEnv())).resolves.toBeDefined();

    const env = applyRunEnvironment(outsideAnyRepository(tree, cleanEnv()), cleanEnv());
    await expect(gitDir(tree, env)).rejects.toThrow(/not a git repository/);
  });

  it('still finds a repository the tree itself is', async () => {
    const { repo } = await treeInRepository();
    const env = applyRunEnvironment(outsideAnyRepository(repo, cleanEnv()), cleanEnv());
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, env });
    expect(stdout.trim()).toBe(await realpath(repo));
  });

  it('removes the variables that name a repository or its index without a walk', async () => {
    const { repo, tree } = await treeInRepository();
    const inherited = {
      ...cleanEnv(),
      GIT_DIR: path.join(repo, '.git'),
      GIT_WORK_TREE: repo,
      GIT_COMMON_DIR: path.join(repo, '.git'),
      GIT_INDEX_FILE: path.join(repo, '.git', 'index'),
    };
    await expect(gitDir(tree, inherited)).resolves.toBeDefined();

    const env = applyRunEnvironment(outsideAnyRepository(tree, inherited), inherited);
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) {
      expect(env[name], name).toBeUndefined();
    }
    await expect(gitDir(tree, env)).rejects.toThrow(/not a git repository/);
  });

  it('removes the variables `git -c` and an environment use to pass config, so no hooksPath gets through', async () => {
    const { repo } = await treeInRepository();
    const hooksPath = (env: NodeJS.ProcessEnv) =>
      execFileAsync('git', ['config', 'core.hooksPath'], { cwd: repo, env }).then(
        ({ stdout }) => stdout.trim(),
        () => undefined,
      );
    for (const inherited of [
      { ...cleanEnv(), GIT_CONFIG_PARAMETERS: "'core.hookspath'='/elsewhere/hooks'" },
      { ...cleanEnv(), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/elsewhere/hooks' },
    ]) {
      expect(await hooksPath(inherited)).toBe('/elsewhere/hooks');
      const env = applyRunEnvironment(outsideAnyRepository(repo, inherited), inherited);
      expect(env['GIT_CONFIG_PARAMETERS']).toBeUndefined();
      expect(env['GIT_CONFIG_COUNT']).toBeUndefined();
      expect(await hooksPath(env)).toBeUndefined();
    }
  });

  // git compares the ceiling with the working directory byte for byte. On a case-insensitive volume a caller's
  // `/users/x` opens `/Users/x`, so a ceiling kept in the caller's case is passed straight by. On a case-sensitive
  // volume no other spelling opens the tree, and the cell checks the tree's own spelling.
  it('spells the ceiling as the filesystem does, whatever case the caller used', async () => {
    const { repo, tree } = await treeInRepository();
    const spelling = otherCase(tree) ?? tree;

    expect(outsideAnyRepository(spelling, {}).set).toEqual({
      GIT_CEILING_DIRECTORIES: realpathSync.native(repo),
    });
    const env = applyRunEnvironment(outsideAnyRepository(spelling, cleanEnv()), cleanEnv());
    await expect(gitDir(tree, env)).rejects.toThrow(/not a git repository/);
  });

  it('puts its ceiling, the real parent of the tree, before an inherited one', async () => {
    const { repo, tree } = await treeInRepository();
    const real = await realpath(repo);

    expect(outsideAnyRepository(tree, {}).set).toEqual({ GIT_CEILING_DIRECTORIES: real });
    expect(outsideAnyRepository(tree, { GIT_CEILING_DIRECTORIES: '' }).set).toEqual({
      GIT_CEILING_DIRECTORIES: real,
    });
    expect(outsideAnyRepository(tree, { GIT_CEILING_DIRECTORIES: '/elsewhere' }).set).toEqual({
      GIT_CEILING_DIRECTORIES: `${real}${path.delimiter}/elsewhere`,
    });
  });
});

describe('shellLine', () => {
  it('runs the command in the environment, for an operator to paste', async () => {
    const { repo, tree } = await treeInRepository();
    const line = shellLine(
      outsideAnyRepository(tree, cleanEnv()),
      'git rev-parse --git-dir',
    );
    const shell = (env: NodeJS.ProcessEnv) => execFileAsync('/bin/sh', ['-c', line], { cwd: tree, env });

    await expect(shell(cleanEnv())).rejects.toThrow(/not a git repository/);
    // An exported GIT_DIR is removed too.
    await expect(shell({ ...cleanEnv(), GIT_DIR: path.join(repo, '.git') })).rejects.toThrow(/not a git repository/);
  });

  it('quotes a value the shell would split', () => {
    expect(shellLine(noRepositoryAbove("/a b/it's", {}), 'pnpm install')).toBe(
      'env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_INDEX_FILE -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT ' +
        "GIT_CEILING_DIRECTORIES='/a b/it'\\''s' " +
        'pnpm install',
    );
  });
});
