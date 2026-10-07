// Pi's edge environment over a file system this file makes up: two devices, a read-only one, a directory closed to
// writing whoever asks. A test cannot mount these, and CI runs as the superuser, whom no permission stops, so
// src/runtime-fs.ts is replaced by a small file system in memory that refuses as an operating system does.
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EdgeExecutionEnv } from '../../src/harnesses/pi/env-edge.js';

interface Entry {
  readonly kind: 'file' | 'dir' | 'link';
  readonly ino: number;
  readonly dev: number;
  readonly text?: string;
}

const disk = vi.hoisted(() => ({
  entries: new Map<string, Entry>(),
  /** Every call that would change a file, in order. */
  changes: [] as string[],
  /** The error code a call answers with, by the call and its path; `rename onto` is by a rename's destination. */
  refused: new Map<string, string>(),
}));

vi.mock('../../src/runtime-fs.js', () => {
  const failure = (code: string, what: string): Error =>
    Object.assign(new Error(`${code}: ${what}`), { code });
  const refuse = (call: string, path: string): void => {
    const code = disk.refused.get(`${call} ${path}`);
    if (code !== undefined) throw failure(code, `${call} '${path}'`);
  };
  const entry = (path: string): Entry => {
    const found = disk.entries.get(path);
    if (found === undefined) throw failure('ENOENT', `no such file or directory, '${path}'`);
    return found;
  };
  const parent = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
  const change = (call: string, ...paths: string[]): void => {
    disk.changes.push(`${call} ${paths.join(' ')}`);
    refuse(call, paths[0]!);
  };
  const stats = (found: Entry): object => ({
    ino: found.ino,
    dev: found.dev,
    size: found.text?.length ?? 0,
    mtimeMs: 0,
    isFile: () => found.kind === 'file',
    isDirectory: () => found.kind === 'dir',
    isSymbolicLink: () => found.kind === 'link',
  });
  const unused = (name: string) => (): never => {
    throw new Error(`the made-up file system has no ${name}`);
  };
  return {
    pathsAreUrls: () => false,
    lstatSync: (path: string) => stats(entry(path)),
    readdirSync: (path: string) =>
      [...disk.entries.keys()]
        .filter((each) => each !== '/' && parent(each) === path)
        .map((each) => each.slice(each.lastIndexOf('/') + 1)),
    readlinkSync: (path: string) => entry(path).text,
    canWriteSync: (path: string) => {
      refuse('write', path);
    },
    renameSync: (from: string, to: string) => {
      change('rename', from, to);
      refuse('rename onto', to);
      const moved = entry(from);
      // An operating system moves an entry within one device only.
      if (moved.dev !== entry(parent(to)).dev) throw failure('EXDEV', 'cross-device link');
      disk.entries.delete(from);
      disk.entries.set(to, moved);
    },
    rmSync: (path: string) => {
      change('rm', path);
      disk.entries.delete(path);
    },
    rmdirSync: (path: string) => {
      change('rmdir', path);
      disk.entries.delete(path);
    },
    mkdirSync: (path: string) => {
      change('mkdir', path);
      disk.entries.set(path, { kind: 'dir', ino: 100, dev: entry(parent(path)).dev });
    },
    symlinkSync: (target: string, path: string) => {
      change('symlink', path);
      disk.entries.set(path, {
        kind: 'link',
        ino: 101,
        dev: entry(parent(path)).dev,
        text: target,
      });
    },
    writeFileSync: (path: string, text: string) => {
      change('writeFile', path);
      disk.entries.set(path, { kind: 'file', ino: 102, dev: entry(parent(path)).dev, text });
    },
    utimesSync: () => undefined,
    ...Object.fromEntries(
      [
        ...['appendFileSync', 'closeSync', 'fstatSync', 'fsyncSync', 'ftruncateSync', 'openSync'],
        ...['readFileSync', 'readSync'],
      ].map((name) => [name, unused(name)]),
    ),
  };
});

const context = BACKGROUND_CONTEXT;
const dir = (ino: number, dev: number): Entry => ({ kind: 'dir', ino, dev });
const file = (ino: number, dev: number, text: string): Entry => ({ kind: 'file', ino, dev, text });

/** Device 1 at `/a`, device 2 mounted at `/b`: a file in each, and a link and a full directory in the first. */
function twoDevices(): void {
  disk.entries.clear();
  disk.changes.length = 0;
  disk.refused.clear();
  for (const [path, entry] of [
    ['/', dir(2, 1)],
    ['/a', dir(3, 1)],
    ['/a/f', file(4, 1, 'F')],
    ['/a/l', { kind: 'link', ino: 5, dev: 1, text: '/a/f' }],
    ['/a/d', dir(6, 1)],
    ['/a/d/x', file(7, 1, 'X')],
    ['/a/e', dir(8, 1)],
    ['/b', dir(2, 2)],
    ['/b/g', file(4, 2, 'G')],
    ['/b/d', dir(9, 2)],
  ] as const)
    disk.entries.set(path, entry);
}

const env = (): EdgeExecutionEnv => new EdgeExecutionEnv({ cwd: '/a', tmp: '/a/tmp' });

/** A name the environment makes up: a UUID. */
const FRESH = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
/** `steps`, each a pattern for one whole change, as what `disk.changes` is to equal. */
const matching = (...steps: string[]): unknown[] =>
  steps.map((step): unknown => expect.stringMatching(new RegExp(`^${step}$`)));
/** The paths of the entries, but for `/` and the two devices' own. */
const paths = (): string[] => [...disk.entries.keys()].sort();

async function renamed(from: string, to: string): Promise<string> {
  const result = await env().renameFile(from, to, context);
  return result.ok ? 'ok' : `${result.error.code} ${result.error.message.split(':')[0]!}`;
}

beforeEach(twoDevices);

describe('a rename across two devices', () => {
  it.each([
    ['a file onto a file', 'f', '/b/g'],
    ['a file onto a missing path', 'f', '/b/new'],
    ['a link onto a file', 'l', '/b/g'],
    ['a link onto a missing path', 'l', '/b/new'],
    ['a full directory onto a missing path', 'd', '/b/new'],
    ['a full directory onto an empty directory', 'd', '/b/d'],
    ['an empty directory onto an empty directory', 'e', '/b/d'],
    ['a file onto a directory', 'f', '/b/d'],
    ['a directory onto a file', 'd', '/b/g'],
  ])(
    '%s is refused as the Node environment refuses it, and nothing is touched',
    async (_, from, to) => {
      const before = new Map(disk.entries);
      expect(await renamed(from, to)).toBe('unknown EXDEV');
      expect(disk.changes).toEqual([]);
      expect(disk.entries).toEqual(before);
    },
  );

  it('the root directory moved is refused, as unknown onto another device and as invalid within its own, and nothing is touched', async () => {
    const before = new Map(disk.entries);
    // The refusal of two devices comes before the one of a directory moved into itself.
    expect(await renamed('/', '/b/new')).toBe('unknown EXDEV');
    expect(await renamed('/', '/a/new')).toBe('invalid EINVAL');
    expect(await renamed('/', 'new')).toBe('invalid EINVAL');
    expect(disk.changes).toEqual([]);
    expect(disk.entries).toEqual(before);
  });

  it('is refused for its devices before its source’s directory is asked about', async () => {
    disk.refused.set('write /a', 'EACCES');
    expect(await renamed('f', '/b/g')).toBe('unknown EXDEV');
    expect(disk.changes).toEqual([]);
  });

  it('a file onto a file within one device goes beside the destination first, and only then is that removed', async () => {
    disk.entries.set('/a/g', file(11, 1, 'G'));
    expect(await renamed('f', 'g')).toBe('ok');
    expect(disk.changes).toEqual(
      matching(`rename /a/f /a/${FRESH}`, 'rm /a/g', `rename /a/${FRESH} /a/g`),
    );
    expect(disk.entries.get('/a/g')).toMatchObject({ text: 'F' });
    expect(disk.entries.has('/a/f')).toBe(false);
  });

  it('a file onto a missing path is one rename', async () => {
    expect(await renamed('f', 'new')).toBe('ok');
    expect(disk.changes).toEqual(['rename /a/f /a/new']);
  });

  it('a missing source answers not_found, whatever device the destination is on', async () => {
    expect(await renamed('none', '/b/g')).toBe('not_found ENOENT');
    expect(disk.changes).toEqual([]);
  });

  it('two entries with one number on two devices are two entries', async () => {
    // `/b` is where device 2 is mounted: its number is the root's, 2, on its own device. An empty directory of
    // device 1 with that number moves onto an empty directory the mount holds, entry by entry: were the two taken
    // for one entry, the file system's own rename would be asked.
    disk.entries.set('/a/two', dir(9, 1));
    disk.entries.set('/a/m', dir(9, 2));
    expect(await renamed('two', 'm')).toBe('ok');
    expect(disk.changes).toEqual(['rmdir /a/two']);
  });
});

describe('a rename whose source’s directory cannot be written', () => {
  it.each([
    ['EROFS', 'unknown EROFS'],
    ['EACCES', 'permission_denied EACCES'],
    // `workerd` reports its own read-only directories as missing to the check.
    ['ENOENT', 'permission_denied EACCES'],
    ['EIO', 'unknown EIO'],
  ])('the check’s %s answers %s before the destination is touched', async (code, answer) => {
    disk.entries.set('/a/g', file(11, 1, 'G'));
    disk.refused.set('write /a', code);
    expect(await renamed('f', 'g')).toBe(answer);
    expect(disk.changes).toEqual([]);
    expect(disk.entries.get('/a/g')).toMatchObject({ text: 'G' });
  });

  it('the check’s EACCES refuses an empty directory moved to a missing path, and nothing is changed', async () => {
    disk.refused.set('write /a', 'EACCES');
    const before = new Map(disk.entries);
    expect(await renamed('e', 'gone')).toBe('permission_denied EACCES');
    expect(disk.changes).toEqual([]);
    expect(disk.entries).toEqual(before);
  });

  it.each([
    ['the source’s', '/a'],
    ['the destination’s', '/c'],
  ])(
    'the check’s EACCES on %s directory alone refuses an empty directory moved to a missing path in a second directory',
    async (_, closed) => {
      // `/c` is a second directory of device 1: each check has a directory of its own to refuse.
      disk.entries.set('/c', dir(12, 1));
      disk.refused.set(`write ${closed}`, 'EACCES');
      const before = new Map(disk.entries);
      expect(await renamed('e', '/c/gone')).toBe('permission_denied EACCES');
      expect(disk.changes).toEqual([]);
      expect(disk.entries).toEqual(before);
    },
  );

  it('a missing source in a read-only file system answers not_found: the source is looked at first', async () => {
    disk.refused.set('write /a', 'EROFS');
    expect(await renamed('none', 'g')).toBe('not_found ENOENT');
  });
});

// Two mounts of one device, as two volumes of one disk are: the device numbers are equal, so the environment does
// not refuse first, and the system's rename between the two answers `EXDEV`.
describe('a rename between two mounts of one device', () => {
  beforeEach(() => {
    disk.entries.set('/m', dir(20, 1));
    disk.entries.set('/m/g', file(21, 1, 'G'));
    disk.entries.set('/m/lg', { kind: 'link', ino: 22, dev: 1, text: '/m/g' });
    disk.entries.set('/m/e', dir(23, 1));
    for (const path of ['/a/f', '/a/d/x']) disk.refused.set(`rename ${path}`, 'EXDEV');
  });

  it.each([
    ['a file onto a file', '/m/g'],
    ['a file onto a link to a file', '/m/lg'],
  ])('%s is refused with the system’s answer, and both are left as they were', async (_, to) => {
    const before = new Map(disk.entries);
    expect(await renamed('f', to)).toBe('unknown EXDEV');
    expect(disk.entries).toEqual(before);
    // The one step tried: the source into the destination's directory, under a fresh name.
    expect(disk.changes).toEqual([expect.stringMatching(`^rename /a/f /m/${FRESH}$`)]);
  });

  it('a file onto a missing path is refused with the system’s answer', async () => {
    const before = new Map(disk.entries);
    expect(await renamed('f', '/m/new')).toBe('unknown EXDEV');
    expect(disk.entries).toEqual(before);
  });

  it.each([
    ['l', '/m/new', ['symlink /m/new', 'rm /a/l']],
    ['e', '/m/new', ['mkdir /m/new', 'rmdir /a/e']],
    ['e', '/m/e', ['rmdir /a/e']],
  ])(
    'a link (l) or an empty directory (e) is moved, where the system’s rename refuses it: %s onto %s',
    async (from, to, steps) => {
      expect(await renamed(from, to)).toBe('ok');
      expect(disk.changes).toEqual(steps);
    },
  );

  it('a directory of links is moved, where the system’s rename refuses it: each link is made again', async () => {
    disk.entries.set('/a/k', dir(25, 1));
    disk.entries.set('/a/k/l1', { kind: 'link', ino: 26, dev: 1, text: '/a/f' });
    disk.entries.set('/a/k/sub', dir(27, 1));
    disk.entries.set('/a/k/sub/l2', { kind: 'link', ino: 28, dev: 1, text: 'nowhere' });
    expect(await renamed('k', '/m/new')).toBe('ok');
    expect(disk.changes).toEqual([
      'mkdir /m/new',
      'symlink /m/new/l1',
      'rm /a/k/l1',
      'mkdir /m/new/sub',
      'symlink /m/new/sub/l2',
      'rm /a/k/sub/l2',
      'rmdir /a/k/sub',
      'rmdir /a/k',
    ]);
    expect(disk.entries.get('/m/new/l1')).toMatchObject({ kind: 'link', text: '/a/f' });
    expect(disk.entries.get('/m/new/sub/l2')).toMatchObject({ kind: 'link', text: 'nowhere' });
    expect(paths().filter((path) => path.startsWith('/a/k'))).toEqual([]);
  });

  it('a directory holding a link and a file is half moved: the link is at the destination, the file is not', async () => {
    // The link is listed first, so it is moved before the file's refusal.
    disk.entries.delete('/a/d/x');
    disk.entries.set('/a/d/l', { kind: 'link', ino: 24, dev: 1, text: '/a/f' });
    disk.entries.set('/a/d/x', file(7, 1, 'X'));
    const count = disk.entries.size;
    expect(await renamed('d', '/m/new')).toBe('unknown EXDEV');
    expect(disk.entries.has('/m/new/l')).toBe(true);
    expect(disk.entries.has('/a/d/l')).toBe(false);
    expect(disk.entries.get('/a/d/x')).toMatchObject({ text: 'X' });
    // Every entry is under one name or the other: the directory made at the destination is the one more.
    expect(disk.entries.size).toBe(count + 1);
  });
});

describe('a rename that fails part-way', () => {
  it('a file whose first step is refused leaves both as they were', async () => {
    disk.entries.set('/a/g', file(11, 1, 'G'));
    disk.refused.set('rename /a/f', 'EIO');
    const before = new Map(disk.entries);
    expect(await renamed('f', 'g')).toBe('unknown EIO');
    expect(disk.entries).toEqual(before);
  });

  it('a file whose destination cannot be removed goes back under its name', async () => {
    disk.entries.set('/a/g', file(11, 1, 'G'));
    disk.refused.set('rm /a/g', 'EIO');
    const before = new Map(disk.entries);
    expect(await renamed('f', 'g')).toBe('unknown EIO');
    expect(disk.entries).toEqual(before);
    expect(disk.changes).toEqual(
      matching(`rename /a/f /a/${FRESH}`, 'rm /a/g', `rename /a/${FRESH} /a/f`),
    );
  });

  it('a file whose destination cannot be removed, and whose move back is refused too, stays under the fresh name', async () => {
    disk.entries.set('/a/g', file(11, 1, 'G'));
    disk.refused.set('rm /a/g', 'EIO');
    disk.refused.set('rename onto /a/f', 'EPERM');
    // The answer is the move back's refusal.
    expect(await renamed('f', 'g')).toBe('permission_denied EPERM');
    const left = paths().filter((path) => new RegExp(`^/a/${FRESH}$`).test(path));
    expect(left).toHaveLength(1);
    expect(disk.entries.get(left[0]!)).toMatchObject({ text: 'F' });
    expect(disk.entries.get('/a/g')).toMatchObject({ text: 'G' });
    expect(disk.entries.has('/a/f')).toBe(false);
  });

  it('a file whose last step is refused is under the fresh name beside the destination, which is gone', async () => {
    disk.entries.set('/a/g', file(11, 1, 'G'));
    disk.refused.set('rename onto /a/g', 'EIO');
    expect(await renamed('f', 'g')).toBe('unknown EIO');
    const left = paths().filter((path) => new RegExp(`^/a/${FRESH}$`).test(path));
    expect(left).toHaveLength(1);
    expect(disk.entries.get(left[0]!)).toMatchObject({ text: 'F' });
    expect(disk.entries.has('/a/g')).toBe(false);
    expect(disk.entries.has('/a/f')).toBe(false);
  });

  it('a link whose destination is removed and that cannot be made again keeps its name: the destination is gone', async () => {
    disk.entries.set('/a/g', file(11, 1, 'G'));
    disk.refused.set('symlink /a/g', 'EIO');
    expect(await renamed('l', 'g')).toBe('unknown EIO');
    expect(disk.entries.has('/a/g')).toBe(false);
    expect(disk.entries.get('/a/l')).toMatchObject({ kind: 'link' });
  });

  it.each([
    ['a missing path', 'new'],
    ['a file, which is replaced', 'g'],
  ])(
    'a link whose own removal is refused after it was made again is under both names: onto %s',
    async (_, to) => {
      disk.entries.set('/a/g', file(11, 1, 'G'));
      disk.refused.set('rm /a/l', 'EPERM');
      expect(await renamed('l', to)).toBe('permission_denied EPERM');
      expect(disk.entries.get('/a/l')).toMatchObject({ kind: 'link', text: '/a/f' });
      expect(disk.entries.get(`/a/${to}`)).toMatchObject({ kind: 'link', text: '/a/f' });
    },
  );

  it('leaves a directory half moved', async () => {
    disk.entries.set('/a/d/y', file(13, 1, 'Y'));
    // Listed after the refused entry: the move stops there.
    disk.entries.set('/a/d/z', file(14, 1, 'Z'));
    disk.refused.set('rename /a/d/y', 'EIO');
    expect(await renamed('d', 'moved')).toBe('unknown EIO');
    expect(disk.entries.get('/a/moved/x')).toMatchObject({ text: 'X' });
    expect(disk.entries.get('/a/d/y')).toMatchObject({ text: 'Y' });
    expect(disk.entries.get('/a/d/z')).toMatchObject({ text: 'Z' });
    expect(disk.entries.has('/a/moved/z')).toBe(false);
    expect(disk.entries.has('/a/d')).toBe(true);
  });
});

describe('a rename onto a path whose directory cannot be written', () => {
  it.each([
    ['EROFS', 'unknown EROFS'],
    ['EACCES', 'permission_denied EACCES'],
  ])(
    'the check’s %s answers %s, and a directory is not moved into the empty one there',
    async (code, answer) => {
      disk.entries.set('/a/e/into', dir(12, 1));
      disk.refused.set('write /a/e', code);
      const before = new Map(disk.entries);
      expect(await renamed('d', 'e/into')).toBe(answer);
      expect(disk.changes).toEqual([]);
      expect(disk.entries).toEqual(before);
    },
  );

  it('the check’s EACCES refuses an empty directory moved onto the empty one there, and nothing is changed', async () => {
    disk.entries.set('/a/h', dir(15, 1));
    disk.entries.set('/a/e/into', dir(12, 1));
    disk.refused.set('write /a/e', 'EACCES');
    const before = new Map(disk.entries);
    expect(await renamed('h', 'e/into')).toBe('permission_denied EACCES');
    expect(disk.changes).toEqual([]);
    expect(disk.entries).toEqual(before);
  });
});

describe('a rename where more than one directory cannot be written', () => {
  // The answer is the first refusal's: the source's directory, then the destination's, then the moved directory.
  it.each([
    ['the source’s directory before the destination’s', '/a', '/a/e'],
    ['the destination’s directory before the moved directory', '/a/e', '/a/d'],
  ])('asks about %s', async (_, first, second) => {
    disk.refused.set(`write ${first}`, 'EROFS');
    disk.refused.set(`write ${second}`, 'EACCES');
    expect(await renamed('d', 'e/into')).toBe('unknown EROFS');
    expect(disk.changes).toEqual([]);
  });
});

describe('a rename of a directory that is itself closed to writing', () => {
  it('a directory with entries is refused before anything is made at the destination', async () => {
    disk.refused.set('write /a/d', 'EACCES');
    const before = new Map(disk.entries);
    expect(await renamed('d', 'moved')).toBe('permission_denied EACCES');
    expect(disk.changes).toEqual([]);
    expect(disk.entries).toEqual(before);
  });

  it('an empty directory is moved: only the directories around it are written', async () => {
    disk.refused.set('write /a/e', 'EACCES');
    expect(await renamed('e', 'moved')).toBe('ok');
    expect(disk.changes).toEqual(['mkdir /a/moved', 'rmdir /a/e']);
  });

  // The Node environment refuses these two: the system's rename of a directory into another directory writes
  // the moved directory itself. The edge environment makes a new directory and removes the old one.
  it.each([
    ['a missing path', 'd/new', ['mkdir /a/d/new', 'rmdir /a/e']],
    ['an empty directory', 'd/into', ['rmdir /a/e']],
  ])('an empty directory is moved into another directory, onto %s', async (_, to, steps) => {
    disk.entries.set('/a/d/into', dir(32, 1));
    disk.refused.set('write /a/e', 'EACCES');
    expect(await renamed('e', to)).toBe('ok');
    expect(disk.changes).toEqual(steps);
    expect(disk.entries.has('/a/e')).toBe(false);
    expect(disk.entries.get(`/a/${to}`)).toMatchObject({ kind: 'dir' });
  });

  it('a directory that holds a closed, empty one is moved', async () => {
    disk.entries.set('/a/d/sub', dir(30, 1));
    disk.refused.set('write /a/d/sub', 'EACCES');
    expect(await renamed('d', 'moved')).toBe('ok');
    expect(paths().filter((path) => /^\/a\/(d|moved)/.test(path))).toEqual([
      '/a/moved',
      '/a/moved/sub',
      '/a/moved/x',
    ]);
  });

  it('a directory that holds a closed one with an entry is refused part-way, and what was made at the destination stays', async () => {
    disk.entries.set('/a/d/sub', dir(30, 1));
    disk.entries.set('/a/d/sub/y', file(31, 1, 'Y'));
    // What the system answers for an entry taken out of a directory that cannot be written.
    disk.refused.set('rename /a/d/sub/y', 'EACCES');
    disk.refused.set('write /a/d/sub', 'EACCES');
    expect(await renamed('d', 'moved')).toBe('permission_denied EACCES');
    expect(disk.entries.get('/a/moved/x')).toMatchObject({ text: 'X' });
    expect(disk.entries.has('/a/moved/sub')).toBe(true);
    expect(disk.entries.get('/a/d/sub/y')).toMatchObject({ text: 'Y' });
  });
});

describe('a missing directory in a read-only file system', () => {
  it.each([
    ['createDir', () => env().createDir('new/deep', undefined, context)],
    ['writeFile', () => env().writeFile('new/file.txt', 'x', context)],
  ])('%s answers unknown, the system’s EROFS', async (_, call) => {
    disk.refused.set('mkdir /a/new', 'EROFS');
    const result = await call();
    expect(result).toMatchObject({ ok: false, error: { code: 'unknown' } });
    expect(result.ok ? '' : result.error.message).toMatch(/^EROFS/);
    expect(disk.entries.has('/a/new')).toBe(false);
  });
});
