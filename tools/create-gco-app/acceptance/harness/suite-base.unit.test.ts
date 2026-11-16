/**
 * Where the acceptance suite roots its scaffolds, and which roots a later run reaps (gco-devkit#536).
 *
 * The root selection is a pure function of platform and `os.tmpdir()`, so every cell of that table is
 * driven here, on any host. The reap is driven on the real base `suiteBase()` picks on this host, in a fake base
 * made beside it, so the rename into this process's `.trash` crosses no volume.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  isDirhelperCleaned,
  isStaleSuiteRoot,
  ownerPid,
  parseElapsedMs,
  PID_START_SLACK_MS,
  processIsAlive,
  nodeModulesAbove,
  processStartedAtMs,
  refuseNodeModulesAboveBase,
  RELOCATED_BASE_NAME,
  selectSuiteBase,
  suiteBase,
  suiteRootPrefix,
} from './suite-base.js';
import {
  cleanupAll,
  copyStats,
  makeProbeTree,
  makeScenarioDir,
  reapStaleSuiteRoots,
  reapStaleSuiteRootsIfRelocated,
} from './workspace.js';

const B = '/private/var/folders/7w/ms0sfyh12b90z7np9fpsz6hm0000gn';
const T = `${B}/T`;
const RELOCATED = `${B}/C/gco-devkit-acceptance`;

describe('isDirhelperCleaned — the scope of dirhelper’s calendar run', () => {
  it.each([
    [T, true],
    [`${T}/cga-acceptance-1-abcdef/x`, true],
    ['/var/folders/7w/ms0sfyh12b90z7np9fpsz6hm0000gn/T', true],
    ['/private/var/folders/7w/ms0sfyh12b90z7np9fpsz6hm0000gn/TemporaryItems/x', true],
    // `C` and `0` are outside the calendar run's scope.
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
    expect(selectSuiteBase({ platform: 'darwin', tmp: T })).toEqual({ dir: RELOCATED, relocated: true });
  });

  it.each([
    [`${T}/nested`, RELOCATED],
    [`${B}/TemporaryItems`, RELOCATED],
    ['/var/folders/ab/cd/T', '/var/folders/ab/cd/C/gco-devkit-acceptance'],
  ])('relocates %s into the same user’s cache dir, %s', (tmp, dir) => {
    expect(selectSuiteBase({ platform: 'darwin', tmp })).toEqual({ dir, relocated: true });
  });

  it('honours a TMPDIR set outside the cleaner’s scope on macOS', () => {
    expect(selectSuiteBase({ platform: 'darwin', tmp: '/Volumes/scratch/t' })).toEqual({
      dir: '/Volumes/scratch/t',
      relocated: false,
    });
  });

  it.each(['linux', 'win32'] as const)('keeps os.tmpdir() on %s, whatever the path looks like', (platform) => {
    expect(selectSuiteBase({ platform, tmp: '/tmp' })).toEqual({ dir: '/tmp', relocated: false });
    expect(selectSuiteBase({ platform, tmp: T })).toEqual({ dir: T, relocated: false });
  });

  it('the relocated base is itself outside the cleaner’s scope', () => {
    expect(isDirhelperCleaned(selectSuiteBase({ platform: 'darwin', tmp: T }).dir)).toBe(false);
  });
});

describe('node_modules in or above the base', () => {
  const at =
    (...dirs: string[]) =>
    (file: string): boolean =>
      dirs.map((dir) => path.join(dir, 'node_modules')).includes(file);

  it.each([
    ['the base itself', RELOCATED],
    ['an ancestor', '/private/var/folders'],
    ['the filesystem root', '/'],
  ])('finds one in %s', (_where, dir) => {
    expect(nodeModulesAbove(RELOCATED, at(dir))).toBe(path.join(dir, 'node_modules'));
  });

  it('finds none when no directory on the path holds one, and ignores one below the base or off its path', () => {
    expect(nodeModulesAbove(RELOCATED, at(`${RELOCATED}/cga-acceptance-1-abcdef`, '/Users/someone'))).toBeUndefined();
  });

  it('reads the real filesystem by default, counting only directories', async () => {
    const top = await mkdtemp(path.join(tmpdir(), 'nm-above-'));
    try {
      const deep = path.join(top, 'a', 'b');
      await mkdir(deep, { recursive: true });
      await mkdir(path.join(top, 'node_modules'));
      expect(nodeModulesAbove(deep)).toBe(path.join(top, 'node_modules'));
      // A regular file named node_modules is no module directory: Node resolves nothing through it.
      const fileOnly = path.join(top, 'f', 'g');
      await mkdir(fileOnly, { recursive: true });
      await writeFile(path.join(top, 'f', 'node_modules'), '');
      expect(nodeModulesAbove(fileOnly)).toBe(path.join(top, 'node_modules'));
    } finally {
      await rm(top, { recursive: true, force: true });
    }
  });

  it('refuses a relocated base, naming the node_modules and the way out', () => {
    expect(() => refuseNodeModulesAboveBase({ dir: RELOCATED, relocated: true }, at('/private'))).toThrow(
      /^\/private\/node_modules is in or above the acceptance suite base .*Move it, or set TMPDIR/,
    );
  });

  it('passes a relocated base with none above it, and never judges an unrelocated os.tmpdir()', () => {
    expect(() => refuseNodeModulesAboveBase({ dir: RELOCATED, relocated: true }, at('/Users/someone'))).not.toThrow();
    expect(() => refuseNodeModulesAboveBase({ dir: '/tmp', relocated: false }, () => true)).not.toThrow();
  });
});

describe('suiteBase on this host', () => {
  it('exists, is a real path, and is outside the cleaner’s scope', () => {
    const base = suiteBase();
    expect(existsSync(base.dir)).toBe(true);
    expect(realpathSync.native(base.dir)).toBe(base.dir);
    expect(isDirhelperCleaned(base.dir)).toBe(false);
  });

  // The exact base for this host's platform and temp dir: on Linux CI this proves `os.tmpdir()` is kept, on a Mac
  // whose temp dir is the cleaned T dir it proves the relocation.
  it('is os.tmpdir() unless this is macOS with os.tmpdir() in the cleaner’s scope', () => {
    const tmp = realpathSync.native(tmpdir());
    const relocated = process.platform === 'darwin' && isDirhelperCleaned(tmp);
    const base = suiteBase();
    expect(base.relocated).toBe(relocated);
    // macOS names the user's cache dir itself: an oracle independent of the path arithmetic under test.
    const cacheDir = (): string =>
      realpathSync.native(spawnSync('getconf', ['DARWIN_USER_CACHE_DIR'], { encoding: 'utf-8' }).stdout.trim());
    expect(base.dir).toBe(relocated ? path.join(cacheDir(), RELOCATED_BASE_NAME) : tmp);
  });

  it('roots a scenario dir in it, under a name recording this pid', async () => {
    const scenario = await makeScenarioDir('suite-base-probe');
    const root = path.dirname(scenario);
    expect(path.dirname(root)).toBe(suiteBase().dir);
    expect(ownerPid(path.basename(root))).toBe(process.pid);
    expect(isDirhelperCleaned(scenario)).toBe(false);
  });

  it('names the copy-method probe dir like a root of this pid, so a crash mid-probe leaves a reapable dir', async () => {
    const probe = await makeProbeTree();
    try {
      expect(path.dirname(probe)).toBe(suiteBase().dir);
      expect(ownerPid(path.basename(probe))).toBe(process.pid);
    } finally {
      await rm(probe, { recursive: true, force: true });
    }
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
    ['old-cga-acceptance-4242-AbC9z1', undefined],
    ['.trash', undefined],
  ])('%s → %s', (name, pid) => {
    expect(ownerPid(name)).toBe(pid);
  });
});

describe('isStaleSuiteRoot', () => {
  const born = 1_800_000_000_000;
  const name = 'cga-acceptance-99-aaaaaa';
  const check = (alive: boolean, startedAtMs?: number) => ({
    self: 1,
    isAlive: () => alive,
    startedAtMs: () => startedAtMs,
  });

  it('is stale when its process is gone', () => {
    expect(isStaleSuiteRoot({ name, birthtimeMs: born }, check(false))).toBe(true);
  });

  // A run's shared-scaffold root is not touched after setup, and a laptop may sleep for days mid-run.
  it('is kept while the process that made it lives, however old the root is', () => {
    const yearsAgo = born - 3 * 365 * 24 * 60 * 60 * 1000;
    expect(isStaleSuiteRoot({ name, birthtimeMs: born }, check(true, yearsAgo))).toBe(false);
    expect(isStaleSuiteRoot({ name, birthtimeMs: born }, check(true, born - 1))).toBe(false);
    // `ps` elapsed time is whole seconds, so a maker may read as starting up to the slack after its root.
    expect(isStaleSuiteRoot({ name, birthtimeMs: born }, check(true, born + PID_START_SLACK_MS))).toBe(false);
  });

  it('is stale when the process now holding its pid started after the root was born (a reused pid)', () => {
    expect(isStaleSuiteRoot({ name, birthtimeMs: born }, check(true, born + PID_START_SLACK_MS + 1))).toBe(true);
    expect(isStaleSuiteRoot({ name, birthtimeMs: born }, check(true, born + 60_000))).toBe(true);
  });

  it('is kept when a live pid’s start time cannot be read', () => {
    expect(isStaleSuiteRoot({ name, birthtimeMs: born }, check(true, undefined))).toBe(false);
  });

  it('never touches this process’s own root or a name recording no pid', () => {
    expect(isStaleSuiteRoot({ name: 'cga-acceptance-1-aaaaaa', birthtimeMs: 0 }, check(false))).toBe(false);
    expect(isStaleSuiteRoot({ name: 'cga-acceptance-aaaaaa', birthtimeMs: 0 }, check(false))).toBe(false);
  });
});

describe('parseElapsedMs — ps -o etime=', () => {
  it.each([
    ['00:07', 7_000],
    ['  12:34\n', (12 * 60 + 34) * 1000],
    ['01:02:03', ((1 * 60 + 2) * 60 + 3) * 1000],
    ['3-04:05:06', (((3 * 24 + 4) * 60 + 5) * 60 + 6) * 1000],
    ['', undefined],
    ['7', undefined],
    ['abc', undefined],
  ])('%j → %s', (etime, ms) => {
    expect(parseElapsedMs(etime)).toBe(ms);
  });
});

describe('processStartedAtMs', () => {
  it('reads this process’s start: before now, and before anything it made', async () => {
    const started = processStartedAtMs(process.pid);
    expect(started).toBeDefined();
    expect(started).toBeLessThanOrEqual(Date.now());
    const scenario = await makeScenarioDir('suite-base-started');
    const { birthtimeMs } = await stat(path.dirname(scenario));
    expect(started).toBeLessThanOrEqual(birthtimeMs + PID_START_SLACK_MS);
  });

  // Seconds after spawn, so a start time read as "now", or with the elapsed time in the wrong unit, is seconds off.
  it('reads a running child’s start to within a second and a half of its spawn', async () => {
    const child = spawn('sleep', ['30'], { stdio: 'ignore' });
    const spawnedAt = Date.now();
    try {
      await new Promise((resolve) => setTimeout(resolve, 3200));
      const started = processStartedAtMs(child.pid!);
      expect(started).toBeDefined();
      expect(Math.abs(started! - spawnedAt)).toBeLessThanOrEqual(1500);
    } finally {
      child.kill();
    }
  }, 15_000);

  it('is undefined for a process that has exited', () => {
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {
      encoding: 'utf-8',
    });
    expect(processStartedAtMs(Number(child.stdout))).toBeUndefined();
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

  /** A fake base beside the real roots, named like this process's root so a crash leaves a dir a later run reaps. */
  async function fakeBase(entries: readonly string[]): Promise<string> {
    const base = await mkdtemp(path.join(suiteBase().dir, suiteRootPrefix(process.pid)));
    made.push(base);
    for (const name of entries) {
      await mkdir(path.join(base, name, 'scenario', 'node_modules'), { recursive: true });
      await writeFile(path.join(base, name, 'scenario', 'node_modules', 'index.js'), '');
    }
    return base;
  }

  it('moves out a dead run’s and a reused pid’s root, keeps a live maker’s, this run’s and anything unattributed', async () => {
    const dead = 'cga-acceptance-111-aaaaaa';
    const reused = 'cga-acceptance-222-bbbbbb';
    const live = 'cga-acceptance-333-cccccc';
    const own = `${suiteRootPrefix(process.pid)}dddddd`;
    const legacy = 'cga-acceptance-eeeeee';
    // 333's maker started a second before its root, as a live run's does; its root's real birthtime decides.
    const liveMakerStarted = Date.now() - 1000;
    const base = await fakeBase([dead, reused, live, own, legacy]);
    await writeFile(path.join(base, 'cga-acceptance-444-ffffff'), 'a file, not a root');

    const isAlive = (pid: number): boolean => pid === 222 || pid === 333;
    // 222 started an hour from now, after its root: a reused pid.
    const startedAtMs = (pid: number): number | undefined =>
      pid === 222 ? Date.now() + 3_600_000 : pid === 333 ? liveMakerStarted : undefined;
    const reapedBefore = copyStats().reaped;
    const moved = await reapStaleSuiteRoots(base, { isAlive, startedAtMs });

    expect(moved.sort()).toEqual([dead, reused]);
    expect((await readdir(base)).sort()).toEqual(['cga-acceptance-444-ffffff', legacy, live, own].sort());
    // The reap runs in the background; `cleanupAll` drains it and removes this process's root, `.trash` included.
    await cleanupAll();
    expect(copyStats().reaped - reapedBefore).toBe(2);
  });

  it('moves nothing when nothing is stale', async () => {
    const base = await fakeBase(['cga-acceptance-333-cccccc']);
    expect(await reapStaleSuiteRoots(base, { isAlive: () => true, startedAtMs: () => 0 })).toEqual([]);
  });

  it('leaves a root it cannot move in place, names it on stderr, and neither counts nor reaps it', async () => {
    const blocked = 'cga-acceptance-111-aaaaaa';
    const raced = 'cga-acceptance-222-bbbbbb';
    const base = await fakeBase([blocked, raced]);
    const rename = (from: string): Promise<void> => {
      const code = path.basename(from) === blocked ? 'EXDEV' : 'ENOENT';
      return Promise.reject(Object.assign(new Error(`${code}: cannot move ${from}`), { code }));
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const reapedBefore = copyStats().reaped;
      expect(await reapStaleSuiteRoots(base, { isAlive: () => false, rename })).toEqual([]);
      await cleanupAll();
      expect(copyStats().reaped - reapedBefore).toBe(0);
      // Another run moving the root first (ENOENT) is not worth a warning; anything else is.
      expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
        expect.stringContaining(`could not move stale suite root ${blocked} aside`),
      ]);
      expect((await readdir(base)).sort()).toEqual([blocked, raced]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('reapStaleSuiteRootsIfRelocated — the global-setup reap', () => {
  const made: string[] = [];
  afterAll(async () => {
    await cleanupAll();
    await Promise.all(made.map((d) => rm(d, { recursive: true, force: true })));
  });

  async function baseWithDeadRoot(): Promise<{ dir: string; dead: string }> {
    const dir = await mkdtemp(path.join(suiteBase().dir, suiteRootPrefix(process.pid)));
    made.push(dir);
    const dead = 'cga-acceptance-111-aaaaaa';
    await mkdir(path.join(dir, dead));
    return { dir, dead };
  }

  it('reaps a relocated base', async () => {
    const { dir, dead } = await baseWithDeadRoot();
    expect(await reapStaleSuiteRootsIfRelocated({ dir, relocated: true }, { isAlive: () => false })).toEqual([dead]);
    expect(await readdir(dir)).toEqual([]);
  });

  it('never reaps os.tmpdir(), where the platform cleans and a pid may belong to another container', async () => {
    const { dir, dead } = await baseWithDeadRoot();
    expect(await reapStaleSuiteRootsIfRelocated({ dir, relocated: false }, { isAlive: () => false })).toEqual([]);
    expect(await readdir(dir)).toEqual([dead]);
  });
});
