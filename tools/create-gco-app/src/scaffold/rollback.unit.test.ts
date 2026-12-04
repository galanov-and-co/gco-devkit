import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { snapshotTree, withRollback } from './rollback.js';

/** `withRollback` puts a project back as it was when the write it wraps throws. */
describe('withRollback', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'cga-rollback-'));
    await mkdir(path.join(root, 'x', 'src'), { recursive: true });
    await writeFile(path.join(root, 'x', 'src', 'a.ts'), 'export const a = 1;\n');
    await mkdir(path.join(root, 'web', 'dist', 'assets'), { recursive: true });
    await writeFile(path.join(root, 'web', 'dist', 'assets', 'app.js'), 'built\n');
    await writeFile(path.join(root, 'config.json'), '{}\n');
    await writeFile(path.join(root, 'one.txt'), 'one\n');
    await writeFile(path.join(root, 'two.txt'), 'two\n');
    await symlink('one.txt', path.join(root, 'current'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Every path under `root`, read apart from `rollback.ts`'s own walk: a file's content, a link's target, `dir`. */
  const treeOf = async (): Promise<Record<string, string>> => {
    const tree: Record<string, string> = {};
    const into = async (rel: string): Promise<void> => {
      for (const entry of await readdir(path.join(root, rel), { withFileTypes: true })) {
        const child = path.join(rel, entry.name);
        const at = path.join(root, child);
        if (entry.isSymbolicLink()) tree[child] = `link ${await readlink(at)}`;
        else if (entry.isDirectory()) {
          tree[child] = 'dir';
          await into(child);
        } else tree[child] = `file ${await readFile(at, 'utf-8')}`;
      }
    };
    await into('');
    return tree;
  };

  const refused = (): never => {
    throw new Error('refused');
  };

  it.each([
    [
      'an edit to an existing file under src/',
      async () => writeFile(path.join(root, 'x', 'src', 'a.ts'), 'export const a = 2;\n'),
    ],
    [
      'a removed directory with the files in it',
      async () => rm(path.join(root, 'web', 'dist'), { recursive: true }),
    ],
    [
      'a file swapped for a directory',
      async () => {
        await rm(path.join(root, 'config.json'));
        await mkdir(path.join(root, 'config.json'));
        await writeFile(path.join(root, 'config.json', 'inner'), 'x\n');
      },
    ],
    [
      'a directory swapped for a file',
      async () => {
        await rm(path.join(root, 'x'), { recursive: true });
        await writeFile(path.join(root, 'x'), 'not a directory\n');
      },
    ],
    [
      'a retargeted link',
      async () => {
        await rm(path.join(root, 'current'));
        await symlink('two.txt', path.join(root, 'current'));
      },
    ],
    [
      'a link swapped for a file',
      async () => {
        await rm(path.join(root, 'current'));
        await writeFile(path.join(root, 'current'), 'a file now\n');
      },
    ],
  ])('puts back %s', async (_, change) => {
    const before = await treeOf();

    await expect(
      withRollback(root, async () => {
        await change();
        await writeFile(path.join(root, 'added.txt'), 'new\n');
        refused();
      }),
    ).rejects.toThrow(/^refused$/);

    expect(await treeOf()).toEqual(before);
    expect(await readlink(path.join(root, 'current'))).toBe('one.txt');
  });

  // When the project is a git repository's top directory, the snapshot holds no file git ignores, such as a product's
  // large build output or assets.
  it('reads no ignored file in a git work tree, and still puts back every file git does not ignore', async () => {
    await writeFile(path.join(root, '.gitignore'), 'dist/\n*.bin\n');
    await writeFile(path.join(root, 'assets.bin'), Buffer.alloc(8 * 1024 * 1024, 1));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.gitignore', 'config.json', 'one.txt', path.join('x', 'src', 'a.ts')], { cwd: root });
    const outsideGit = ([rel]: [string, string]): boolean => rel !== '.git' && !rel.startsWith(`.git${path.sep}`);
    const before = Object.fromEntries(Object.entries(await treeOf()).filter(outsideGit));

    // A hook's `GIT_DIR` names another repository; the snapshot still lists `root`'s own.
    const hookGitDir = process.env['GIT_DIR'];
    process.env['GIT_DIR'] = path.join(root, 'no-repository-here');
    const snapshot = await snapshotTree(root).finally(() => {
      if (hookGitDir === undefined) delete process.env['GIT_DIR'];
      else process.env['GIT_DIR'] = hookGitDir;
    });
    expect([...snapshot.files.keys()].sort()).toEqual(
      ['.gitignore', 'config.json', 'one.txt', 'two.txt', path.join('x', 'src', 'a.ts')].sort(),
    );

    await expect(
      withRollback(root, async () => {
        await writeFile(path.join(root, 'x', 'src', 'a.ts'), 'export const a = 2;\n');
        await rm(path.join(root, 'two.txt'));
        await rm(path.join(root, 'current'));
        await writeFile(path.join(root, '.gitignore'), 'dist/\n*.bin\n*.txt\n');
        await mkdir(path.join(root, 'new', 'dist'), { recursive: true });
        await writeFile(path.join(root, 'new', 'index.ts'), 'export {};\n');
        await writeFile(path.join(root, 'new', 'dist', 'index.js'), 'built\n');
        await writeFile(path.join(root, 'extra.bin'), 'ignored\n');
        await writeFile(path.join(root, 'added.txt'), 'new\n');
        refused();
      }),
    ).rejects.toThrow(/^refused$/);

    expect(Object.fromEntries(Object.entries(await treeOf()).filter(outsideGit))).toEqual(before);
  });

  // A project with no `.git` of its own, inside a repository that ignores it: git lists none of its files.
  it('reads every file of a project inside a repository that ignores it, and puts them back', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, '.gitignore'), 'proj/\n');
    const project = path.join(root, 'proj');
    await mkdir(path.join(project, 'web'), { recursive: true });
    await writeFile(path.join(project, 'package.json'), '{"v":1}\n');

    await expect(
      withRollback(project, async () => {
        await writeFile(path.join(project, 'package.json'), '{"v":2}\n');
        refused();
      }),
    ).rejects.toThrow(/^refused$/);

    expect(await readFile(path.join(project, 'package.json'), 'utf-8')).toBe('{"v":1}\n');
  });

  it("returns the write's result and leaves its writes when it does not throw", async () => {
    const result = await withRollback(root, async () => {
      await writeFile(path.join(root, 'added.txt'), 'new\n');
      return 'done';
    });

    expect(result).toBe('done');
    expect(await readFile(path.join(root, 'added.txt'), 'utf-8')).toBe('new\n');
  });

  // The write removes the project's root, so the restore cannot read it.
  it("keeps the refusal's error when the restore fails too, naming the failure", async () => {
    const error = await withRollback(root, async () => {
      await rm(root, { recursive: true });
      refused();
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^refused\nPutting back what was written failed too, so .* may still hold/);
    expect((error as Error).cause).toBeInstanceOf(Error);
  });
});
