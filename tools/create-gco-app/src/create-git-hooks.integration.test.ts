/**
 * Step 11 of `createProject`: a fresh scaffold ends with its git hooks installed.
 *
 * The scaffold's `pnpm install` runs lefthook's postinstall, which installs the hooks in the repository it finds from
 * the target, and the install runs before `git init`, with no repository discoverable (gco-devkit#1037). So unless
 * step 11 installs them after the initial commit, the scaffold refuses no commit at all: not an incomplete catalog
 * (`i18n-check`), not a commit to `main`.
 *
 * The registry install is the one thing stood in for. The injected `pnpm` runs, for `install`, lefthook's own
 * postinstall script from this workspace, in the target directory and the environment `createProject` hands it,
 * which is what the real install runs there, and writes a minimal lockfile (`STAND_IN_LOCKFILE`) so step 10.2 pins
 * the released Worker; and for `exec lefthook install`, the same lefthook binary. `git init`, the commit and
 * lefthook's decisions are real.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from './create.js';
import type { CommandOutcome, CommandRunner } from './scaffold/apply-issue-schema.js';
import {
  applyRunEnvironment,
  INHERITED_GIT_VARIABLES,
  type RunEnvironment,
} from './scaffold/outside-any-repository.js';

const execFileAsync = promisify(execFile);

/** lefthook as this workspace installs it: its postinstall script and its binary. */
const lefthookRequire = createRequire(
  path.join(import.meta.dirname, '..', '..', '..', 'node_modules', 'lefthook', 'package.json'),
);
const LEFTHOOK_POSTINSTALL = lefthookRequire.resolve('./postinstall.js');
const LEFTHOOK_BIN = (lefthookRequire('./get-exe.js') as { getExePath: () => string }).getExePath();

// The commit needs an identity, and git must not read this machine's global config: a `core.hooksPath` there would
// move where lefthook writes. `LEFTHOOK` lets the postinstall run where `CI` is set, as on a developer machine. The
// git variables the guard handles (`INHERITED_GIT_VARIABLES`: the repository ones git exports to hooks, `!` aliases
// and `rebase --exec`, and the two that pass config) go, so a `git rebase -x "pnpm test"` cannot point this file's
// own git calls at the repository being rebased.
const GLOBAL_CONFIG = path.join(tmpdir(), `cga-hooks-gitconfig-${process.pid}`);
// From git 2.54 a commit starts a detached `git maintenance run --auto` whose geometric repack writes packs and a
// multi-pack-index into `.git/objects` after the commit has returned, so `afterEach` deleting the tree races it and
// fails with ENOTEMPTY. Every config file this file points GIT_CONFIG_GLOBAL at turns it off, so no git process
// outlives the test.
const NO_AUTO_MAINTENANCE = '[maintenance]\n\tauto = false\n';
const ENV_OVERRIDES: Record<string, string | undefined> = {
  GCO_WIKI_PATH: undefined,
  GIT_CONFIG_GLOBAL: GLOBAL_CONFIG,
  GIT_AUTHOR_NAME: 'create-gco-app tests',
  GIT_AUTHOR_EMAIL: 'tests@example.invalid',
  GIT_COMMITTER_NAME: 'create-gco-app tests',
  GIT_COMMITTER_EMAIL: 'tests@example.invalid',
  LEFTHOOK: '1',
  ...Object.fromEntries(INHERITED_GIT_VARIABLES.map((name) => [name, undefined])),
};
const SAVED_ENV: Record<string, string | undefined> = {};
beforeAll(async () => {
  await writeFile(GLOBAL_CONFIG, NO_AUTO_MAINTENANCE, 'utf-8');
  for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
    SAVED_ENV[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
afterAll(async () => {
  for (const key of Object.keys(ENV_OVERRIDES)) {
    const saved = SAVED_ENV[key];
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
  await rm(GLOBAL_CONFIG, { force: true });
});

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/**
 * The `pnpm` stand-in. `fail` names a command that exits non-zero; `lockfile` is what `install` writes, and `null`
 * writes none.
 */
function pnpmStandIn(
  fail?: string,
  lockfile: string | null = STAND_IN_LOCKFILE,
): {
  run: (targetDir: string, args: string[], environment: RunEnvironment) => Promise<void>;
  calls: string[];
} {
  const calls: string[] = [];
  const run = async (targetDir: string, args: string[], environment: RunEnvironment): Promise<void> => {
    const command = args.join(' ');
    calls.push(command);
    if (command === fail) throw new Error(`pnpm ${command} exited with code 1`);
    if (command === 'install') {
      await execFileAsync(process.execPath, [LEFTHOOK_POSTINSTALL], {
        cwd: targetDir,
        env: { ...applyRunEnvironment(environment), INIT_CWD: targetDir },
      });
      if (lockfile !== null) await writeFile(path.join(targetDir, 'pnpm-lock.yaml'), lockfile, 'utf-8');
    } else if (command === 'exec lefthook install') {
      await execFileAsync(LEFTHOOK_BIN, ['install'], { cwd: targetDir, env: applyRunEnvironment(environment) });
    }
    // `openapi:codegen` writes generated sources this test does not read.
  };
  return { run, calls };
}

/**
 * The lockfile the stand-in install writes, shaped as pnpm 11 writes one: the package manager's own document, then
 * the project's, whose importers include the one package release-please releases here, the `api` Worker.
 */
const STAND_IN_LOCKFILE = `lockfileVersion: '9.0'
---
lockfileVersion: '9.0'

importers:

  .: {}

  edge/workers/api:
    devDependencies:
      wrangler:
        specifier: 'catalog:'
        version: 4.0.0

snapshots:

  wrangler@4.0.0: {}
`;

/** A lockfile `release-deps.mjs` refuses: the Worker's dependency is a `file:` one, whose code no line pins. */
const FILE_DEPENDENCY_LOCKFILE = STAND_IN_LOCKFILE.replace('version: 4.0.0', 'version: file:../wrangler');

const NO_SCHEMA = (): Promise<CommandOutcome> => Promise.resolve({ exitCode: 0, output: '' });

/**
 * Step 12's runner, standing in for what its `pnpm exec issues schema apply` does first in a tree with no
 * `node_modules`: pnpm installs (`verifyDepsBeforeRun`), and the install runs lefthook's postinstall in the
 * environment step 12 hands its runner. `gh auth status` succeeds.
 */
const SCHEMA_INSTALLS: CommandRunner = async (command, args, cwd, environment) => {
  if (command === 'pnpm' && args[0] === 'exec') {
    await execFileAsync(process.execPath, [LEFTHOOK_POSTINSTALL], {
      cwd,
      env: { ...applyRunEnvironment(environment ?? { set: {}, unset: [] }), INIT_CWD: cwd },
    });
  }
  return { exitCode: 0, output: '' };
};

/** Runs `fn` with `variables` exported (`undefined` removes one), and restores them after. */
async function withExported<T>(variables: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(variables).map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(variables)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

async function scaffold(options: {
  install: boolean;
  git: boolean;
  fail?: string;
  lockfile?: string | null;
  parent?: string;
  runIssueSchemaCommand?: CommandRunner;
}) {
  const name = `cga-hooks-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const targetDir = path.join(options.parent ?? tmpdir(), name);
  tempDirs.push(options.parent ?? targetDir);
  const pnpm = pnpmStandIn(options.fail, options.lockfile);
  const result = await createProject({
    projectName: 'hooks-probe',
    org: 'test-org',
    domain: 'hooks-probe.dev',
    targetDir,
    components: { worker: ['api'] },
    databases: {},
    install: options.install,
    git: options.git,
    seedWiki: false,
    runIssueSchemaCommand: options.runIssueSchemaCommand ?? NO_SCHEMA,
    runPnpmCommand: pnpm.run,
  });
  return { targetDir, result, calls: pnpm.calls };
}

/** The hook script git runs for `name`, or undefined when there is none. */
async function hook(targetDir: string, name: string): Promise<string | undefined> {
  const file = path.join(targetDir, '.git', 'hooks', name);
  return existsSync(file) ? readFile(file, 'utf-8') : undefined;
}

async function lastSubject(targetDir: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['log', '-1', '--format=%s'], { cwd: targetDir });
  return stdout.trim();
}

describe('createProject — step 11, the git hooks', () => {
  it('leaves pre-commit and commit-msg running lefthook, after the initial commit', async () => {
    const { targetDir, result, calls } = await scaffold({ install: true, git: true });

    for (const name of ['pre-commit', 'commit-msg']) {
      expect(await hook(targetDir, name), `.git/hooks/${name}`).toMatch(/lefthook/);
    }
    // The install ran outside a repository, so only the step after the commit can have installed them.
    expect(calls).toEqual(['install', 'openapi:codegen', 'exec lefthook install']);
    // The commit the hooks would refuse (it is on `main`) was made before them.
    expect(await lastSubject(targetDir)).toBe('chore: initial scaffold');
    expect(result.gitHooksPending).toBe(false);
    expect(result.releaseDepsPending).toBe(false);
    // Step 10.2 pinned the released Worker from the install's lockfile, before the initial commit took the tree in.
    const { stdout: committed } = await execFileAsync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], {
      cwd: targetDir,
    });
    expect(committed.split('\n')).toContain('edge/workers/api/release-deps.txt');
    expect(await readFile(path.join(targetDir, 'edge/workers/api/release-deps.txt'), 'utf-8')).toMatch(
      /^wrangler@4\.0\.0$/m,
    );
  }, 180_000);

  it('reports a failed hook install instead of aborting the scaffold', async () => {
    const { targetDir, result } = await scaffold({ install: true, git: true, fail: 'exec lefthook install' });

    expect(result.gitHooksPending).toBe(true);
    expect(await hook(targetDir, 'pre-commit')).toBeUndefined();
    expect(await lastSubject(targetDir)).toBe('chore: initial scaffold');
  }, 180_000);

  it('reports release-deps.txt as pending instead of aborting when release-deps.mjs refuses the lockfile', async () => {
    const { targetDir, result } = await scaffold({ install: true, git: true, lockfile: FILE_DEPENDENCY_LOCKFILE });

    expect(result.releaseDepsPending).toBe(true);
    expect(existsSync(path.join(targetDir, 'edge/workers/api/release-deps.txt'))).toBe(false);
    // The steps after it still ran: the initial commit, then the hooks.
    expect(await lastSubject(targetDir)).toBe('chore: initial scaffold');
    expect(await hook(targetDir, 'pre-commit')).toMatch(/lefthook/);
    expect(result.gitHooksPending).toBe(false);
  }, 180_000);

  it('reports release-deps.txt as pending when the install wrote no lockfile: nothing to pin from yet', async () => {
    const { targetDir, result } = await scaffold({ install: true, git: true, lockfile: null });

    expect(existsSync(path.join(targetDir, 'pnpm-lock.yaml'))).toBe(false);
    expect(result.releaseDepsPending).toBe(true);
    expect(existsSync(path.join(targetDir, 'edge/workers/api/release-deps.txt'))).toBe(false);
    expect(await lastSubject(targetDir)).toBe('chore: initial scaffold');
  }, 180_000);

  it('installs no hooks without an install: lefthook is not there yet', async () => {
    const { targetDir, result, calls } = await scaffold({ install: false, git: true });

    expect(calls).toEqual([]);
    expect(await hook(targetDir, 'pre-commit')).toBeUndefined();
    expect(await lastSubject(targetDir)).toBe('chore: initial scaffold');
    expect(result.gitHooksPending).toBe(false);
    // No install wrote a lockfile, so the released Worker's release-deps.txt is reported as still to write.
    expect(result.releaseDepsPending).toBe(true);
    expect(existsSync(path.join(targetDir, 'edge/workers/api/release-deps.txt'))).toBe(false);
  }, 180_000);

  it('installs no hooks without git: there is no repository to hold them', async () => {
    const { targetDir, result, calls } = await scaffold({ install: true, git: false });

    expect(calls).toEqual(['install', 'openapi:codegen']);
    expect(existsSync(path.join(targetDir, '.git'))).toBe(false);
    expect(result.gitHooksPending).toBe(false);
  }, 180_000);
});

describe('createProject — inside another repository (gco-devkit#1037)', () => {
  const HOOKS = ['pre-commit', 'commit-msg', 'pre-push'];

  /** A repository with a lefthook config naming `HOOKS`, and a sentinel script for each. */
  async function enclosingRepository(): Promise<string> {
    const repo = await mkdtemp(path.join(tmpdir(), 'cga-hooks-enclosing-'));
    tempDirs.push(repo);
    await execFileAsync('git', ['init', '-q'], { cwd: repo });
    await writeFile(
      path.join(repo, 'lefthook.yml'),
      HOOKS.map((name) => `${name}:\n  jobs:\n    - run: 'true'\n`).join(''),
    );
    for (const name of HOOKS) {
      await writeFile(path.join(repo, '.git', 'hooks', name), `#!/bin/sh\n# sentinel ${name}\n`, { mode: 0o755 });
    }
    await execFileAsync('git', ['add', 'lefthook.yml'], { cwd: repo });
    await execFileAsync('git', ['commit', '-q', '-m', 'enclosing'], { cwd: repo });
    return repo;
  }

  async function hookFiles(repo: string): Promise<Record<string, string>> {
    const dir = path.join(repo, '.git', 'hooks');
    const files: Record<string, string> = {};
    for (const name of (await readdir(dir)).sort()) files[name] = await readFile(path.join(dir, name), 'utf-8');
    return files;
  }

  it("leaves the enclosing repository's hooks unchanged and installs the scaffold's own", async () => {
    const repo = await enclosingRepository();
    const before = await hookFiles(repo);

    const { targetDir, result } = await scaffold({ install: true, git: true, parent: repo });

    expect(await hookFiles(repo)).toEqual(before);
    for (const name of ['pre-commit', 'commit-msg']) {
      expect(await hook(targetDir, name), `.git/hooks/${name}`).toMatch(/lefthook/);
    }
    expect(result.gitHooksPending).toBe(false);
  }, 180_000);

  it("leaves the enclosing repository's hooks unchanged without git, where the tree never becomes a repository", async () => {
    const repo = await enclosingRepository();
    const before = await hookFiles(repo);

    const { targetDir } = await scaffold({ install: true, git: false, parent: repo });

    expect(await hookFiles(repo)).toEqual(before);
    expect(existsSync(path.join(targetDir, '.git'))).toBe(false);
  }, 180_000);

  // Git exports `GIT_DIR` to hooks, `!` aliases and `rebase --exec`, and in a linked worktree it names the
  // worktree's own directory under the main checkout. It names a repository with no walk, so a scaffold made far
  // from that repository still reached it. A pre-commit hook gets `GIT_INDEX_FILE` with it.
  it("keeps the commit and the hooks out of the repository an exported GIT_DIR names", async () => {
    const repo = await enclosingRepository();
    const before = await hookFiles(repo);
    const elsewhere = await mkdtemp(path.join(tmpdir(), 'cga-hooks-elsewhere-'));
    tempDirs.push(elsewhere);

    const index = await readFile(path.join(repo, '.git', 'index'));

    const made = await withExported(
      { GIT_DIR: path.join(repo, '.git'), GIT_INDEX_FILE: path.join(repo, '.git', 'index') },
      () => scaffold({ install: true, git: true, parent: elsewhere }),
    );

    expect(await hookFiles(repo)).toEqual(before);
    expect((await readFile(path.join(repo, '.git', 'index'))).equals(index), 'enclosing index unchanged').toBe(true);
    expect(await lastSubject(repo)).toBe('enclosing');
    const { stdout: count } = await execFileAsync('git', ['rev-list', '--count', 'HEAD'], { cwd: repo });
    expect(count.trim()).toBe('1');
    expect(existsSync(path.join(made.targetDir, '.git'))).toBe(true);
    expect(await lastSubject(made.targetDir)).toBe('chore: initial scaffold');
    for (const name of ['pre-commit', 'commit-msg']) {
      expect(await hook(made.targetDir, name), `.git/hooks/${name}`).toMatch(/lefthook/);
    }
  }, 180_000);

  // `git -c key=value <!alias>` exports its config as GIT_CONFIG_PARAMETERS, and an environment can carry config as
  // GIT_CONFIG_COUNT/KEY_n/VALUE_n. All of it reaches the scaffold's own repository. A `core.hooksPath` must not:
  // the initial commit would run the hooks it names, and lefthook would install into that path instead of the
  // scaffold's `.git/hooks`. The rest must: an identity given only that way is the one the commit needs when the
  // user's config sets `user.useConfigOnly`.
  const FORMS = {
    GIT_CONFIG_PARAMETERS: (entries: [string, string][]) => ({
      GIT_CONFIG_PARAMETERS: entries.map(([key, value]) => `'${key}'='${value}'`).join(' '),
    }),
    GIT_CONFIG_COUNT: (entries: [string, string][]) => ({
      GIT_CONFIG_COUNT: String(entries.length),
      ...Object.fromEntries(
        entries.flatMap(([key, value], n) => [
          [`GIT_CONFIG_KEY_${n}`, key],
          [`GIT_CONFIG_VALUE_${n}`, value],
        ]),
      ),
    }),
  };
  const IDENTITY: [string, string][] = [
    ['user.name', 'Config Only'],
    ['user.email', 'config-only@example.invalid'],
  ];

  for (const [form, variables] of Object.entries(FORMS)) {
    for (const [what, hooksPath, identity] of [
      ['a core.hooksPath', true, false],
      ['an identity', false, true],
      ['a core.hooksPath and an identity', true, true],
    ] as const) {
      it(`passes ${what} inherited through ${form} on to the scaffold, all but the hooksPath`, async () => {
        const repo = await enclosingRepository();
        const before = await hookFiles(repo);
        const elsewhere = await mkdtemp(path.join(tmpdir(), 'cga-hooks-elsewhere-'));
        tempDirs.push(elsewhere);
        // The user's own config refuses a guessed identity, and the environment names none.
        const userConfig = path.join(elsewhere, 'user-gitconfig');
        await writeFile(userConfig, `[user]\n\tuseConfigOnly = true\n${NO_AUTO_MAINTENANCE}`);
        const entries: [string, string][] = [
          ...(hooksPath ? [['core.hooksPath', path.join(repo, '.git', 'hooks')] as [string, string]] : []),
          ...(identity ? IDENTITY : []),
        ];

        const made = await withExported(
          {
            ...variables(entries),
            ...(identity
              ? {
                  GIT_CONFIG_GLOBAL: userConfig,
                  GIT_AUTHOR_NAME: undefined,
                  GIT_AUTHOR_EMAIL: undefined,
                  GIT_COMMITTER_NAME: undefined,
                  GIT_COMMITTER_EMAIL: undefined,
                }
              : {}),
          },
          () => scaffold({ install: true, git: true, parent: elsewhere }),
        );

        expect(await hookFiles(repo)).toEqual(before);
        expect(await lastSubject(made.targetDir)).toBe('chore: initial scaffold');
        for (const name of ['pre-commit', 'commit-msg']) {
          expect(await hook(made.targetDir, name), `.git/hooks/${name}`).toMatch(/lefthook/);
        }
        if (identity) {
          const { stdout } = await execFileAsync('git', ['log', '-1', '--format=%an <%ae> / %cn <%ce>'], {
            cwd: made.targetDir,
          });
          expect(stdout.trim()).toBe(
            'Config Only <config-only@example.invalid> / Config Only <config-only@example.invalid>',
          );
        }
      }, 180_000);
    }
  }

  // `--no-install` with git: step 11 installs nothing, and the first install is the one pnpm runs before step 12's
  // `pnpm exec issues schema apply`. Its postinstall must reach only the scaffold's own repository, whatever a
  // pre-commit hook exported.
  it("keeps step 12's install out of the repository an exported GIT_DIR names", async () => {
    const repo = await enclosingRepository();
    const before = await hookFiles(repo);
    const elsewhere = await mkdtemp(path.join(tmpdir(), 'cga-hooks-elsewhere-'));
    tempDirs.push(elsewhere);

    const made = await withExported(
      { GIT_DIR: path.join(repo, '.git'), GIT_INDEX_FILE: path.join(repo, '.git', 'index') },
      () => scaffold({ install: false, git: true, parent: elsewhere, runIssueSchemaCommand: SCHEMA_INSTALLS }),
    );

    expect(made.result.issueSchema?.ran).toBe(true);
    expect(await hookFiles(repo)).toEqual(before);
    for (const name of ['pre-commit', 'commit-msg']) {
      expect(await hook(made.targetDir, name), `.git/hooks/${name}`).toMatch(/lefthook/);
    }
  }, 180_000);
});
