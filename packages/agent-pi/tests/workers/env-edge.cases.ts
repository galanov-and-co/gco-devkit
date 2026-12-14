// The cases for Pi's edge environment, written once and run twice: on Node (tests/unit/pi-env-edge.unit.test.ts)
// and in `workerd` (tests/workers/env-edge.workers.test.ts). Each method Pi's tools call has a case here, on real
// files under the root the caller names, and one case holds every other file method to `not_supported`; the setup uses
// `node:fs` alone, as the environment does.
//
// The last group holds the environment to `pi-durable`'s Node one: every row of tests/workers/env-matrix.ts (each
// method over each state of a path) must answer, and leave the files, as env-matrix.node.json records the Node
// environment did. On Node the caller hands that environment in and each row is measured on it again, so the record
// is checked where it can be; `AGENT_ENV_MATRIX_WRITE=1 pnpm exec vitest run tests/unit/pi-env-edge.unit.test.ts`
// writes it anew. What the edge environment answers differently by design has its own cases, under "what differs".
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context';
import type { ExecutionEnv, FileError, Result } from '@earendil-works/pi-durable/env';
import { createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { describe, expect, it } from 'vitest';

import { readInside, RunFolder } from '../../../agent/src/run-folder.js';
import { edgeFiles, EdgeExecutionEnv } from '../../src/env-edge.js';
import { measure, ROWS, type Measured } from './env-matrix.js';
import recorded from './env-matrix.node.json' with { type: 'json' };

/** What `pi-durable`'s Node environment answered for each row of the matrix, by the row's key. */
const NODE_ANSWERS: Readonly<Record<string, Measured>> = recorded;

/**
 * The methods Pi's tools call at the edge, each answering as the Node environment's does. Every other file method
 * answers `not_supported`, and `exec` `shell_unavailable` (tests/unit/pi-env-edge-calls.unit.test.ts holds Pi's own
 * code to this set).
 */
export const FAITHFUL = [
  'absolutePath',
  'joinPath',
  'readTextFile',
  'openBinaryReader',
  'writeFile',
  'fileInfo',
  'canonicalPath',
  'exists',
] as const;

export interface Where {
  /** The runtime the cases run in: `workerd` keeps no modification time of its own. */
  readonly runtime: 'node' | 'workerd';
  /** `pi-durable`'s Node environment working in a directory, where it can run: the matrix is measured on it too. */
  readonly reference?: (cwd: string) => ExecutionEnv;
}

const context = BACKGROUND_CONTEXT;
const aborted = withAbortSignal(AbortSignal.abort(), BACKGROUND_CONTEXT);

function valueOf<T>(result: Result<T, FileError>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function codeOf(result: Result<unknown, FileError>): string {
  return result.ok ? 'ok' : result.error.code;
}

/** Registers the cases. `root()` is a directory that exists and is the test's own. */
export function envEdgeCases(root: () => string, where: Where): void {
  let count = 0;
  /** A fresh directory for one case, and the environment working in it. */
  const fresh = (): { dir: string; env: ExecutionEnv } => {
    count += 1;
    const dir = `${root()}/case-${String(count)}`;
    mkdirSync(dir, { recursive: true });
    return { dir, env: new EdgeExecutionEnv({ cwd: dir }) };
  };

  describe('paths', () => {
    it('names its namespace and its working directory', () => {
      const { dir, env } = fresh();
      expect(env.id).toBe('edge:local');
      expect(env.cwd).toBe(dir);
    });

    it('absolutePath resolves a relative path in the working directory and normalizes an absolute one', async () => {
      const { dir, env } = fresh();
      expect(valueOf(await env.absolutePath('out.txt', context))).toBe(`${dir}/out.txt`);
      expect(valueOf(await env.absolutePath('./a/../b//c.txt', context))).toBe(`${dir}/b/c.txt`);
      expect(valueOf(await env.absolutePath('/x/./y/../z/', context))).toBe('/x/z');
      expect(valueOf(await env.absolutePath('/../..', context))).toBe('/');
      expect(valueOf(await env.absolutePath('', context))).toBe(dir);
    });

    it('absolutePath reads a file URL as its path, and a malformed one as an ordinary name', async () => {
      const { dir, env } = fresh();
      expect(valueOf(await env.absolutePath('file:///tmp/a%20b.txt', context))).toBe(
        '/tmp/a b.txt',
      );
      expect(valueOf(await env.absolutePath('file://%zz', context))).toBe(`${dir}/file:/%zz`);
    });

    it('joinPath joins and normalizes, keeping a relative result relative', async () => {
      const { env } = fresh();
      expect(valueOf(await env.joinPath(['a', 'b/', '../c'], context))).toBe('a/c');
      expect(valueOf(await env.joinPath(['/a', '', 'b'], context))).toBe('/a/b');
      expect(valueOf(await env.joinPath(['..', 'a'], context))).toBe('../a');
      expect(valueOf(await env.joinPath([], context))).toBe('.');
    });

    it('canonicalPath follows a link to the file it names', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/real.txt`, 'x');
      symlinkSync(`${dir}/real.txt`, `${dir}/link.txt`);
      const real = valueOf(await env.canonicalPath('real.txt', context));
      expect(valueOf(await env.canonicalPath('link.txt', context))).toBe(real);
      expect(real.endsWith('/real.txt')).toBe(true);
      expect(codeOf(await env.canonicalPath('none.txt', context))).toBe('not_found');
    });
  });

  describe('whole files', () => {
    it('writeFile makes the parent directories, and readTextFile reads it back', async () => {
      const { dir, env } = fresh();
      expect(codeOf(await env.writeFile('deep/er/out.txt', 'héllo\n', context))).toBe('ok');
      expect(readFileSync(`${dir}/deep/er/out.txt`, 'utf8')).toBe('héllo\n');
      expect(valueOf(await env.readTextFile('deep/er/out.txt', context))).toBe('héllo\n');
      expect(codeOf(await env.writeFile('bytes.bin', new Uint8Array([1, 2, 3]), context))).toBe(
        'ok',
      );
      expect([...readFileSync(`${dir}/bytes.bin`)]).toEqual([1, 2, 3]);
    });

    it('a read of a missing file is not_found, and of a directory is_directory', async () => {
      const { env } = fresh();
      expect(codeOf(await env.readTextFile('none.txt', context))).toBe('not_found');
      expect(codeOf(await env.readTextFile('.', context))).toBe('is_directory');
    });

    it('a write under a file is refused as not_directory', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/plain`, 'x');
      expect(codeOf(await env.writeFile('plain/under.txt', 'y', context))).not.toBe('ok');
    });

    if (where.runtime === 'workerd')
      it.each(['/', '/bundle', '/dev'])('workerd’s %s is closed to writing', async (closed) => {
        const { env } = fresh();
        const made = `${closed === '/' ? '' : closed}/agent-test-made`;
        expect(codeOf(await env.writeFile(`${made}/file.txt`, 'x', context))).toBe(
          'permission_denied',
        );
        expect(valueOf(await env.exists(made, context))).toBe(false);
      });

    it('a refused read of a missing file creates nothing', async () => {
      const { env } = fresh();
      expect(codeOf(await env.openBinaryReader('none.txt', undefined, context))).toBe('not_found');
      expect(valueOf(await env.exists('none.txt', context))).toBe(false);
    });
  });

  describe('metadata and directories', () => {
    it('fileInfo tells a file, a directory and a link apart, and does not follow the link', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/a.txt`, 'four');
      mkdirSync(`${dir}/sub`);
      symlinkSync(`${dir}/a.txt`, `${dir}/link`);
      expect(valueOf(await env.fileInfo('a.txt', context))).toMatchObject({
        name: 'a.txt',
        path: `${dir}/a.txt`,
        kind: 'file',
        size: 4,
      });
      expect(typeof valueOf(await env.fileInfo('a.txt', context)).mtimeMs).toBe('number');
      expect(valueOf(await env.fileInfo('sub', context)).kind).toBe('directory');
      expect(valueOf(await env.fileInfo('link', context)).kind).toBe('symlink');
      expect(codeOf(await env.fileInfo('none', context))).toBe('not_found');
    });

    it('exists is true for a file, false for a missing one', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/a.txt`, 'x');
      expect(valueOf(await env.exists('a.txt', context))).toBe(true);
      expect(valueOf(await env.exists('none.txt', context))).toBe(false);
    });
  });

  describe('readers', () => {
    it('openBinaryReader reads ranges, reports the file and scans its lines', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/data.txt`, 'zero\none\ntwo\n');
      const reader = valueOf(await env.openBinaryReader('data.txt', undefined, context));
      expect(valueOf(await reader.info(context))).toMatchObject({
        name: 'data.txt',
        kind: 'file',
        size: 13,
      });
      const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
      expect(decode(valueOf(await reader.read(5, 3, context)))).toBe('one');
      expect(decode(valueOf(await reader.read(9, 100, context)))).toBe('two\n');
      expect(valueOf(await reader.read(100, 4, context))).toHaveLength(0);
      expect(valueOf(await reader.read(0, 0, context))).toHaveLength(0);
      expect(codeOf(await reader.read(-1, 1, context))).toBe('invalid');
      expect(codeOf(await reader.read(0, 1.5, context))).toBe('invalid');
      const scan = valueOf(await reader.scanLines({ startLine: 1, endLine: 2 }, context));
      expect(scan).toMatchObject({ newlines: 3, start: 5, end: 8 });
      expect(codeOf(await reader.scanLines({ startLine: 2, endLine: 1 }, context))).toBe('invalid');
      expect(codeOf(await reader.info(aborted))).toBe('aborted');
      expect(codeOf(await reader.read(0, 1, aborted))).toBe('aborted');
      expect(codeOf(await reader.scanLines({ startLine: 0 }, aborted))).toBe('aborted');
      await reader.close(context);
      await reader.close(context);
      expect(codeOf(await reader.info(context))).toBe('invalid');
      expect(codeOf(await reader.read(0, 1, context))).toBe('invalid');
      expect(codeOf(await reader.scanLines({ startLine: 0 }, context))).toBe('invalid');
    });

    it('a read larger than one chunk comes back whole', async () => {
      const { dir, env } = fresh();
      const size = 1024 * 1024 + 10;
      writeFileSync(`${dir}/big.bin`, new Uint8Array(size).fill(7));
      const reader = valueOf(await env.openBinaryReader('big.bin', undefined, context));
      const bytes = valueOf(await reader.read(0, size + 5, context));
      expect(bytes).toHaveLength(size);
      expect(bytes[size - 1]).toBe(7);
      await reader.close(context);
    });

    it('openBinaryReader refuses a directory, a missing file, and a link when told not to follow', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/real.txt`, 'x');
      symlinkSync(`${dir}/real.txt`, `${dir}/link.txt`);
      expect(codeOf(await env.openBinaryReader('.', undefined, context))).toBe('is_directory');
      expect(codeOf(await env.openBinaryReader('none.txt', undefined, context))).toBe('not_found');
      expect(codeOf(await env.openBinaryReader('link.txt', { noFollow: true }, context))).toBe(
        'invalid',
      );
      const followed = valueOf(await env.openBinaryReader('link.txt', undefined, context));
      expect(valueOf(await followed.read(0, 1, context))).toHaveLength(1);
      await followed.close(context);
    });
  });

  describe('what the edge has none of', () => {
    it('exec answers shell_unavailable, for a command line and for an argument list', async () => {
      const { env } = fresh();
      for (const command of ['echo hi', ['echo', 'hi']] as const) {
        const result = await env.exec(command, undefined, context);
        expect(result.ok).toBe(false);
        expect(!result.ok && result.error.code).toBe('shell_unavailable');
      }
    });

    it('every other file method answers not_supported, whatever it is given, and touches no file', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/a.txt`, 'kept');
      const answered: readonly string[] = [...FAITHFUL, 'constructor', 'at', 'exec', 'cleanup'];
      const others = Object.getOwnPropertyNames(EdgeExecutionEnv.prototype).filter(
        (name) => !answered.includes(name),
      );
      expect(others).toEqual(expect.arrayContaining(['watch', 'flushDir', 'renameFile', 'remove']));
      const methods = env as unknown as Record<
        string,
        (...args: unknown[]) => Promise<Result<unknown, FileError>>
      >;
      for (const name of others)
        expect([name, codeOf(await methods[name]!('a.txt', 'b.txt', context))]).toEqual([
          name,
          'not_supported',
        ]);
      expect(readdirSync(dir)).toEqual(['a.txt']);
      expect(readFileSync(`${dir}/a.txt`, 'utf8')).toBe('kept');
    });

    it('cleanup has nothing to stop', async () => {
      const { env } = fresh();
      await expect(env.cleanup(context)).resolves.toBeUndefined();
    });
  });

  describe('an aborted context', () => {
    // Every method Pi's tools call that takes a file: each answers `aborted` before it touches a file.
    const calls: Readonly<
      Record<string, (env: ExecutionEnv) => Promise<Result<unknown, FileError>>>
    > = {
      readTextFile: (env) => env.readTextFile('a.txt', aborted),
      openBinaryReader: (env) => env.openBinaryReader('a.txt', undefined, aborted),
      writeFile: (env) => env.writeFile('b.txt', 'x', aborted),
      fileInfo: (env) => env.fileInfo('a.txt', aborted),
      canonicalPath: (env) => env.canonicalPath('a.txt', aborted),
      exists: (env) => env.exists('a.txt', aborted),
    };

    it.each(Object.keys(calls))('%s answers aborted and changes nothing', async (name) => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/a.txt`, 'kept');
      expect(codeOf(await calls[name]!(env))).toBe('aborted');
      expect(readFileSync(`${dir}/a.txt`, 'utf8')).toBe('kept');
      expect(valueOf(await env.exists('b.txt', context))).toBe(false);
    });
  });

  describe('modification times', () => {
    const mtimeOf = async (env: ExecutionEnv, path: string): Promise<number> =>
      valueOf(await env.fileInfo(path, context)).mtimeMs;

    it('every write moves the file’s time forward, also one that leaves its size as it was', async () => {
      const { env } = fresh();
      const times: number[] = [];
      for (const text of ['one', 'two', 'six']) {
        expect(codeOf(await env.writeFile('m.txt', text, context))).toBe('ok');
        times.push(await mtimeOf(env, 'm.txt'));
      }
      expect(times[0]).toBeGreaterThan(Date.UTC(2026, 0, 1));
      expect(times.slice(1).every((time, index) => time > times[index]!)).toBe(true);
    });

    it('an open reader sees a write made after it was opened as a change of time', async () => {
      // What Pi's `read` tool compares before and after a read (`pi-durable` `dist/tools/read.js` l.70-80).
      const { env } = fresh();
      expect(codeOf(await env.writeFile('r.txt', 'same size', context))).toBe('ok');
      const reader = valueOf(await env.openBinaryReader('r.txt', undefined, context));
      const before = valueOf(await reader.info(context));
      expect(codeOf(await env.writeFile('r.txt', 'size same', context))).toBe('ok');
      const after = valueOf(await reader.info(context));
      await reader.close(context);
      expect(after.size).toBe(before.size);
      expect(after.mtimeMs).toBeGreaterThan(before.mtimeMs);
    });
  });

  describe('a path holding % or \\', () => {
    // A tool call's API as far as the file tools read it: the environment.
    const api = (env: ExecutionEnv): never => ({ env }) as never;
    const textOf = (result: unknown): string =>
      ((result as { output?: readonly unknown[] }).output ?? [])
        .map((part) => (part as { text?: string }).text ?? '')
        .join('');

    it('is refused, invalid, by every method that reaches a file, and nothing is written', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/plain.txt`, 'plain');
      for (const name of ['my%20notes.txt', '100%', 'a\\b.txt']) {
        const answers = [
          await env.writeFile(name, 'x', context),
          await env.readTextFile(name, context),
          await env.openBinaryReader(name, undefined, context),
          await env.fileInfo(name, context),
          await env.canonicalPath(name, context),
          await env.exists(name, context),
        ];
        expect(answers.map(codeOf)).toEqual(answers.map(() => 'invalid'));
      }
      expect(readdirSync(dir)).toEqual(['plain.txt']);
    });

    it('Pi’s write and read tools keep a name with a space or a character outside ASCII as it is', async () => {
      const { dir, env } = fresh();
      const write = createWriteTool();
      const read = createReadTool();
      await write.execute({ path: 'my notes ü.txt', content: 'with a space' }, api(env), context);
      expect(textOf(await read.execute({ path: 'my notes ü.txt' }, api(env), context))).toBe(
        'with a space',
      );
      await expect(
        write.execute({ path: 'my%20notes.txt', content: 'escaped' }, api(env), context),
      ).rejects.toThrow(/refuses the path/);
      // The runtime's own listing: the name as it was written.
      expect(readdirSync(dir)).toEqual(['my notes ü.txt']);
    });

    it('a file the run folder wrote is read under the path it returned, whatever its name', async () => {
      const { dir, env } = fresh();
      const folder = new RunFolder(dir, 'run-1', edgeFiles);
      const bytes = new TextEncoder().encode('an input file');
      for (const name of ['my%20notes.txt', 'my notes.txt', 'ü %41.txt', 'a\\b.txt'])
        expect(valueOf(await env.readTextFile(folder.write(name, bytes), context))).toBe(
          'an input file',
        );
      const names = readdirSync(folder.path);
      // A backslash ends a directory in a file part's name, as `path.basename` has it on Windows.
      expect(names.sort()).toEqual([
        '1-my_20notes.txt',
        '2-my notes.txt',
        '3-ü _41.txt',
        '4-b.txt',
      ]);
    });

    it('a file a session names is read only from inside the folders it may read, its links resolved', async () => {
      const { dir } = fresh();
      const { dir: other } = fresh();
      const bytes = new TextEncoder().encode('a reference');
      mkdirSync(`${dir}/sub`);
      writeFileSync(`${dir}/sub/inside.png`, bytes);
      writeFileSync(`${other}/outside.png`, bytes);
      symlinkSync(`${dir}/sub/inside.png`, `${dir}/link-in.png`);
      symlinkSync(`${other}/outside.png`, `${dir}/link-out.png`);
      symlinkSync(other, `${dir}/dir-out`);
      /** The file's text, or undefined where it is refused. */
      const read = async (path: string, maxBytes = 1024): Promise<string | undefined> => {
        const data = await readInside(edgeFiles, path, {
          // The second folder is not there, as a run folder nothing was written to.
          folders: [dir, `${dir}/none`],
          maxBytes,
          signal: new AbortController().signal,
        });
        return data === undefined ? undefined : new TextDecoder().decode(data);
      };
      for (const path of [
        `${dir}/sub/inside.png`,
        'sub/inside.png',
        'link-in.png',
        'sub/../sub/inside.png',
      ])
        expect(await read(path), path).toBe('a reference');
      for (const path of [
        `${other}/outside.png`,
        'link-out.png',
        'dir-out/outside.png',
        `../${other.slice(other.lastIndexOf('/') + 1)}/outside.png`,
        'missing.png',
        'sub',
        'sub/inside.png/x',
      ])
        expect(await read(path), path).toBeUndefined();
      // The bound is on the file's size, to the byte.
      expect(await read('sub/inside.png', bytes.byteLength)).toBe('a reference');
      expect(await read('sub/inside.png', bytes.byteLength - 1)).toBeUndefined();
      const stopped = new AbortController();
      stopped.abort(new Error('the run is stopping'));
      await expect(
        readInside(edgeFiles, 'sub/inside.png', {
          folders: [dir],
          maxBytes: 1024,
          signal: stopped.signal,
        }),
      ).rejects.toThrow('the run is stopping');
    });

    it('a folder that is itself a link is resolved before the comparison, and a sibling whose name begins with a folder’s name is outside it', async () => {
      const { dir } = fresh();
      const bytes = new TextEncoder().encode('a reference');
      mkdirSync(`${dir}/work`);
      mkdirSync(`${dir}/work-twin`);
      writeFileSync(`${dir}/work/inside.png`, bytes);
      writeFileSync(`${dir}/work-twin/outside.png`, bytes);
      symlinkSync(`${dir}/work`, `${dir}/link`);
      /** The file's text, or undefined where it is refused. */
      const read = async (path: string, folder: string): Promise<string | undefined> => {
        const data = await readInside(edgeFiles, path, {
          folders: [folder],
          maxBytes: 1024,
          signal: new AbortController().signal,
        });
        return data === undefined ? undefined : new TextDecoder().decode(data);
      };
      expect(await read('inside.png', `${dir}/link`)).toBe('a reference');
      expect(await read(`${dir}/work-twin/outside.png`, `${dir}/work`)).toBeUndefined();
    });

    it('a file the Worker’s own code wrote with a plain name is the file that name means here', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/plain name ü.txt`, 'written with node:fs');
      expect(valueOf(await env.readTextFile('plain name ü.txt', context))).toBe(
        'written with node:fs',
      );
      expect(valueOf(await env.fileInfo('plain name ü.txt', context)).name).toBe(
        'plain name ü.txt',
      );
      expect(readdirSync(dir)).toEqual(['plain name ü.txt']);
    });
  });

  describe('what differs from pi-durable’s Node environment', () => {
    it('~ is an ordinary name: there is no home directory', async () => {
      const { dir, env } = fresh();
      expect(valueOf(await env.absolutePath('~', context))).toBe(`${dir}/~`);
      expect(valueOf(await env.absolutePath('~/x', context))).toBe(`${dir}/~/x`);
      expect(valueOf(await env.joinPath(['~', 'x'], context))).toBe('~/x');
    });

    it('a file other code wrote has the time the runtime keeps: none in workerd', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/other.txt`, 'x');
      const info = valueOf(await env.fileInfo('other.txt', context));
      if (where.runtime === 'workerd') expect(info.mtimeMs).toBe(0);
      else expect(info.mtimeMs).toBeGreaterThan(Date.UTC(2026, 0, 1));
      // A time given to a file is kept, in either runtime.
      utimesSync(`${dir}/other.txt`, new Date(5000), new Date(5000));
      expect(valueOf(await env.fileInfo('other.txt', context)).mtimeMs).toBe(5000);
    });

    it('a directory’s time is the runtime’s: none in workerd', async () => {
      const { env } = fresh();
      expect(codeOf(await env.writeFile('made/file.txt', 'x', context))).toBe('ok');
      const info = valueOf(await env.fileInfo('made', context));
      if (where.runtime === 'workerd') expect(info.mtimeMs).toBe(0);
      else expect(info.mtimeMs).toBeGreaterThan(Date.UTC(2026, 0, 1));
    });

    it('a link’s size and a directory’s are the runtime’s: 0 in workerd', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/target.txt`, 'a target');
      symlinkSync(`${dir}/target.txt`, `${dir}/link`);
      mkdirSync(`${dir}/made`);
      const sizes = [
        valueOf(await env.fileInfo('link', context)).size,
        valueOf(await env.fileInfo('made', context)).size,
      ];
      if (where.runtime === 'workerd') expect(sizes).toEqual([0, 0]);
      // Node's are the length of the link's target and the platform's size of a directory.
      else expect(sizes).toEqual([`${dir}/target.txt`.length, lstatSync(`${dir}/made`).size]);
      expect(valueOf(await env.fileInfo('target.txt', context)).size).toBe(8);
    });

    it.each([
      ['Unicode form', 'caf\u00e9.txt', 'cafe\u0301.txt'],
      ['case', 'name.txt', 'NAME.txt'],
    ])(
      'a name in another %s is the entry the file system makes of it: another one in workerd',
      async (_, one, other) => {
        const { dir, env } = fresh();
        expect(codeOf(await env.writeFile(one, 'first', context))).toBe('ok');
        expect(codeOf(await env.writeFile(other, 'second', context))).toBe('ok');
        const first = valueOf(await env.readTextFile(one, context));
        expect(valueOf(await env.readTextFile(other, context))).toBe('second');
        if (where.runtime === 'workerd') {
          expect(readdirSync(dir).sort()).toEqual([one, other].sort());
          expect(first).toBe('first');
        } else {
          // The machine's file system decides: macOS's APFS keeps one entry, Linux's keep two.
          expect(first).toBe(readdirSync(dir).length === 1 ? 'second' : 'first');
        }
      },
    );

    describe('a path through links', () => {
      /** A file behind `count` links, each pointing at the next: the path of the first. */
      const behind = (dir: string, count: number): string => {
        writeFileSync(`${dir}/end.txt`, 'the end');
        let target = `${dir}/end.txt`;
        for (let index = count; index >= 1; index -= 1) {
          symlinkSync(target, `${dir}/link-${String(index)}`);
          target = `${dir}/link-${String(index)}`;
        }
        return 'link-1';
      };

      it('through 40 links is followed', async () => {
        const { dir, env } = fresh();
        expect(valueOf(await env.readTextFile(behind(dir, 40), context))).toBe('the end');
      });

      it('through 41 links is refused as unknown, the system’s ELOOP', async () => {
        const { dir, env } = fresh();
        const read = await env.readTextFile(behind(dir, 41), context);
        expect(codeOf(read)).toBe('unknown');
        expect(read.ok ? '' : read.error.message).toMatch(/^ELOOP/);
        // The link itself is there to a look that follows none.
        expect(valueOf(await env.fileInfo('link-1', context)).kind).toBe('symlink');
      });

      if (where.reference !== undefined)
        it('Node’s own limit is the platform’s, from 32 links to 40', async () => {
          const { dir } = fresh();
          const node = where.reference!(dir);
          expect(codeOf(await node.readTextFile(behind(dir, 32), context))).toBe('ok');
          const { dir: longer } = fresh();
          expect(
            codeOf(await where.reference!(longer).readTextFile(behind(longer, 41), context)),
          ).toBe('unknown');
        });
    });

    // The limits are the runtime's own (measured on `workerd` 1.20261127.1, and Node 26.9.0 on macOS and Debian);
    // either is refused as `unknown`.
    it('a name of 300 characters: Node refuses one over 255 bytes, workerd has no limit for a name', async () => {
      const { dir, env } = fresh();
      const name = 'n'.repeat(300);
      const wrote = codeOf(await env.writeFile(name, 'x', context));
      expect(wrote).toBe(where.runtime === 'workerd' ? 'ok' : 'unknown');
      // The refusing runtime refuses a look at the name too.
      expect(codeOf(await env.exists(name, context))).toBe(wrote);
      expect(readdirSync(dir)).toEqual(where.runtime === 'workerd' ? [name] : []);
    });

    it('a path of more than 48 names: workerd refuses it, Node does not', async () => {
      const { dir, env } = fresh();
      const names = (count: number): string =>
        Array.from({ length: count - dir.split('/').length + 1 }, () => 'd').join('/');
      expect(codeOf(await env.writeFile(names(48), 'x', context))).toBe('ok');
      const made = codeOf(await env.writeFile(`${names(48)}x/d`, 'x', context));
      expect(made).toBe(where.runtime === 'workerd' ? 'unknown' : 'ok');
      expect(codeOf(await env.exists(`${names(48)}x/d`, context))).toBe(made);
    });

    it('workerd counts a path’s length as it stores it, where a space is three characters and a character of two bytes is six', async () => {
      const { env } = fresh();
      // Node refuses every name here, each over 255 bytes; `workerd` refuses a stored path over 4,096 characters.
      const made = where.runtime === 'workerd' ? 'ok' : 'unknown';
      const letters = codeOf(await env.writeFile('a'.repeat(1400), 'x', context));
      const spaces = codeOf(await env.writeFile(`${' '.repeat(1400)}a`, 'x', context));
      expect(letters).toBe(made);
      expect(spaces).toBe('unknown');
      expect(codeOf(await env.writeFile(`${'\u00e9'.repeat(600)}a`, 'x', context))).toBe(made);
      expect(codeOf(await env.writeFile(`${'\u00e9'.repeat(700)}a`, 'x', context))).toBe('unknown');
    });
  });

  describe('every method over every state of a path, as pi-durable’s Node environment answers', () => {
    const edge = (cwd: string): ExecutionEnv => new EdgeExecutionEnv({ cwd });
    const keys = ROWS.map((row) => row.key);

    it('has a recorded answer for every row, and none for a row that is gone', () => {
      expect(Object.keys(NODE_ANSWERS).sort()).toEqual([...keys].sort());
    });

    it.each(keys)('%s', async (key) => {
      const row = ROWS.find((each) => each.key === key)!;
      count += 1;
      const dir = `${root()}/matrix-${String(count)}`;
      // The record is the Node environment's answer, measured here again where it can run.
      if (where.reference !== undefined)
        expect(await measure(row, `${dir}-node`, where.reference)).toEqual(NODE_ANSWERS[key]);
      expect(await measure(row, dir, edge)).toEqual(NODE_ANSWERS[key]);
    });
  });
}
