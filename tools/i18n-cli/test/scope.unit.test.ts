import { EXCLUDED } from '@galanov-and-co/i18n/registry';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { checkGitClass } from '../src/check/index.js';
import { scopeReasons } from '../src/check/scope.js';
import { SETS_FILE, SPEC_FILE } from '../src/product.js';
import { copyFixture, lines, read, readJson, runSync, write, writeJson } from './helpers.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/**
 * web-only (en, fr, ru), synced and committed on `main`, then on a branch. `nested` puts the product in a
 * subdirectory of the repository, as a product inside a monorepo is.
 */
function repo(nested = false): { top: string; root: string } {
  const top = copyFixture('web-only');
  let root = top;
  if (nested) {
    root = path.join(top, 'products', 'web');
    mkdirSync(root, { recursive: true });
    for (const name of [SPEC_FILE, 'i18n', 'frontend']) renameSync(path.join(top, name), path.join(root, name));
  }
  runSync(root);
  git(top, 'init', '-q', '-b', 'main');
  git(top, 'add', '-A');
  git(top, 'commit', '-q', '-m', 'base');
  git(top, 'switch', '-q', '-c', 'work');
  return { top, root };
}

/** Omit `tag` in the spec and sync, as narrowing the product does. */
function omit(root: string, tag: string): void {
  const spec = readJson<{ i18n: { omit: string[] } }>(root, SPEC_FILE);
  spec.i18n.omit.push(tag);
  writeJson(root, SPEC_FILE, spec);
  runSync(root);
}

const commit = (top: string, message: string): string => git(top, 'commit', '-q', '-a', '-m', message);
const scope = (root: string, messageFile?: string): string[] => lines(checkGitClass(root, 'scope-shrink', { base: 'main', messageFile }));

describe('check --class scope-shrink', () => {
  it('is green with no change, and red naming the language a narrowing removed', () => {
    const { top, root } = repo();
    expect(scope(root)).toEqual([]);
    omit(root, 'ru');
    commit(top, 'narrow');
    expect(scope(root)).toEqual([
      `${SETS_FILE}: scope shrink: ru left web shipped, web indexed since main. | add an "i18n-scope: <reason>" trailer to the commit message, or restore ru in ${SPEC_FILE} and run gco-i18n sync.`,
    ]);
  });

  it('passes on an i18n-scope trailer in base..HEAD, not on an empty one or one in the body', () => {
    const { top, root } = repo();
    omit(root, 'ru');
    commit(top, 'narrow\n\nWe mention i18n-scope: here in the body, which is not a trailer.\n\ni18n-scope:');
    expect(scope(root)).toHaveLength(1);
    git(top, 'commit', '-q', '--allow-empty', '-m', 'explain\n\nI18n-Scope: ru readers moved to the app');
    expect(scope(root)).toEqual([]);
    expect(scopeReasons(root, 'main')).toEqual(['ru readers moved to the app']);
  });

  it('reads the trailer of the message being written (--message-file), comments left out', () => {
    const { top, root } = repo();
    omit(root, 'ru');
    const message = path.join(top, '.git', 'COMMIT_EDITMSG');
    write(top, '.git/COMMIT_EDITMSG', 'narrow\n\ni18n-scope: ru is not ready\n# Please enter the commit message\n');
    expect(scope(root, message)).toEqual([]);
    write(top, '.git/COMMIT_EDITMSG', 'narrow\n\n# i18n-scope: ru is not ready\n');
    expect(scope(root, message)).toHaveLength(1);
  });

  it('reads the trailer above the scissors line and the diff that git commit -v writes', () => {
    const { top, root } = repo();
    omit(root, 'ru');
    git(top, 'add', '-A');
    const message = path.join(top, '.git', 'COMMIT_EDITMSG');
    const verbose = [
      'narrow',
      '',
      'i18n-scope: ru readers moved',
      '',
      '# Please enter the commit message for your changes.',
      '# ------------------------ >8 ------------------------',
      '# Do not modify or remove the line above.',
      '# Everything below it will be ignored.',
      git(top, 'diff', '--cached'),
    ].join('\n');
    write(top, '.git/COMMIT_EDITMSG', verbose);
    expect(scope(root, message)).toEqual([]);
    write(top, '.git/COMMIT_EDITMSG', verbose.replace('i18n-scope: ru readers moved\n', ''));
    expect(scope(root, message)).toHaveLength(1);
  });

  it('passes a language the installed registry excludes, with no trailer', () => {
    const { top, root } = repo();
    const excluded = (EXCLUDED[0] as { code: string }).code;
    const sets = readJson<{ components: Record<string, { shipped: string[]; indexed: string[] }> }>(root, SETS_FILE);
    (sets.components['web'] as { shipped: string[] }).shipped.push(excluded);
    writeJson(root, SETS_FILE, sets);
    git(top, 'commit', '-q', '-a', '-m', 'a base that shipped a language since excluded');
    git(top, 'branch', '-f', 'main', 'HEAD');
    git(top, 'checkout', 'HEAD~1', '--', SETS_FILE);
    expect(read(root, SETS_FILE)).not.toContain(`"${excluded}"`);
    expect(scope(root)).toEqual([]);
  });

  it('works for a product in a subdirectory of the repository', () => {
    const { top, root } = repo(true);
    omit(root, 'ru');
    commit(top, 'narrow');
    expect(scope(root)).toHaveLength(1);
  });

  it('is green when the base has no resolved-sets file, and asks for sync when the tree has none', () => {
    const { top, root } = repo();
    git(top, 'rm', '-q', SETS_FILE);
    commit(top, 'drop');
    git(top, 'branch', '-f', 'main', 'HEAD');
    runSync(root);
    expect(scope(root)).toEqual([]);
    unlinkSync(path.join(root, SETS_FILE));
    expect(scope(root)).toEqual([`${SETS_FILE}: missing, so scope shrink cannot be checked. | run gco-i18n sync.`]);
  });

  it('refuses a shallow range that holds a base commit, and reads the PR alone from full history', () => {
    // gco-devkit#686: the branch point carries a trailer, the base moved 5 past it, the PR has 3 commits, and CI
    // checks out the merge commit at depth 1 and deepens it by the PR's commits + 1, which ends on the branch point.
    const { top, root } = repo();
    git(top, 'switch', '-q', 'main');
    git(top, 'commit', '-q', '--allow-empty', '-m', 'feat: ship fr\n\ni18n-scope: a base commit reason');
    for (let i = 1; i <= 5; i += 1) git(top, 'commit', '-q', '--allow-empty', '-m', `main ${i}`);
    git(top, 'switch', '-q', '-C', 'work', 'main~5');
    omit(root, 'ru');
    commit(top, 'narrow');
    git(top, 'commit', '-q', '--allow-empty', '-m', 'pr 2');
    git(top, 'commit', '-q', '--allow-empty', '-m', 'pr 3');
    git(top, 'switch', '-q', '-c', 'merge', 'main');
    git(top, 'merge', '-q', '--no-ff', '-m', 'merge', 'work');
    const ci = path.join(top, 'ci');
    git(top, 'clone', '-q', '--depth=1', '--branch', 'merge', `file://${top}`, ci);
    git(ci, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    git(ci, 'fetch', '-q', '--no-tags', '--deepen=4', 'origin', '+refs/heads/merge:refs/remotes/origin/merge');
    expect(git(ci, 'log', '--format=%s', 'origin/main..HEAD')).toContain('feat: ship fr');
    const check = (): string[] => lines(checkGitClass(ci, 'scope-shrink', { base: 'origin/main' }));
    expect(check).toThrow(/reaches a shallow checkout's edge at [0-9a-f]{12}.*git fetch --unshallow/);
    git(ci, 'fetch', '-q', '--no-tags', '--unshallow', 'origin', '+refs/heads/merge:refs/remotes/origin/merge');
    git(ci, 'fetch', '-q', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    expect(check()).toHaveLength(1);
  });

  it('refuses when the base is shallow though HEAD is complete, so the range cannot run into base history', () => {
    // A complete clone, then the base fetched at depth 1: the base tip is written to .git/shallow, so git treats it
    // as parentless, base..HEAD runs on into the base's own history and the branch point's trailer would count.
    const { top, root } = repo();
    git(top, 'switch', '-q', 'main');
    git(top, 'commit', '-q', '--allow-empty', '-m', 'feat: ship fr\n\ni18n-scope: a base commit reason');
    git(top, 'switch', '-q', '-C', 'work');
    omit(root, 'ru');
    commit(top, 'narrow');
    git(top, 'switch', '-q', 'main');
    for (let i = 1; i <= 5; i += 1) git(top, 'commit', '-q', '--allow-empty', '-m', `main ${i}`);
    git(top, 'switch', '-q', '-c', 'merge');
    git(top, 'merge', '-q', '--no-ff', '-m', 'merge', 'work');
    const ci = path.join(top, 'ci');
    git(top, 'clone', '-q', '--branch', 'merge', `file://${top}`, ci);
    const check = (): string[] => lines(checkGitClass(ci, 'scope-shrink', { base: 'origin/main' }));
    expect(check()).toHaveLength(1);
    git(ci, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    expect(git(ci, 'log', '--format=%s', 'origin/main..HEAD')).toContain('feat: ship fr');
    expect(check).toThrow(/reaches a shallow checkout's edge at [0-9a-f]{12}.*git fetch --unshallow/);
  });

  it('a trailer in the message being written settles a shallow range; without one, the range is refused', () => {
    const { top, root } = repo();
    omit(root, 'ru');
    commit(top, 'narrow');
    git(top, 'commit', '-q', '--allow-empty', '-m', 'pr 2');
    const ci = path.join(top, 'ci');
    git(top, 'clone', '-q', '--depth=1', '--branch', 'work', `file://${top}`, ci);
    git(ci, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    const message = path.join(top, 'msg');
    write(top, 'msg', 'narrow\n\ni18n-scope: ru is not ready\n');
    expect(scopeReasons(ci, 'origin/main', message)).toEqual(['ru is not ready']);
    expect(lines(checkGitClass(ci, 'scope-shrink', { base: 'origin/main', messageFile: message }))).toEqual([]);
    write(top, 'msg', 'narrow\n');
    expect(() => checkGitClass(ci, 'scope-shrink', { base: 'origin/main', messageFile: message })).toThrow(/shallow checkout's edge/);
    const cli = spawnSync(process.execPath, [CLI, 'check', '--root', ci, '--class', 'scope-shrink', '--base', 'origin/main', '--message-file', message], { encoding: 'utf8' });
    expect(cli).toMatchObject({ status: 2, stderr: expect.stringMatching(/^gco-i18n: scope shrink: the history of origin\/main or HEAD reaches a shallow checkout's edge/) as string });
  });

  it('refuses a base that is not a commit', () => {
    const { root } = repo();
    expect(() => checkGitClass(root, 'scope-shrink', { base: 'nope' })).toThrow('the base nope is not a commit here');
    expect(() => checkGitClass(root, 'scope-shrink', {})).toThrow('needs --base');
  });
});

describe('gco-i18n check --class', () => {
  const run = (root: string, ...args: string[]) => spawnSync(process.execPath, [CLI, 'check', '--root', root, ...args], { encoding: 'utf8' });

  it('runs scope shrink alone at commit-msg: red without the trailer, green with it in --message-file', () => {
    const { top, root } = repo();
    omit(root, 'ru');
    write(top, 'msg', 'narrow\n');
    const red = run(root, '--class', 'scope-shrink', '--base', 'main', '--message-file', path.join(top, 'msg'));
    expect(red.status).toBe(1);
    expect(red.stderr).toMatch(/^i18n: 1 problem, check failed\n\n {2}i18n\/resolved-sets\.json\n {4}scope shrink: ru left web shipped/);
    write(top, 'msg', 'narrow\n\ni18n-scope: ru moves to Phase 2\n');
    expect(run(root, '--class', 'scope-shrink', '--base', 'main', '--message-file', path.join(top, 'msg'))).toMatchObject({ status: 0, stderr: '' });
  });

  it('runs every class but scope shrink without --base, and scope shrink with it', () => {
    const { top, root } = repo();
    omit(root, 'ru');
    commit(top, 'narrow');
    expect(run(root, '--class', 'stale-sync')).toMatchObject({ status: 0 });
    expect(run(root, '--class', 'scope-shrink', '--base', 'main').status).toBe(1);
    expect(run(root, '--base', 'main').stderr).toMatch(/scope shrink: ru left/);
    expect(run(root).stderr).not.toMatch(/scope shrink/);
  });

  it('exits 2 on an unknown class, or scope shrink or --message-file without --base', () => {
    const { top, root } = repo();
    expect(run(root, '--class', 'nope')).toMatchObject({ status: 2, stderr: expect.stringMatching(/^usage: gco-i18n check/) as string });
    expect(run(root, '--class', 'scope-shrink')).toMatchObject({ status: 2, stderr: expect.stringMatching(/^usage: gco-i18n check/) as string });
    write(top, 'msg', 'narrow\n\ni18n-scope: ru moves to Phase 2\n');
    expect(run(root, '--message-file', path.join(top, 'msg'))).toMatchObject({ status: 2, stderr: expect.stringMatching(/^usage: gco-i18n check/) as string });
  });

  it('exits 2 on --base or --message-file with a class other than scope shrink, which would ignore them', () => {
    const { top, root } = repo();
    write(top, 'msg', 'narrow\n\ni18n-scope: ru moves to Phase 2\n');
    const message = path.join(top, 'msg');
    for (const only of ['budget', 'missing', 'stale-sync']) {
      for (const args of [['--base', 'main'], ['--base', 'main', '--message-file', message], ['--message-file', message]]) {
        expect(run(root, '--class', only, ...args), `${only} ${args.join(' ')}`).toMatchObject({ status: 2, stdout: '', stderr: expect.stringMatching(/^usage: gco-i18n check/) as string });
      }
    }
    // The controls: scope shrink alone, and every class, take both and run.
    expect(run(root, '--class', 'scope-shrink', '--base', 'main', '--message-file', message)).toMatchObject({ status: 0, stderr: '' });
    expect(run(root, '--base', 'main', '--message-file', message).stderr).not.toMatch(/usage: gco-i18n check/);
  });
});

describe('check --class scope-shrink --base <remote>/<branch> when the base is not here', () => {
  const run = (root: string, ...args: string[]) => spawnSync(process.execPath, [CLI, 'check', '--root', root, '--class', 'scope-shrink', ...args], { encoding: 'utf8' });

  /** A narrowing on `work`, uncommitted, with a message that carries no trailer: red whenever a base is compared. */
  function narrowed(): { top: string; root: string; message: string } {
    const { top, root } = repo();
    omit(root, 'ru');
    write(top, 'msg', 'narrow\n');
    return { top, root, message: path.join(top, 'msg') };
  }

  it('fetches a missing branch of a remote once, then compares with it', () => {
    const { top, message } = narrowed();
    const clone = path.join(top, 'clone');
    git(top, 'clone', '-q', '--branch', 'work', `file://${top}`, clone);
    git(clone, 'update-ref', '-d', 'refs/remotes/origin/main');
    omit(clone, 'ru');
    expect(run(clone, '--base', 'origin/main', '--message-file', message)).toMatchObject({ status: 1, stderr: expect.stringMatching(/scope shrink: ru left web shipped/) as string });
    expect(git(clone, 'rev-parse', 'origin/main').trim()).toBe(git(top, 'rev-parse', 'main').trim());
  });

  it('passes with a notice when the repository has no remote (a scaffold not yet pushed)', () => {
    const { root, message } = narrowed();
    expect(run(root, '--base', 'origin/main', '--message-file', message)).toMatchObject({
      status: 0,
      stdout: '',
      stderr: 'scope shrink: this repository has no remote, so origin/main has no commit to compare with; nothing was checked.\n',
    });
    // A base that is a commit here is still compared.
    expect(lines(checkGitClass(root, 'scope-shrink', { base: 'main' }))).toHaveLength(1);
  });

  it('passes with a notice when the remote answers that it has no such branch (added, nothing pushed yet)', () => {
    const { top, root, message } = narrowed();
    const bare = path.join(top, 'remote.git');
    git(top, 'init', '-q', '--bare', bare);
    git(top, 'remote', 'add', 'origin', `file://${bare}`);
    expect(run(root, '--base', 'origin/main', '--message-file', message)).toMatchObject({
      status: 0,
      stderr: 'scope shrink: origin has no branch main yet, so origin/main has no commit to compare with; nothing was checked.\n',
    });
  });

  it('refuses when the remote cannot be fetched, so a network failure never passes', () => {
    const { top, root, message } = narrowed();
    git(top, 'remote', 'add', 'origin', `file://${path.join(top, 'no-such-remote.git')}`);
    expect(run(root, '--base', 'origin/main', '--message-file', message)).toMatchObject({
      status: 2,
      stderr: 'gco-i18n: scope shrink: the base origin/main is not a commit here, and fetching it failed.\n',
    });
  });

  it('refuses a base naming a remote the repository does not have, when it has one', () => {
    const { top, root, message } = narrowed();
    git(top, 'remote', 'add', 'upstream', `file://${top}`);
    expect(run(root, '--base', 'origin/main', '--message-file', message)).toMatchObject({
      status: 2,
      stderr: 'gco-i18n: scope shrink: the base origin/main is not a commit here, and this repository has no remote it names (its remotes: upstream).\n',
    });
  });

  it('refuses a base with no remote part that is not a commit, remote or none', () => {
    const { top, root, message } = narrowed();
    expect(run(root, '--base', 'mian', '--message-file', message)).toMatchObject({ status: 2, stderr: 'gco-i18n: scope shrink: the base mian is not a commit here.\n' });
    git(top, 'remote', 'add', 'origin', `file://${top}`);
    expect(run(root, '--base', 'mian', '--message-file', message).status).toBe(2);
  });
});
