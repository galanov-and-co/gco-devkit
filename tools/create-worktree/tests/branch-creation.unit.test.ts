import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { main, supportsAutoSetupRemote } from '../src/lib.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function gitFails(cwd: string, ...args: string[]): boolean {
  try {
    git(cwd, ...args);
    return false;
  } catch {
    return true;
  }
}

describe('branch creation', () => {
  let tempDir: string;
  let repoDir: string;
  let originDir: string;
  let originMain: string;
  let logs: string[];
  let savedGitConfig: string | undefined;

  // From git 2.54 a commit, a fetch, or the receive-pack behind a push starts a detached `git maintenance run --auto`
  // whose geometric repack writes packs into `.git/objects` after the command has returned, so `afterEach` deleting
  // the tree races it and fails with ENOTEMPTY. Every git these tests start, the tool's included, reads the config
  // file GIT_CONFIG_GLOBAL names, and that file turns it off, so no git process outlives the test.
  beforeEach(() => {
    tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-unit-')));
    fs.writeFileSync(path.join(tempDir, 'gitconfig'), '[maintenance]\n\tauto = false\n');
    savedGitConfig = process.env['GIT_CONFIG_GLOBAL'];
    process.env['GIT_CONFIG_GLOBAL'] = path.join(tempDir, 'gitconfig');
    repoDir = path.join(tempDir, 'my-project');
    originDir = path.join(tempDir, 'origin.git');
    fs.mkdirSync(repoDir);
    git(tempDir, 'init', '--bare', '-b', 'main', originDir);
    git(repoDir, 'init', '-b', 'main');
    git(repoDir, 'config', 'user.email', 'test@test.com');
    git(repoDir, 'config', 'user.name', 'Test');
    git(repoDir, 'commit', '--allow-empty', '-m', 'initial');
    git(repoDir, 'remote', 'add', 'origin', originDir);
    git(repoDir, 'push', '-u', 'origin', 'main');
    originMain = git(repoDir, 'rev-parse', 'origin/main');
    // The main checkout drifts ahead of origin/main: a new branch must not start here.
    git(repoDir, 'commit', '--allow-empty', '-m', 'local only');

    logs = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logs.push(line);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (savedGitConfig === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
    else process.env['GIT_CONFIG_GLOBAL'] = savedGitConfig;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const worktree = (slug: string): string => path.join(tempDir, `my-project-worktree-${slug}`);

  test('a new branch starts at origin/main, has no upstream, and auto-sets its remote', () => {
    main(['feat/new'], { cwd: repoDir });

    const dir = worktree('feat-new');
    expect(git(repoDir, 'rev-parse', 'HEAD')).not.toBe(originMain);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(originMain);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat/new');
    expect(gitFails(dir, 'rev-parse', '--abbrev-ref', '@{u}')).toBe(true);
    expect(git(dir, 'config', '--local', '--get', 'push.autoSetupRemote')).toBe('true');
    expect(gitFails(originDir, 'show-ref', '--verify', 'refs/heads/feat/new')).toBe(true);
  });

  test('a new branch sees a commit that reached origin after the last fetch', () => {
    const other = path.join(tempDir, 'other');
    git(tempDir, 'clone', originDir, other);
    git(other, 'config', 'user.email', 'test@test.com');
    git(other, 'config', 'user.name', 'Test');
    git(other, 'commit', '--allow-empty', '-m', 'upstream moved');
    git(other, 'push', 'origin', 'main');
    const moved = git(other, 'rev-parse', 'HEAD');

    main(['feat/fresh'], { cwd: repoDir });

    expect(git(worktree('feat-fresh'), 'rev-parse', 'HEAD')).toBe(moved);
  });

  test('an existing local branch is checked out where it is, with no push config written', () => {
    git(repoDir, 'branch', 'fix/local');
    const tip = git(repoDir, 'rev-parse', 'fix/local');

    main(['fix/local', '--push'], { cwd: repoDir });

    const dir = worktree('fix-local');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(tip);
    expect(gitFails(dir, 'config', '--local', '--get', 'push.autoSetupRemote')).toBe(true);
    expect(gitFails(originDir, 'show-ref', '--verify', 'refs/heads/fix/local')).toBe(true);
    expect(logs).toContain('--push ignored: the branch already existed.');
  });

  test('a branch that exists only on origin is checked out tracking it', () => {
    git(repoDir, 'push', 'origin', 'HEAD:refs/heads/fix/remote');
    const tip = git(repoDir, 'rev-parse', 'HEAD');
    git(repoDir, 'update-ref', '-d', 'refs/remotes/origin/fix/remote');

    main(['fix/remote'], { cwd: repoDir });

    const dir = worktree('fix-remote');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(tip);
    expect(git(dir, 'rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/fix/remote');
    expect(gitFails(dir, 'config', '--local', '--get', 'push.autoSetupRemote')).toBe(true);
  });

  test('git older than 2.37 gets the explicit push command instead of the config', () => {
    main(['feat/old-git'], { cwd: repoDir, readGitVersion: () => 'git version 2.36.6' });

    const dir = worktree('feat-old-git');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(originMain);
    expect(gitFails(dir, 'config', '--local', '--get', 'push.autoSetupRemote')).toBe(true);
    expect(logs).toContain('  git push -u origin feat/old-git');
  });

  test('--push publishes the new branch and sets its upstream', () => {
    main(['feat/pushed', '--push'], { cwd: repoDir });

    const dir = worktree('feat-pushed');
    expect(git(originDir, 'rev-parse', 'refs/heads/feat/pushed')).toBe(originMain);
    expect(git(dir, 'rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/feat/pushed');
  });

  test('a workspace-root repo lands beside the root and leaves member env files alone', () => {
    const member = path.join(repoDir, 'member');
    fs.mkdirSync(member);
    git(member, 'init', '-b', 'main');
    fs.writeFileSync(path.join(member, '.env'), 'MEMBER=1');
    fs.writeFileSync(path.join(repoDir, '.env'), 'ROOT=1');

    main(['chore/root'], { cwd: repoDir });

    const dir = worktree('chore-root');
    expect(path.dirname(dir)).toBe(path.dirname(repoDir));
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toBe('ROOT=1');
    expect(fs.existsSync(path.join(dir, 'member'))).toBe(false);
  });
});

describe('supportsAutoSetupRemote', () => {
  test.each([
    ['git version 2.37.0', true],
    ['git version 2.50.1 (Apple Git-155)', true],
    ['git version 3.0.0', true],
    ['git version 2.36.6', false],
    ['git version 1.9.5', false],
    ['unparseable', false],
  ])('%s -> %s', (output, expected) => {
    expect(supportsAutoSetupRemote(output)).toBe(expected);
  });
});
