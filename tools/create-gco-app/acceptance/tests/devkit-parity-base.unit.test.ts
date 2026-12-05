/**
 * UNIT — the acceptance parity job compares a run with the commit its tree was built on (gco-devkit#1230).
 *
 * Main's push of 08584378 went red on 2026-11-14 (run 43639695669) because the job fetched `refs/heads/main`
 * when it ran. Main had moved on to eefab39a, which renamed a row through the renames map, so 08584378's
 * suite was compared with an inventory it never held. The step `Fetch the base commit for the mapped inventory
 * check` now fetches the base to `refs/parity/base`. These rows EXECUTE that step's `run` with bash, as the
 * runner does, in a depth-1 clone of a local origin whose main has moved past the tested commit:
 *
 * | event          | base given                    | refs/parity/base                     |
 * |----------------|-------------------------------|--------------------------------------|
 * | push           | `github.event.before`         | that commit, not the moved main      |
 * | push           | all zeros, or empty           | none; the step fails                 |
 * | pull_request   | (merge commit on disk)        | the merge commit's first parent      |
 * | pull_request   | (a non-merge commit on disk)  | none; the step fails                 |
 * | anything else  | —                             | none; the step fails                 |
 *
 * A refs/parity/base left by an earlier run in a reused workspace is deleted first, so a failed step leaves none.
 *
 * The origin sets `uploadpack.allowAnySHA1InWant`, as GitHub serves a fetch by commit ID.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const STEP = 'Fetch the base commit for the mapped inventory check';
const ZERO = '0000000000000000000000000000000000000000';

interface Step {
  name?: string;
  run?: string;
  env?: Record<string, string>;
}

const stepRun = ((): string => {
  const doc = parseYaml(
    readFileSync(path.join(DEVKIT_ROOT, '.github/workflows/devkit-ci.yml'), 'utf-8'),
  ) as { jobs: Record<string, { steps?: Step[] }> };
  const step = doc.jobs['acceptance-parity']?.steps?.find((s) => s.name === STEP);
  return step?.run ?? '';
})();

/**
 * From git 2.54 a commit, merge or fetch starts a detached `git maintenance run --auto` whose repack writes into
 * `.git/objects` after the command has returned, racing `afterAll`'s deletion of the scratch directory. Off for every
 * git here and in the step.
 */
const NO_AUTO_MAINTENANCE = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false' };

/** A git command that ignores the developer's own git config, so hooks and signing never run here. */
function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      ...NO_AUTO_MAINTENANCE,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  }).trim();
}

let scratch = '';
let originUrl = '';
/** main's history: parent → tested (the pushed commit) → later (main moved on during the run). */
const sha = { parent: '', tested: '', later: '', feature: '', merge: '' };

beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gco-parity-base-'));
  const work = path.join(scratch, 'work');
  const origin = path.join(scratch, 'origin.git');
  git(scratch, ['init', '-q', '-b', 'main', work]);
  const commit = (message: string): string => {
    writeFileSync(path.join(work, 'file.txt'), `${message}\n`);
    git(work, ['add', 'file.txt']);
    git(work, ['commit', '-q', '-m', message]);
    return git(work, ['rev-parse', 'HEAD']);
  };
  sha.parent = commit('parent');
  sha.tested = commit('tested');
  sha.later = commit('later');
  // A pull request's merge commit, built on `parent` before main moved on: first parent `parent`, second the PR head.
  git(work, ['checkout', '-q', '-b', 'feature', sha.parent]);
  writeFileSync(path.join(work, 'feature.txt'), 'feature\n');
  git(work, ['add', 'feature.txt']);
  git(work, ['commit', '-q', '-m', 'feature']);
  sha.feature = git(work, ['rev-parse', 'HEAD']);
  git(work, ['checkout', '-q', '--detach', sha.parent]);
  git(work, ['merge', '-q', '--no-ff', '-m', 'merge', sha.feature]);
  sha.merge = git(work, ['rev-parse', 'HEAD']);
  git(scratch, ['clone', '-q', '--bare', work, origin]);
  git(origin, ['update-ref', 'refs/pull/1/merge', sha.merge]);
  git(origin, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  originUrl = `file://${origin}`;
});

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A depth-1 checkout of `ref`, as actions/checkout leaves it, with `origin` at the local origin. */
function checkout(name: string, ref: string): string {
  const dir = path.join(scratch, name);
  git(scratch, ['init', '-q', dir]);
  git(dir, ['remote', 'add', 'origin', originUrl]);
  git(dir, ['fetch', '-q', '--no-tags', '--depth=1', 'origin', ref]);
  git(dir, ['checkout', '-q', '--detach', 'FETCH_HEAD']);
  return dir;
}

/** Runs the step's `run` with bash -e, as the runner does; returns its status, output and the base it fetched. */
function runStep(dir: string, env: Record<string, string>): { status: number; out: string; base: string } {
  let status = 0;
  let out = '';
  try {
    out = execFileSync('bash', ['-e', '-c', stepRun], {
      cwd: dir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...NO_AUTO_MAINTENANCE, ...env },
    });
  } catch (error) {
    const e = error as { status?: number; stdout?: string };
    status = e.status ?? -1;
    out = e.stdout ?? '';
  }
  let base = '';
  try {
    base = git(dir, ['rev-parse', '--verify', '--quiet', 'refs/parity/base']);
  } catch {
    base = '';
  }
  return { status, out, base };
}

describe('acceptance parity base (gco-devkit#1230)', () => {
  it('the workflow carries the step', () => {
    expect(stepRun).toContain('refs/parity/base');
  });

  it('a push compares with github.event.before, not with the main the job finds', () => {
    // Non-vacuity: origin's main has moved past the tested commit, as it had on 2026-11-14.
    expect(git(scratch, ['ls-remote', originUrl, 'refs/heads/main']).split(/\s/)[0]).toBe(sha.later);
    const dir = checkout('push', sha.tested);
    const result = runStep(dir, { EVENT_NAME: 'push', PUSH_BEFORE: sha.parent });
    expect(result.status).toBe(0);
    expect(result.base).toBe(sha.parent);
    expect(result.out).toContain(`Parity base: ${sha.parent} (push)`);
  });

  it.each([
    ['all zeros', ZERO],
    ['empty', ''],
  ])('a push whose before is %s fails and fetches no base', (_label, before) => {
    const dir = checkout(`push-${before === '' ? 'empty' : 'zero'}`, sha.tested);
    const result = runStep(dir, { EVENT_NAME: 'push', PUSH_BEFORE: before });
    expect(result.status).toBe(1);
    expect(result.out).toContain('::error title=Acceptance parity::the push event names no base commit');
    expect(result.base).toBe('');
  });

  it('a pull request compares with its merge commit’s first parent, not with the main the job finds', () => {
    const dir = checkout('pull-request', 'refs/pull/1/merge');
    expect(git(dir, ['rev-parse', 'HEAD'])).toBe(sha.merge);
    // A pull_request synchronize event sets `before` to the previous PR head, which is not a base: the arm must not
    // read it, so the row passes a value that differs from the right base.
    const result = runStep(dir, { EVENT_NAME: 'pull_request', PUSH_BEFORE: sha.later });
    expect(result.status).toBe(0);
    expect(result.base).toBe(sha.parent);
    expect(result.base).not.toBe(sha.feature);
  });

  it('a pull request whose checkout is not a merge commit fails and fetches no base', () => {
    // Without a second parent, `^1` would be the PR head's own parent: a check of the last commit only.
    const dir = checkout('pull-request-not-merge', sha.feature);
    const result = runStep(dir, { EVENT_NAME: 'pull_request', PUSH_BEFORE: sha.later });
    expect(result.status).toBe(1);
    expect(result.out).toContain(
      `::error title=Acceptance parity::the pull_request checkout ${sha.feature} is not a merge commit`,
    );
    expect(result.base).toBe('');
  });

  it('a failed step leaves no refs/parity/base from an earlier run in the workspace', () => {
    const dir = checkout('stale-base', sha.tested);
    git(dir, ['update-ref', 'refs/parity/base', sha.tested]);
    const result = runStep(dir, { EVENT_NAME: 'push', PUSH_BEFORE: '' });
    expect(result.status).toBe(1);
    expect(result.base).toBe('');
  });

  it.each([
    ['workflow_dispatch', 'workflow_dispatch'],
    ['merge_group', 'merge_group'],
    ['nameless', ''],
  ])('a %s event fails and fetches no base', (_label, event) => {
    const dir = checkout(`event-${event || 'none'}`, sha.tested);
    const result = runStep(dir, { EVENT_NAME: event, PUSH_BEFORE: sha.parent });
    expect(result.status).toBe(1);
    expect(result.out).toContain(`no parity base is defined for a ${event} event`);
    expect(result.base).toBe('');
  });
});
