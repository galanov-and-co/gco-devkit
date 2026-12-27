import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';

import { mainCommit } from './build-main.ts';

let folder: string;
let before: string;

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: folder,
    encoding: 'utf8',
  }).trim();
const commit = (message: string) => {
  git('commit', '--quiet', '--allow-empty', '-m', message);
  return git('rev-parse', 'HEAD');
};
const merge = (branch: string) => git('merge', '--quiet', '--no-ff', '-m', 'merge', branch);
const onGitHub = (event: string, head?: string) => {
  const file = join(folder, 'event.json');
  writeFileSync(file, JSON.stringify(head ? { pull_request: { head: { sha: head } } } : {}));
  vi.stubEnv('GITHUB_EVENT_NAME', event);
  vi.stubEnv('GITHUB_EVENT_PATH', file);
};

/** A branch of one commit, after which `main` moved on. */
beforeEach(() => {
  vi.stubEnv('GITHUB_EVENT_NAME', undefined);
  folder = mkdtempSync(join(tmpdir(), 'ui-checks-git-'));
  git('init', '--quiet', '--initial-branch=main');
  before = commit('start');
  git('switch', '--quiet', '-c', 'work');
  commit('work');
  git('switch', '--quiet', 'main');
  git('update-ref', 'refs/remotes/origin/main', commit('later'));
  return () => vi.unstubAllEnvs();
});

it('takes the commit where the branch left main', () => {
  git('switch', '--quiet', 'work');
  expect(mainCommit(folder)).toBe(before);
});

it('takes the first parent of the merge a pull request checks out', () => {
  const [main, head] = [git('rev-parse', 'main'), git('rev-parse', 'work')];
  merge('work');
  onGitHub('pull_request', head);
  expect(mainCommit(folder)).toBe(main);
});

it('refuses the head of a pull request, even one that just merged main', () => {
  git('switch', '--quiet', 'work');
  onGitHub('pull_request', git('rev-parse', 'HEAD'));
  expect(() => mainCommit(folder)).toThrow('fetch-depth: 2');
  merge('main');
  onGitHub('pull_request', git('rev-parse', 'HEAD'));
  expect(() => mainCommit(folder)).toThrow('fetch-depth: 2');
});

it('refuses to compare main with itself on GitHub, and a clone that does not know main', () => {
  onGitHub('push');
  expect(() => mainCommit(folder)).toThrow('is on main itself');
  vi.stubEnv('GITHUB_EVENT_NAME', undefined);
  git('update-ref', '-d', 'refs/remotes/origin/main');
  expect(() => mainCommit(folder)).toThrow('git fetch origin main');
});
