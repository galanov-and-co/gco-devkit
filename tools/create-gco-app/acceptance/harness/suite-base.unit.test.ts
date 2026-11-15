/**
 * Where the acceptance suite roots its scaffolds, and which roots a later run reaps (gco-devkit#536).
 *
 * The root selection is a pure function of platform, `os.tmpdir()` and home, so every cell of that table is
 * driven here, on any host. The reap is driven on the real base `suiteBase()` picks on this host, in a fake base
 * made beside it, so the rename into this process's `.trash` crosses no volume.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  isDirhelperCleaned,
  isStaleSuiteRoot,
  ownerPid,
  processIsAlive,
  RELOCATED_BASE_SEGMENTS,
  selectSuiteBase,
  STALE_ROOT_MAX_AGE_MS,
  suiteBase,
  suiteRootPrefix,
} from './suite-base.js';
import { cleanupAll, copyStats, makeScenarioDir, reapStaleSuiteRoots } from './workspace.js';

const T = '/private/var/folders/7w/ms0sfyh12b90z7np9fpsz6hm0000gn/T';
const HOME = '/Users/someone';
const RELOCATED = path.join(HOME, ...RELOCATED_BASE_SEGMENTS);

describe('isDirhelperCleaned — the scope of dirhelper’s calendar run', () => {
  it.each([
    [T, true],
    [`${T}/cga-acceptance-1-abcdef/x`, true],
    ['/var/folders/7w/ms0sfyh12b90z7np9fpsz6hm0000gn/T', true],
    ['/private/var/folders/7w/ms0sfyh12b90z7np9fpsz6hm0000gn/TemporaryItems/x', true],
    // `C` is cleaned only at a safe boot, never at 03:35; `0` is the per-user root.
    ['/private/var/folders/7w/ms0sfyh12b90z7np9fpsz6hm0000gn/C', false],
    ['/private/var/folders/7w/ms0sfyh12b90z7np9fpsz6hm0000gn/0', false],
    ['/private/var/folders/7w/ms0sfyh12b90z7np9fpsz6hm0000gn/Tx', false],
    ['/private/tmp', false],
    ['/tmp', false],
    [RELOCATED, false],
    ['/home/runner/work/_temp', false],
  ])('%s → %s', (dir, cleaned) => {
    expect(isDirhelperCleaned(dir)).toBe(cleaned);
  });
});

describe('selectSuiteBase', () => {
  it('relocates on macOS when os.tmpdir() is the dirhelper-cleaned T dir', () => {
    expect(selectSuiteBase({ platform: 'darwin', tmp: T, home: HOME })).toEqual({ dir: RELOCATED, relocated: true });
  });

  it('honours a TMPDIR set outside the cleaner’s scope on macOS', () => {
    expect(selectSuiteBase({ platform: 'darwin', tmp: '/Volumes/scratch/t', home: HOME })).toEqual({
      dir: '/Volumes/scratch/t',
      relocated: false,
    });
  });

  it.each(['linux', 'win32'] as const)('keeps os.tmpdir() on %s, whatever the path looks like', (platform) => {
    expect(selectSuiteBase({ platform, tmp: '/tmp', home: HOME })).toEqual({ dir: '/tmp', relocated: false });
    expect(selectSuiteBase({ platform, tmp: T, home: HOME })).toEqual({ dir: T, relocated: false });
  });

  it('the relocated base is itself outside the cleaner’s scope', () => {
    expect(isDirhelperCleaned(selectSuiteBase({ platform: 'darwin', tmp: T, home: HOME }).dir)).toBe(false);
  });
});

describe('suiteBase on this host', () => {
  it('exists, is a real path, and is outside the cleaner’s scope', () => {
    const base = suiteBase();
    expect(existsSync(base.dir)).toBe(true);
    expect(realpathSync.native(base.dir)).toBe(base.dir);
    expect(isDirhelperCleaned(base.dir)).toBe(false);
    expect(base.relocated).toBe(base.dir !== realpathSync.native(tmpdir()));
  });

  it('roots a scenario dir in it, under a name recording this pid', async () => {
    const scenario = await makeScenarioDir('suite-base-probe');
    const root = path.dirname(scenario);
    expect(path.dirname(root)).toBe(suiteBase().dir);
    expect(ownerPid(path.basename(root))).toBe(process.pid);
    expect(isDirhelperCleaned(scenario)).toBe(false);
  });
});

describe('probeCopyMethods leaves nothing in the base', () => {
  it('a process that only probes, as `vitest list` of workspace.unit.test.ts does, leaves no root behind', () => {
    const workspace = JSON.stringify(path.join(import.meta.dirname, 'workspace.ts'));
    const script =
      `void import(${workspace}).then(async ({ probeCopyMethods }) => {` +
      ' const methods = await probeCopyMethods();' +
      ' process.stdout.write(JSON.stringify({ pid: process.pid, methods }));' +
      ' });';
    const child = spawnSync('pnpm', ['exec', 'tsx', '--eval', script], { cwd: import.meta.dirname, encoding: 'utf-8' });
    expect(child.status, child.stderr).toBe(0);
    const { pid, methods } = JSON.parse(child.stdout) as { pid: number; methods: string[] };
    expect(methods).toContain('copy');
    const left = readdirSync(suiteBase().dir).filter((name) => ownerPid(name) === pid);
    expect(left).toEqual([]);
  }, 60_000);
});

describe('ownerPid', () => {
  it.each([
    ['cga-acceptance-4242-AbC9z1', 4242],
    [`${suiteRootPrefix(7)}xxxxxx`, 7],
    // Pre-#536 roots recorded no pid; anything else in the base is not a root.
    ['cga-acceptance-AbC9z1', undefined],
    ['cga-acceptance-fixture-9a5cdd88.json', undefined],
    ['cga-acceptance-4242-AbC9z1-extra', undefined],
    ['.trash', undefined],
  ])('%s → %s', (name, pid) => {
    expect(ownerPid(name)).toBe(pid);
  });
});

describe('isStaleSuiteRoot', () => {
  const now = 1_800_000_000_000;
  const check = (alive: boolean) => ({ now, self: 1, isAlive: () => alive });

  it('is stale when its process is gone', () => {
    expect(isStaleSuiteRoot({ name: 'cga-acceptance-99-aaaaaa', mtimeMs: now }, check(false))).toBe(true);
  });

  it('is kept while its process lives and it is younger than the age cap', () => {
    const mtimeMs = now - STALE_ROOT_MAX_AGE_MS + 1000;
    expect(isStaleSuiteRoot({ name: 'cga-acceptance-99-aaaaaa', mtimeMs }, check(true))).toBe(false);
  });

  it('is stale past the age cap even when its pid answers (a reused pid)', () => {
    const mtimeMs = now - STALE_ROOT_MAX_AGE_MS - 1000;
    expect(isStaleSuiteRoot({ name: 'cga-acceptance-99-aaaaaa', mtimeMs }, check(true))).toBe(true);
  });

  it('never touches this process’s own root or a name recording no pid', () => {
    expect(isStaleSuiteRoot({ name: 'cga-acceptance-1-aaaaaa', mtimeMs: 0 }, check(false))).toBe(false);
    expect(isStaleSuiteRoot({ name: 'cga-acceptance-aaaaaa', mtimeMs: 0 }, check(false))).toBe(false);
  });
});

describe('processIsAlive', () => {
  it('answers for this process and not for one that has exited', () => {
    expect(processIsAlive(process.pid)).toBe(true);
    // launchd / init: another user's process unless the run is root, where kill(1, 0) succeeds. Either way, alive.
    expect(processIsAlive(1)).toBe(true);
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {
      encoding: 'utf-8',
    });
    expect(processIsAlive(Number(child.stdout))).toBe(false);
  });
});

describe('reapStaleSuiteRoots', () => {
  const made: string[] = [];
  afterAll(async () => {
    await cleanupAll();
    await Promise.all(made.map((d) => rm(d, { recursive: true, force: true })));
  });

  it('moves out a dead run’s and an over-age root, keeps a live one, this run’s and anything unattributed', async () => {
    // Named like this process's root, so a crash before `afterAll` leaves a dir a later run reaps.
    const base = await mkdtemp(path.join(suiteBase().dir, suiteRootPrefix(process.pid)));
    made.push(base);
    const dead = 'cga-acceptance-111-aaaaaa';
    const old = 'cga-acceptance-222-bbbbbb';
    const live = 'cga-acceptance-333-cccccc';
    const own = `${suiteRootPrefix(process.pid)}dddddd`;
    const legacy = 'cga-acceptance-eeeeee';
    for (const name of [dead, old, live, own, legacy]) {
      await mkdir(path.join(base, name, 'scenario', 'node_modules'), { recursive: true });
      await writeFile(path.join(base, name, 'scenario', 'node_modules', 'index.js'), '');
    }
    await writeFile(path.join(base, 'cga-acceptance-444-ffffff'), 'a file, not a root');
    const longAgo = new Date(Date.now() - STALE_ROOT_MAX_AGE_MS - 60_000);
    await utimes(path.join(base, old), longAgo, longAgo);

    const isAlive = (pid: number): boolean => pid === 222 || pid === 333;
    const reapedBefore = copyStats().reaped;
    const moved = await reapStaleSuiteRoots(base, { isAlive });

    expect(moved.sort()).toEqual([dead, old]);
    expect((await readdir(base)).sort()).toEqual(['cga-acceptance-444-ffffff', legacy, live, own].sort());
    // The reap runs in the background; `cleanupAll` drains it and removes this process's root, `.trash` included.
    await cleanupAll();
    expect(copyStats().reaped - reapedBefore).toBe(2);
  });

  it('moves nothing when nothing is stale', async () => {
    const base = await mkdtemp(path.join(suiteBase().dir, suiteRootPrefix(process.pid)));
    made.push(base);
    expect(await reapStaleSuiteRoots(base, { isAlive: () => true })).toEqual([]);
  });
});
