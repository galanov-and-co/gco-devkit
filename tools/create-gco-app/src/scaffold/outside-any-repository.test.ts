import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyRunEnvironment,
  noRepositoryAbove,
  outsideAnyRepository,
  INHERITED_GIT_VARIABLES,
  shellLine,
} from './outside-any-repository.js';

const execFileAsync = promisify(execFile);

/** This process's environment without the git variables the guard handles (`INHERITED_GIT_VARIABLES`). */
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

  describe('config passed by `git -c` or GIT_CONFIG_COUNT', () => {
    // Every value git sees for `key`, the machine's own config files aside.
    const config = (cwd: string, env: NodeJS.ProcessEnv, key: string) =>
      execFileAsync('git', ['config', '--get-all', key], {
        cwd,
        env: { ...env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
      }).then(
        ({ stdout }) => stdout.replace(/\n$/, ''),
        () => undefined,
      );
    const forms = {
      GIT_CONFIG_PARAMETERS: (entries: [string, string][]) => ({
        GIT_CONFIG_PARAMETERS: entries.map(([k, v]) => `'${k}'='${v.replaceAll("'", `'\\''`)}'`).join(' '),
      }),
      GIT_CONFIG_COUNT: (entries: [string, string][]) => ({
        GIT_CONFIG_COUNT: String(entries.length),
        ...Object.fromEntries(
          entries.flatMap(([k, v], n) => [
            [`GIT_CONFIG_KEY_${n}`, k],
            [`GIT_CONFIG_VALUE_${n}`, v],
          ]),
        ),
      }),
    };

    for (const [form, variables] of Object.entries(forms)) {
      it(`drops core.hooksPath, whatever its case, and passes the rest on (${form})`, async () => {
        const { repo } = await treeInRepository();
        const inherited = {
          ...cleanEnv(),
          ...variables([
            ['CORE.HooksPath', '/elsewhere/hooks'],
            ['user.name', "O'Brien  Two"],
            ['user.email', 'obrien@example.invalid'],
            ['alias.multi', 'line one\nline two'],
          ]),
        };
        expect(await config(repo, inherited, 'core.hooksPath')).toBe('/elsewhere/hooks');

        const env = applyRunEnvironment(outsideAnyRepository(repo, inherited), inherited);
        expect(env['GIT_CONFIG_PARAMETERS']).toBeUndefined();
        expect(await config(repo, env, 'core.hooksPath')).toBeUndefined();
        expect(await config(repo, env, 'user.name')).toBe("O'Brien  Two");
        expect(await config(repo, env, 'user.email')).toBe('obrien@example.invalid');
        expect(await config(repo, env, 'alias.multi')).toBe('line one\nline two');
      });
    }

    it('drops a core.hooksPath an included file sets, and keeps the rest of that file', async () => {
      const { repo } = await treeInRepository();
      const included = path.join(repo, 'included.gitconfig');
      await writeFile(included, '[core]\n\thooksPath = /elsewhere/hooks\n[user]\n\tname = Included\n');
      const inherited = { ...cleanEnv(), GIT_CONFIG_PARAMETERS: `'include.path'='${included}'` };
      expect(await config(repo, inherited, 'core.hooksPath')).toBe('/elsewhere/hooks');

      const env = applyRunEnvironment(outsideAnyRepository(repo, inherited), inherited);
      expect(await config(repo, env, 'core.hooksPath')).toBeUndefined();
      expect(await config(repo, env, 'user.name')).toBe('Included');
    });

    // git evaluates an `includeIf` where it reads the config. The scaffold's own git, in the scaffold, matches a
    // `gitdir:` naming it; a read anywhere else does not see the included file, so only dropping the key stops it.
    it('drops an includeIf whose included file sets core.hooksPath where the scaffold reads it', async () => {
      const { repo, tree } = await treeInRepository();
      await execFileAsync('git', ['init', '-q'], { cwd: tree, env: cleanEnv() });
      const included = path.join(repo, 'included.gitconfig');
      await writeFile(included, '[core]\n\thooksPath = /elsewhere/hooks\n');
      const inherited = {
        ...cleanEnv(),
        GIT_CONFIG_PARAMETERS: `'includeIf.gitdir:${await realpath(tree)}/.path'='${included}'`,
      };
      expect(await config(tree, inherited, 'core.hooksPath')).toBe('/elsewhere/hooks');

      const env = applyRunEnvironment(outsideAnyRepository(tree, inherited), inherited);
      expect(await config(tree, env, 'core.hooksPath')).toBeUndefined();
    });

    // What the guard reads is the passed config alone: an enclosing repository's own config, readable or not, has no
    // part in it.
    it(`passes config on when the enclosing repository's own config cannot be read`, async () => {
      const { repo, tree } = await treeInRepository();
      await execFileAsync('git', ['init', '-q'], { cwd: tree, env: cleanEnv() });
      await writeFile(path.join(repo, '.git', 'config'), '[core\n broken\n');
      const inherited = { ...cleanEnv(), GIT_CONFIG_PARAMETERS: "'user.name'='Passed On'" };

      const env = applyRunEnvironment(outsideAnyRepository(tree, inherited), inherited);
      expect(await config(tree, env, 'user.name')).toBe('Passed On');
    });

    // Fail closed: passed config git cannot read is not passed on at all, so no hooks path in it gets through.
    for (const [form, variables] of Object.entries({
      GIT_CONFIG_PARAMETERS: { GIT_CONFIG_PARAMETERS: "'core.hookspath'='/elsewhere/hooks' 'unterminated" },
      GIT_CONFIG_COUNT: {
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'core.hooksPath',
        GIT_CONFIG_VALUE_0: '/elsewhere/hooks',
      },
    })) {
      it(`removes passed config git cannot read (${form})`, async () => {
        const { tree } = await treeInRepository();
        await execFileAsync('git', ['init', '-q'], { cwd: tree, env: cleanEnv() });
        const inherited = { ...cleanEnv(), ...variables };

        const env = applyRunEnvironment(outsideAnyRepository(tree, inherited), inherited);
        expect(env['GIT_CONFIG_PARAMETERS']).toBeUndefined();
        expect(env['GIT_CONFIG_COUNT']).toBeUndefined();
        expect(await config(tree, env, 'core.hooksPath')).toBeUndefined();
      });
    }

    // The read makes its directory under `$TMPDIR`. One that cannot be made is a read that failed: nothing passed on.
    it('removes passed config when no directory for the read can be made', async () => {
      const { repo, tree } = await treeInRepository();
      const inherited = { ...cleanEnv(), GIT_CONFIG_PARAMETERS: "'core.hookspath'='/elsewhere/hooks'" };
      vi.stubEnv('TMPDIR', path.join(repo, 'missing'));
      let environment;
      try {
        environment = outsideAnyRepository(tree, inherited);
      } finally {
        vi.unstubAllEnvs();
      }
      const env = applyRunEnvironment(environment, inherited);
      expect(env['GIT_CONFIG_PARAMETERS']).toBeUndefined();
      expect(env['GIT_CONFIG_COUNT']).toBeUndefined();
    });

    // `$TMPDIR` may sit inside a checkout; the ceiling keeps the read from finding it, so that checkout's config,
    // readable or not, has no part in it.
    it('passes config on when $TMPDIR sits in a repository whose config cannot be read', async () => {
      const { repo, tree } = await treeInRepository();
      await execFileAsync('git', ['init', '-q'], { cwd: tree, env: cleanEnv() });
      await writeFile(path.join(repo, '.git', 'config'), '[core\n broken\n');
      const inside = path.join(repo, 'tmp');
      await mkdir(inside);
      const inherited = { ...cleanEnv(), GIT_CONFIG_PARAMETERS: "'user.name'='Passed On'" };
      vi.stubEnv('TMPDIR', inside);
      let environment;
      try {
        environment = outsideAnyRepository(tree, inherited);
      } finally {
        vi.unstubAllEnvs();
      }
      expect(await config(tree, applyRunEnvironment(environment, inherited), 'user.name')).toBe('Passed On');
    });

    it('sets nothing but the ceiling when no config is passed', async () => {
      const { tree } = await treeInRepository();
      expect(Object.keys(outsideAnyRepository(tree, cleanEnv()).set)).toEqual(['GIT_CEILING_DIRECTORIES']);
    });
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

  // The line is typed later, in a shell of its own, and the install it runs needs none of the config passed to this
  // process; printed, a value such as an `http.extraheader` token would sit in the terminal.
  it('prints none of the config passed to this process', async () => {
    const { tree } = await treeInRepository();
    const inherited = {
      ...cleanEnv(),
      GIT_CONFIG_PARAMETERS: "'http.extraheader'='AUTHORIZATION: bearer passed-secret' 'user.name'='Passed On'",
    };
    expect(outsideAnyRepository(tree, inherited).set['GIT_CONFIG_COUNT']).toBe('2');

    expect(shellLine(outsideAnyRepository(tree, inherited), 'pnpm install')).toBe(
      shellLine(outsideAnyRepository(tree, cleanEnv()), 'pnpm install'),
    );
  });

  it('quotes a value the shell would split', () => {
    expect(shellLine(noRepositoryAbove("/a b/it's", {}), 'pnpm install')).toBe(
      'env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_INDEX_FILE -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT ' +
        "GIT_CEILING_DIRECTORIES='/a b/it'\\''s' " +
        'pnpm install',
    );
  });
});
