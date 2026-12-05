/** UNIT — `quality:local`'s inventory step: how it fetches `origin/main` and what it says when it cannot. */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { prepareBase } from './acceptance-inventory-local.js';

const scratch = mkdtempSync(path.join(tmpdir(), 'cga-acceptance-inventory-local-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * Git with the host's global and system config shut out, so a signing or hook setting cannot reach the fixture.
 * `maintenance.auto` is off: from git 2.54 a commit or fetch starts a detached `git maintenance run --auto` whose
 * repack writes into `.git/objects` after the command has returned, racing the deletion of an origin or the scratch.
 */
function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'maintenance.auto=false', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    },
  ).trim();
}

function commit(cwd: string, file: string): void {
  writeFileSync(path.join(cwd, file), file);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', file);
}

/** An `origin` with one commit on main, and a clone of it. */
function originAndClone(name: string): { origin: string; clone: string } {
  const origin = path.join(scratch, `${name}-origin`);
  const clone = path.join(scratch, `${name}-clone`);
  git(scratch, 'init', '-q', '-b', 'main', origin);
  commit(origin, 'a');
  // Written to the clone's own config, so `prepareBase`'s fetch there starts no maintenance either.
  git(scratch, 'clone', '-q', '--config', 'maintenance.auto=false', origin, clone);
  return { origin, clone };
}

describe('prepareBase', () => {
  it('fetches a main that moved, and runs with no warning once HEAD contains it', () => {
    const { origin, clone } = originAndClone('fresh');
    commit(origin, 'b');
    const tip = git(origin, 'rev-parse', 'HEAD');
    const before = prepareBase(clone);
    expect(git(clone, 'rev-parse', 'origin/main')).toBe(tip);
    // The clone's HEAD is the old main: behind the fetched tip.
    expect(before).toEqual({
      run: true,
      warnings: [
        'HEAD does not contain origin/main: CI checks this branch merged into main, so rebase onto origin/main ' +
          'to check what CI will check.',
      ],
    });
    git(clone, 'checkout', '-q', tip);
    expect(prepareBase(clone)).toEqual({ run: true, warnings: [] });
  });

  it('runs against the local origin/main when the fetch fails, naming its sha and date and no cause of its own', () => {
    const { origin, clone } = originAndClone('offline');
    rmSync(origin, { recursive: true, force: true });
    const local = git(clone, 'log', '-1', '--format=%h %cI', 'origin/main');
    // The whole warning, so no line of git's stderr can ride along as a reason.
    expect(prepareBase(clone)).toEqual({
      run: true,
      warnings: [
        `could not fetch origin/main (git's error above): checking against the local origin/main, ${local}; ` +
          'whether HEAD is behind the remote main is not known',
      ],
    });
  });

  it('refuses to run when the fetch fails and there is no origin/main', () => {
    const { origin, clone } = originAndClone('missing');
    git(clone, 'update-ref', '-d', 'refs/remotes/origin/main');
    rmSync(origin, { recursive: true, force: true });
    expect(prepareBase(clone)).toEqual({
      run: false,
      warnings: ["could not fetch origin/main (git's error above) and there is no local origin/main: nothing was checked"],
    });
  });
});
