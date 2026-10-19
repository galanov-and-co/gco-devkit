import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { applyRunEnvironment, outsideAnyRepository } from './outside-any-repository.js';

const execFileAsync = promisify(execFile);

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** A repository with an empty `tree` inside it, as a scaffold sits in the umbrella before its `git init`. */
async function treeInRepository(): Promise<{ repo: string; tree: string }> {
  const repo = await mkdtemp(path.join(tmpdir(), 'cga-outside-repo-'));
  dirs.push(repo);
  await execFileAsync('git', ['init', '-q'], { cwd: repo });
  const tree = path.join(repo, 'tree');
  await mkdir(tree);
  return { repo, tree };
}

describe('outsideAnyRepository', () => {
  it('stops git at the tree, so the enclosing repository is not found from it', async () => {
    const { tree } = await treeInRepository();
    // Inherited as it is: the tree is inside the repository.
    await expect(execFileAsync('git', ['rev-parse', '--git-dir'], { cwd: tree })).resolves.toBeDefined();

    const env = applyRunEnvironment(outsideAnyRepository(tree));
    await expect(execFileAsync('git', ['rev-parse', '--git-dir'], { cwd: tree, env })).rejects.toThrow(
      /not a git repository/,
    );
  });

  it('still finds a repository the tree itself is', async () => {
    const { repo } = await treeInRepository();
    const env = applyRunEnvironment(outsideAnyRepository(repo));
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, env });
    expect(stdout.trim()).toBe(await realpath(repo));
  });

  it('removes the variables that name a repository without a walk', async () => {
    const { repo, tree } = await treeInRepository();
    const inherited = { ...process.env, GIT_DIR: path.join(repo, '.git'), GIT_WORK_TREE: repo, GIT_COMMON_DIR: 'x' };
    const env = applyRunEnvironment(outsideAnyRepository(tree, inherited), inherited);

    expect(env['GIT_DIR']).toBeUndefined();
    expect(env['GIT_WORK_TREE']).toBeUndefined();
    expect(env['GIT_COMMON_DIR']).toBeUndefined();
    await expect(execFileAsync('git', ['rev-parse', '--git-dir'], { cwd: tree, env })).rejects.toThrow(
      /not a git repository/,
    );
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
