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
  /** The error code a call answers with, by the call and its path. */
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

  it('is refused for its devices before its source’s directory is asked about', async () => {
    disk.refused.set('write /a', 'EACCES');
    expect(await renamed('f', '/b/g')).toBe('unknown EXDEV');
    expect(disk.changes).toEqual([]);
  });

  it('a rename within one device is carried out', async () => {
    disk.entries.set('/a/g', file(11, 1, 'G'));
    expect(await renamed('f', 'g')).toBe('ok');
    expect(disk.changes).toEqual(['rm /a/g', 'rename /a/f /a/g']);
    expect(disk.entries.get('/a/g')).toMatchObject({ text: 'F' });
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

  it('a missing source in a read-only file system answers not_found: the source is looked at first', async () => {
    disk.refused.set('write /a', 'EROFS');
    expect(await renamed('none', 'g')).toBe('not_found ENOENT');
  });
});

describe('a rename that fails part-way', () => {
  it('leaves the steps done until then: the destination’s file is gone, and the source keeps its name', async () => {
    disk.entries.set('/a/g', file(11, 1, 'G'));
    disk.refused.set('rename /a/f', 'EIO');
    expect(await renamed('f', 'g')).toBe('unknown EIO');
    expect(disk.changes).toEqual(['rm /a/g', 'rename /a/f /a/g']);
    expect(disk.entries.has('/a/g')).toBe(false);
    expect(disk.entries.get('/a/f')).toMatchObject({ text: 'F' });
  });

  it('leaves a directory half moved', async () => {
    disk.entries.set('/a/d/y', file(13, 1, 'Y'));
    disk.refused.set('rename /a/d/y', 'EIO');
    expect(await renamed('d', 'moved')).toBe('unknown EIO');
    expect(disk.entries.get('/a/moved/x')).toMatchObject({ text: 'X' });
    expect(disk.entries.get('/a/d/y')).toMatchObject({ text: 'Y' });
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
