// Pi's edge environment over a file system this file makes up: a read-only one. A test cannot mount one, and CI runs
// as the superuser, whom no permission stops, so src/runtime-fs.ts is replaced by a small file system in memory that
// refuses as an operating system does.
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { describe, expect, it, vi } from 'vitest';

import { EdgeExecutionEnv } from '../../src/env-edge.js';

const disk = vi.hoisted(() => ({ dirs: new Set(['/', '/a']) }));

vi.mock('../../../agent/src/runtime-fs.js', () => {
  const failure = (code: string, what: string): Error =>
    Object.assign(new Error(`${code}: ${what}`), { code });
  const unused = (name: string) => (): never => {
    throw new Error(`the made-up file system has no ${name}`);
  };
  return {
    lstatSync: (path: string) => {
      if (!disk.dirs.has(path)) throw failure('ENOENT', `no such file or directory, '${path}'`);
      return { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
    },
    mkdirSync: (path: string) => {
      throw failure('EROFS', `read-only file system, mkdir '${path}'`);
    },
    ...Object.fromEntries(
      [
        ...['closeSync', 'fstatSync', 'openSync', 'readFileSync', 'readlinkSync', 'readSync'],
        ...['utimesSync', 'writeFileSync'],
      ].map((name) => [name, unused(name)]),
    ),
  };
});

describe('a missing directory in a read-only file system', () => {
  it('writeFile answers unknown, the system’s EROFS', async () => {
    const env = new EdgeExecutionEnv({ cwd: '/a' });
    const result = await env.writeFile('new/file.txt', 'x', BACKGROUND_CONTEXT);
    expect(result).toMatchObject({ ok: false, error: { code: 'unknown' } });
    expect(result.ok ? '' : result.error.message).toMatch(/^EROFS/);
    expect(disk.dirs).toEqual(new Set(['/', '/a']));
  });
});
