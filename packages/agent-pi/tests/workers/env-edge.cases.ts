// The cases for Pi's edge environment, written once and run twice: on Node (tests/unit/pi-env-edge.unit.test.ts)
// and in `workerd` (tests/workers/env-edge.workers.test.ts). Every method of `pi-durable`'s `ExecutionEnv` has a
// case here, on real files under the root the caller names; the setup uses `node:fs` alone, as the environment does.
//
// The last group holds the environment to `pi-durable`'s Node one: every row of tests/workers/env-matrix.ts (each
// method over each state of a path) must answer, and leave the files, as env-matrix.node.json records the Node
// environment did. On Node the caller hands that environment in and each row is measured on it again, so the record
// is checked where it can be; `AGENT_ENV_MATRIX_WRITE=1 pnpm exec vitest run tests/unit/pi-env-edge.unit.test.ts`
// writes it anew. What the edge environment answers differently by design has its own cases, under "what differs".
import type { Context } from '@earendil-works/chord';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ExecutionEnv, FileError, Result } from '@earendil-works/pi-durable/env';
import { createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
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
import inWorkerd from './env-matrix.workerd.json' with { type: 'json' };

/** What `pi-durable`'s Node environment answered for each row of the matrix, by the row's key. */
export const NODE_ANSWERS: Readonly<Record<string, Measured>> = recorded;

/**
 * Rows whose answer is the machine's own, so the edge environment is held to what the Node environment answers on
 * the machine, files and all:
 * - The record holds macOS's file system, which takes a name in another case for the same entry; one that tells
 *   them apart answers the other.
 * - A directory closed to writing stops a move out of it, and not a superuser's: there the move is done, on both
 *   environments, and the row shows no refusal. That reading is taken only when the process is the superuser, which
 *   the case asserts (CI runs as one). No permission stops a superuser's move on Node, so there the refusal before
 *   anything is touched is held over a file system made up for it (tests/unit/pi-env-edge-devices.unit.test.ts), and
 *   in `workerd` by the case on `/bundle`.
 */
const BY_MACHINE: Readonly<Record<string, string>> = {
  'renameFile: fullDir into itself under its name in another case': 'not_found',
  'renameFile: file in a directory closed to writing onto file': 'ok',
  'renameFile: file in a directory closed to writing onto missing': 'ok',
  'renameFile: linkToFile in a directory closed to writing onto file': 'ok',
  'renameFile: linkToFile in a directory closed to writing onto missing': 'ok',
  'renameFile: fullDir in a directory closed to writing onto emptyDir': 'ok',
  'renameFile: fullDir in a directory closed to writing onto missing': 'ok',
  'renameFile: file onto file in a directory closed to writing': 'ok',
  'renameFile: file onto missing in a directory closed to writing': 'ok',
  'renameFile: linkToFile onto file in a directory closed to writing': 'ok',
  'renameFile: linkToFile onto missing in a directory closed to writing': 'ok',
  'renameFile: fullDir onto missing in a directory closed to writing': 'ok',
};

/**
 * Rows Node itself answers differently by platform (measured on Node 26.9.0, macOS and Debian): a rename of a
 * missing source onto a path under a file is `ENOENT` on macOS and `ENOTDIR` on Linux. The record holds the first,
 * which is what the edge environment answers, looking at the source before the destination.
 */
const ALSO_ON_NODE: Readonly<Record<string, string>> = {
  'renameFile: missing onto underFile': 'not_directory',
  'renameFile: missing onto underLinkToFile': 'not_directory',
  'renameFile: fullDir onto emptyDir in a directory closed to writing': 'permission_denied',
  ...BY_MACHINE,
};

/**
 * The row the edge environment refuses on Node where macOS's Node carries it out: macOS replaces an empty directory
 * in a directory closed to writing, and Linux refuses, `EACCES`. The edge environment refuses a move whose
 * destination's directory cannot be written, on either. A superuser's move is done, and `workerd` keeps no
 * permissions.
 */
const REFUSED_ON_NODE: Readonly<Record<string, Measured>> = {
  'renameFile: fullDir onto emptyDir in a directory closed to writing': {
    answer: 'permission_denied',
    files: 'unchanged',
  },
};

/**
 * Rows `workerd` answers in its own way (tests/workers/env-matrix.workerd.json, measured on 1.20261127.1), each a
 * difference src/env-edge.ts states:
 * - Its file system tells a name in another case apart, as Linux does.
 * - It gives no identity to an entry (`ino` and `dev` are 0), so a file and its hard link are two files to a
 *   rename: the source's name goes, where Node leaves both.
 * - It keeps no permissions, so no directory is closed to writing but its own `/bundle`.
 */
const IN_WORKERD: Readonly<Record<string, Measured>> = inWorkerd;

export interface Where {
  /** The runtime the cases run in: `workerd` keeps no modification time of its own. */
  readonly runtime: 'node' | 'workerd';
  /** `pi-durable`'s Node environment working in a directory, where it can run: the matrix is measured on it too. */
  readonly reference?: (cwd: string) => ExecutionEnv;
}

/** A version 4 UUID and nothing else, as `crypto.randomUUID` spells one. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const context = BACKGROUND_CONTEXT;
const aborted = { abortSignal: AbortSignal.abort(), value: () => undefined } as Context;

function valueOf<T>(result: Result<T, FileError>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function codeOf(result: Result<unknown, FileError>): string {
  return result.ok ? 'ok' : result.error.code;
}

/**
 * Registers the cases. `root()` is a directory that exists and is the test's own; `tmp()` is where the
 * environment makes its temporary files.
 */
export function envEdgeCases(root: () => string, where: Where, tmp: () => string = root): void {
  let count = 0;
  /** A fresh directory for one case, and the environment working in it. */
  const fresh = (): { dir: string; env: ExecutionEnv } => {
    count += 1;
    const dir = `${root()}/case-${String(count)}`;
    mkdirSync(dir, { recursive: true });
    return { dir, env: new EdgeExecutionEnv({ cwd: dir, tmp: tmp() }) };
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
    it('writeFile makes the parent directories, and readTextFile and readBinaryFile read it back', async () => {
      const { dir, env } = fresh();
      expect(codeOf(await env.writeFile('deep/er/out.txt', 'héllo\n', context))).toBe('ok');
      expect(readFileSync(`${dir}/deep/er/out.txt`, 'utf8')).toBe('héllo\n');
      expect(valueOf(await env.readTextFile('deep/er/out.txt', context))).toBe('héllo\n');
      expect(codeOf(await env.writeFile('bytes.bin', new Uint8Array([1, 2, 3]), context))).toBe(
        'ok',
      );
      expect([...valueOf(await env.readBinaryFile('bytes.bin', context))]).toEqual([1, 2, 3]);
    });

    it('a read of a missing file is not_found, and of a directory is_directory', async () => {
      const { env } = fresh();
      expect(codeOf(await env.readTextFile('none.txt', context))).toBe('not_found');
      expect(codeOf(await env.readBinaryFile('none.txt', context))).toBe('not_found');
      expect(codeOf(await env.readTextFile('.', context))).toBe('is_directory');
    });

    it('a write under a file is refused as not_directory', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/plain`, 'x');
      expect(codeOf(await env.writeFile('plain/under.txt', 'y', context))).not.toBe('ok');
      expect(codeOf(await env.appendFile('plain/under.txt', 'y', context))).not.toBe('ok');
    });

    it('appendFile creates the file and its parents, then appends', async () => {
      const { dir, env } = fresh();
      expect(codeOf(await env.appendFile('log/a.txt', 'one', context))).toBe('ok');
      expect(
        codeOf(await env.appendFile('log/a.txt', new TextEncoder().encode('-two'), context)),
      ).toBe('ok');
      expect(readFileSync(`${dir}/log/a.txt`, 'utf8')).toBe('one-two');
    });

    it('truncateFile cuts and extends to the size, and refuses a size that is not one', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/t.txt`, 'abcdef');
      expect(codeOf(await env.truncateFile('t.txt', 3, context))).toBe('ok');
      expect(readFileSync(`${dir}/t.txt`, 'utf8')).toBe('abc');
      expect(codeOf(await env.truncateFile('t.txt', 5, context))).toBe('ok');
      expect(readFileSync(`${dir}/t.txt`)).toHaveLength(5);
      expect(codeOf(await env.truncateFile('t.txt', -1, context))).toBe('invalid');
      expect(codeOf(await env.truncateFile('t.txt', 1.5, context))).toBe('invalid');
      expect(codeOf(await env.truncateFile('none.txt', 1, context))).toBe('not_found');
    });

    it('flushFile flushes a file, and refuses a directory and a missing file', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/f.txt`, 'x');
      expect(codeOf(await env.flushFile('f.txt', context))).toBe('ok');
      expect(codeOf(await env.flushFile('.', context))).toBe('is_directory');
      expect(codeOf(await env.flushFile('none.txt', context))).toBe('not_found');
    });

    it('renameFile moves a file', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/from.txt`, 'moved');
      expect(codeOf(await env.renameFile('from.txt', 'to.txt', context))).toBe('ok');
      expect(readFileSync(`${dir}/to.txt`, 'utf8')).toBe('moved');
      expect(valueOf(await env.exists('from.txt', context))).toBe(false);
      expect(codeOf(await env.renameFile('none.txt', 'to.txt', context))).toBe('not_found');
      // The refused move left what it would have replaced.
      expect(readFileSync(`${dir}/to.txt`, 'utf8')).toBe('moved');
    });

    if (where.runtime === 'workerd')
      it('renameFile refuses a source it cannot move before it touches the destination', async () => {
        const { dir, env } = fresh();
        writeFileSync(`${dir}/kept.txt`, 'kept');
        // The Worker's own module, in the one directory `workerd` lets nothing be moved out of.
        expect(codeOf(await env.renameFile('/bundle/index.mjs', 'kept.txt', context))).toBe(
          'permission_denied',
        );
        expect(readFileSync(`${dir}/kept.txt`, 'utf8')).toBe('kept');
        expect(valueOf(await env.exists('/bundle/index.mjs', context))).toBe(true);
      });

    if (where.runtime === 'workerd')
      it('a directory cannot be made in workerd’s /bundle, which takes no write', async () => {
        const { env } = fresh();
        expect(codeOf(await env.createDir('/bundle/made', undefined, context))).toBe(
          'permission_denied',
        );
        expect(codeOf(await env.writeFile('/bundle/made/file.txt', 'x', context))).toBe(
          'permission_denied',
        );
        expect(valueOf(await env.exists('/bundle/made', context))).toBe(false);
      });

    if (where.runtime === 'workerd')
      it.each(['/', '/bundle', '/dev'])('workerd’s %s is closed to writing', async (closed) => {
        const { dir, env } = fresh();
        const made = `${closed === '/' ? '' : closed}/agent-test-made`;
        expect(codeOf(await env.createDir(made, undefined, context))).toBe('permission_denied');
        expect(valueOf(await env.exists(made, context))).toBe(false);
        // A rename into it is refused before anything is touched: the source is as it was.
        writeFileSync(`${dir}/stays.txt`, 'stays');
        symlinkSync(`${dir}/stays.txt`, `${dir}/link`);
        mkdirSync(`${dir}/full`);
        writeFileSync(`${dir}/full/x`, 'X');
        for (const source of ['stays.txt', 'link', 'full'])
          expect(codeOf(await env.renameFile(source, made, context))).toBe('permission_denied');
        expect(valueOf(await env.exists(made, context))).toBe(false);
        expect(readdirSync(dir).sort()).toEqual(['full', 'link', 'stays.txt']);
        expect(readFileSync(`${dir}/stays.txt`, 'utf8')).toBe('stays');
        expect(readlinkSync(`${dir}/link`)).toBe(`${dir}/stays.txt`);
        expect(readdirSync(`${dir}/full`)).toEqual(['x']);
      });

    it('renameFile replaces the file at the destination', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/new.txt`, 'new');
      writeFileSync(`${dir}/old.txt`, 'old');
      expect(codeOf(await env.renameFile('new.txt', 'old.txt', context))).toBe('ok');
      expect(readFileSync(`${dir}/old.txt`, 'utf8')).toBe('new');
      expect(valueOf(await env.exists('new.txt', context))).toBe(false);
    });

    it('a refused read of a missing file creates nothing', async () => {
      const { env } = fresh();
      expect(codeOf(await env.openTextLineReader('none.txt', context))).toBe('not_found');
      expect(codeOf(await env.openBinaryReader('none.txt', undefined, context))).toBe('not_found');
      expect(codeOf(await env.truncateFile('none.txt', 1, context))).toBe('not_found');
      expect(codeOf(await env.flushFile('none.txt', context))).toBe('not_found');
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

    it('createDir makes the parents by default, and only the last directory when told not to', async () => {
      const { env } = fresh();
      expect(codeOf(await env.createDir('a/b/c', undefined, context))).toBe('ok');
      expect(valueOf(await env.fileInfo('a/b/c', context)).kind).toBe('directory');
      expect(codeOf(await env.createDir('x/y', { recursive: false }, context))).toBe('not_found');
      expect(codeOf(await env.createDir('a/d', { recursive: false }, context))).toBe('ok');
    });

    it('listDir lists a directory’s entries, and refuses a file and a missing directory', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/a.txt`, 'x');
      mkdirSync(`${dir}/sub`);
      const entries = valueOf(await env.listDir('.', context));
      expect(entries.map((entry) => `${entry.name}:${entry.kind}`).sort()).toEqual([
        'a.txt:file',
        'sub:directory',
      ]);
      expect(entries.find((entry) => entry.name === 'a.txt')?.path).toBe(`${dir}/a.txt`);
      expect(codeOf(await env.listDir('a.txt', context))).toBe('not_directory');
      expect(codeOf(await env.listDir('none', context))).toBe('not_found');
    });

    it('openDirReader pages the entries, marks the end, and is unusable once closed', async () => {
      const { dir, env } = fresh();
      for (const name of ['a', 'b', 'c']) writeFileSync(`${dir}/${name}`, name);
      const reader = valueOf(await env.openDirReader('.', context));
      expect(codeOf(await reader.next(0, context))).toBe('invalid');
      const first = valueOf(await reader.next(2, context));
      expect(first.entries).toHaveLength(2);
      expect(first.done).toBe(false);
      const second = valueOf(await reader.next(2, context));
      expect(second.entries).toHaveLength(1);
      expect(second.done).toBe(true);
      expect([...first.entries, ...second.entries].map((entry) => entry.name).sort()).toEqual([
        'a',
        'b',
        'c',
      ]);
      expect(valueOf(await reader.next(2, context))).toEqual({ entries: [], done: true });
      expect(codeOf(await reader.next(1, aborted))).toBe('aborted');
      await reader.close(context);
      await reader.close(context);
      expect(codeOf(await reader.next(1, context))).toBe('invalid');
      expect(codeOf(await env.openDirReader('none', context))).toBe('not_found');
    });

    it('remove deletes a file, a tree only when recursive, and a missing path only when forced', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/a.txt`, 'x');
      mkdirSync(`${dir}/tree/inner`, { recursive: true });
      expect(codeOf(await env.remove('a.txt', undefined, context))).toBe('ok');
      expect(valueOf(await env.exists('a.txt', context))).toBe(false);
      expect(codeOf(await env.remove('tree', undefined, context))).not.toBe('ok');
      expect(codeOf(await env.remove('tree', { recursive: true }, context))).toBe('ok');
      expect(valueOf(await env.exists('tree', context))).toBe(false);
      expect(codeOf(await env.remove('none', undefined, context))).toBe('not_found');
      expect(codeOf(await env.remove('none', { force: true }, context))).toBe('ok');
    });

    it('createTempDir and createTempFile make new paths under the temporary root', async () => {
      const { env } = fresh();
      const one = valueOf(await env.createTempDir(undefined, context));
      const two = valueOf(await env.createTempDir('named-', context));
      expect(one.startsWith(`${tmp()}/tmp-`)).toBe(true);
      expect(two.startsWith(`${tmp()}/named-`)).toBe(true);
      // The rest of each name is a UUID, whole.
      expect(one.slice(`${tmp()}/tmp-`.length)).toMatch(UUID);
      expect(two.slice(`${tmp()}/named-`.length)).toMatch(UUID);
      expect(one).not.toBe(two);
      expect(valueOf(await env.fileInfo(one, context)).kind).toBe('directory');
      const file = valueOf(await env.createTempFile({ prefix: 'p-', suffix: '.txt' }, context));
      const [, inDir, named] = /\/tmp-([^/]+)\/p-([^/]+)\.txt$/.exec(file) ?? [];
      expect(inDir).toMatch(UUID);
      expect(named).toMatch(UUID);
      expect(valueOf(await env.readTextFile(file, context))).toBe('');
      const plain = valueOf(await env.createTempFile(undefined, context));
      expect(valueOf(await env.fileInfo(plain, context)).size).toBe(0);
    });
  });

  describe('readers', () => {
    it('openTextLineReader reads line by line, saying whether each ended in a newline', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/lines.txt`, 'one\ntwø\n\nlast');
      const reader = valueOf(await env.openTextLineReader('lines.txt', context));
      const lines = [];
      for (;;) {
        const line = valueOf(await reader.readLine(context));
        if (line === undefined) break;
        lines.push(line);
      }
      expect(lines).toEqual([
        { text: 'one', terminated: true },
        { text: 'twø', terminated: true },
        { text: '', terminated: true },
        { text: 'last', terminated: false },
      ]);
      expect(valueOf(await reader.readLine(context))).toBeUndefined();
      expect(codeOf(await reader.readLine(aborted))).toBe('aborted');
      await reader.close(context);
      await reader.close(context);
      expect(codeOf(await reader.readLine(context))).toBe('invalid');
      expect(codeOf(await env.openTextLineReader('none.txt', context))).toBe('not_found');
    });

    it('a line longer than one read is put together whole', async () => {
      const { dir, env } = fresh();
      const long = 'x'.repeat(70_000);
      writeFileSync(`${dir}/long.txt`, `${long}\nend\n`);
      expect(valueOf(await env.readTextLines('long.txt', undefined, context))).toEqual([
        long,
        'end',
      ]);
    });

    it('readTextLines reads every line, or the first maxLines', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/lines.txt`, 'a\nb\nc\n');
      expect(valueOf(await env.readTextLines('lines.txt', undefined, context))).toEqual([
        'a',
        'b',
        'c',
      ]);
      expect(valueOf(await env.readTextLines('lines.txt', { maxLines: 2 }, context))).toEqual([
        'a',
        'b',
      ]);
      expect(valueOf(await env.readTextLines('lines.txt', { maxLines: 0 }, context))).toEqual([]);
      expect(codeOf(await env.readTextLines('none.txt', undefined, context))).toBe('not_found');
    });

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

    it('watch is not supported', async () => {
      const { env } = fresh();
      expect(codeOf(await env.watch([{ path: '.' }], () => undefined, context))).toBe(
        'not_supported',
      );
    });

    it('cleanup has nothing to stop', async () => {
      const { env } = fresh();
      await expect(env.cleanup(context)).resolves.toBeUndefined();
    });
  });

  describe('an aborted context', () => {
    // Every file method of the interface: each answers `aborted` before it touches a file.
    const calls: Readonly<
      Record<string, (env: ExecutionEnv) => Promise<Result<unknown, FileError>>>
    > = {
      readTextFile: (env) => env.readTextFile('a.txt', aborted),
      openTextLineReader: (env) => env.openTextLineReader('a.txt', aborted),
      readTextLines: (env) => env.readTextLines('a.txt', undefined, aborted),
      readBinaryFile: (env) => env.readBinaryFile('a.txt', aborted),
      openBinaryReader: (env) => env.openBinaryReader('a.txt', undefined, aborted),
      writeFile: (env) => env.writeFile('b.txt', 'x', aborted),
      appendFile: (env) => env.appendFile('b.txt', 'x', aborted),
      truncateFile: (env) => env.truncateFile('a.txt', 0, aborted),
      flushFile: (env) => env.flushFile('a.txt', aborted),
      renameFile: (env) => env.renameFile('a.txt', 'b.txt', aborted),
      fileInfo: (env) => env.fileInfo('a.txt', aborted),
      listDir: (env) => env.listDir('.', aborted),
      openDirReader: (env) => env.openDirReader('.', aborted),
      watch: (env) => env.watch([{ path: '.' }], () => undefined, aborted),
      canonicalPath: (env) => env.canonicalPath('a.txt', aborted),
      exists: (env) => env.exists('a.txt', aborted),
      createDir: (env) => env.createDir('d', undefined, aborted),
      remove: (env) => env.remove('a.txt', undefined, aborted),
      createTempDir: (env) => env.createTempDir(undefined, aborted),
      createTempFile: (env) => env.createTempFile(undefined, aborted),
    };

    it.each(Object.keys(calls))('%s answers aborted and changes nothing', async (name) => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/a.txt`, 'kept');
      expect(codeOf(await calls[name]!(env))).toBe('aborted');
      expect(readFileSync(`${dir}/a.txt`, 'utf8')).toBe('kept');
      expect(valueOf(await env.exists('b.txt', context))).toBe(false);
      expect(valueOf(await env.exists('d', context))).toBe(false);
    });
  });

  describe('modification times', () => {
    const mtimeOf = async (env: ExecutionEnv, path: string): Promise<number> =>
      valueOf(await env.fileInfo(path, context)).mtimeMs;

    it('every write moves the file’s time forward, also one that leaves its size as it was', async () => {
      const { env } = fresh();
      const times: number[] = [];
      expect(codeOf(await env.writeFile('m.txt', 'one', context))).toBe('ok');
      times.push(await mtimeOf(env, 'm.txt'));
      expect(codeOf(await env.writeFile('m.txt', 'two', context))).toBe('ok');
      times.push(await mtimeOf(env, 'm.txt'));
      expect(codeOf(await env.appendFile('m.txt', '!', context))).toBe('ok');
      times.push(await mtimeOf(env, 'm.txt'));
      expect(codeOf(await env.truncateFile('m.txt', 4, context))).toBe('ok');
      times.push(await mtimeOf(env, 'm.txt'));
      expect(times[0]).toBeGreaterThan(Date.UTC(2026, 0, 1));
      expect(times.slice(1).every((time, index) => time > times[index]!)).toBe(true);
    });

    it('an open reader sees a write made after it was opened as a change of time', async () => {
      // What Pi's `read` tool compares before and after a read (`pi-durable` `dist/tools/read.js` l.56-58).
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

    it('a temporary file has a time, and a renamed file keeps its own', async () => {
      const { env } = fresh();
      const temp = valueOf(await env.createTempFile(undefined, context));
      expect(await mtimeOf(env, temp)).toBeGreaterThan(Date.UTC(2026, 0, 1));
      expect(codeOf(await env.writeFile('from.txt', 'x', context))).toBe('ok');
      const written = await mtimeOf(env, 'from.txt');
      expect(codeOf(await env.renameFile('from.txt', 'to.txt', context))).toBe('ok');
      expect(await mtimeOf(env, 'to.txt')).toBe(written);
    });
  });

  describe('a path holding % or \\', () => {
    // A tool call's API as far as the file tools read it: the environment.
    const api = (env: ExecutionEnv): never => ({ env }) as never;
    const textOf = (result: { content?: readonly unknown[] }): string =>
      (result.content ?? []).map((part) => (part as { text?: string }).text ?? '').join('');

    it('is refused, invalid, by every method that takes one, and nothing is written', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/plain.txt`, 'plain');
      for (const name of ['my%20notes.txt', '100%', 'a\\b.txt']) {
        const answers = [
          await env.writeFile(name, 'x', context),
          await env.appendFile(name, 'x', context),
          await env.readTextFile(name, context),
          await env.fileInfo(name, context),
          await env.listDir(name, context),
          await env.createDir(name, { recursive: true }, context),
          await env.remove(name, { force: true }, context),
          await env.renameFile('plain.txt', name, context),
          await env.canonicalPath(name, context),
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
      const names = valueOf(await env.listDir(folder.path, context)).map((entry) => entry.name);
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
      expect(valueOf(await env.listDir('.', context)).map((entry) => entry.name)).toEqual([
        'plain name ü.txt',
      ]);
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
      expect(codeOf(await env.createDir('made', undefined, context))).toBe('ok');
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

    it('a name in another Unicode form is the entry the file system makes of it: another one in workerd', async () => {
      const { dir, env } = fresh();
      const composed = 'caf\u00e9.txt';
      const decomposed = 'cafe\u0301.txt';
      expect(codeOf(await env.writeFile(composed, 'composed', context))).toBe('ok');
      expect(codeOf(await env.writeFile(decomposed, 'decomposed', context))).toBe('ok');
      const names = valueOf(await env.listDir('.', context)).map((entry) => entry.name);
      const first = valueOf(await env.readTextFile(composed, context));
      expect(valueOf(await env.readTextFile(decomposed, context))).toBe('decomposed');
      if (where.runtime === 'workerd') {
        expect(names.sort()).toEqual([composed, decomposed].sort());
        expect(first).toBe('composed');
      } else {
        // The machine's file system decides, as for case: macOS's APFS keeps one entry, Linux's keep two.
        expect(names).toEqual(readdirSync(dir));
        expect(first).toBe(names.length === 1 ? 'decomposed' : 'composed');
      }
    });

    it('a rename of the root directory is refused, as invalid or, where this directory is on another device than the root, as unknown; Node’s answer is the platform’s', async () => {
      const { dir, env } = fresh();
      // The machine's mounts decide: a runner's temporary directory may be a mount of its own. The refusal of two
      // devices comes first; both answers are held on every machine in tests/unit/pi-env-edge-devices.unit.test.ts.
      const oneDevice = lstatSync('/').dev === lstatSync(dir).dev;
      expect(codeOf(await env.renameFile('/', 'moved', context))).toBe(
        oneDevice ? 'invalid' : 'unknown',
      );
      expect(valueOf(await env.exists('moved', context))).toBe(false);
      if (where.reference !== undefined)
        // `EISDIR` on macOS, `EBUSY` on Linux.
        expect(['is_directory', 'unknown']).toContain(
          codeOf(await where.reference(dir).renameFile('/', 'moved', context)),
        );
    });

    it('a file moved onto the directory that holds it is refused as is_directory, where Node’s answer is the platform’s', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/f.txt`, 'F');
      expect(codeOf(await env.renameFile('f.txt', '.', context))).toBe('is_directory');
      expect(readFileSync(`${dir}/f.txt`, 'utf8')).toBe('F');
      if (where.reference !== undefined)
        // `EISDIR` on macOS, `ENOTEMPTY` on Linux.
        expect(['is_directory', 'unknown']).toContain(
          codeOf(await where.reference(dir).renameFile('f.txt', '.', context)),
        );
      expect(readFileSync(`${dir}/f.txt`, 'utf8')).toBe('F');
    });

    it('a directory moved onto a missing path is a new directory there: it has a new directory’s mode, not the source’s', async () => {
      const { dir, env } = fresh();
      const modeOf = (path: string): number => lstatSync(path).mode & 0o777;
      /** A directory holding a file, with a mode that is not a new directory's; that mode. */
      const odd = (path: string): number => {
        mkdirSync(path);
        writeFileSync(`${path}/x.txt`, 'X');
        chmodSync(path, modeOf(`${dir}/plain`) ^ 0o010);
        return modeOf(path);
      };
      mkdirSync(`${dir}/plain`);
      const given = odd(`${dir}/d`);
      expect(codeOf(await env.renameFile('d', 'moved', context))).toBe('ok');
      expect(readFileSync(`${dir}/moved/x.txt`, 'utf8')).toBe('X');
      expect(modeOf(`${dir}/moved`)).toBe(modeOf(`${dir}/plain`));
      if (where.reference !== undefined) {
        // Node's rename moves the directory itself, mode and all.
        expect(given).not.toBe(modeOf(`${dir}/plain`));
        const kept = odd(`${dir}/e`);
        expect(codeOf(await where.reference(dir).renameFile('e', 'kept', context))).toBe('ok');
        expect(modeOf(`${dir}/kept`)).toBe(kept);
      }
    });

    it('a directory moved onto an empty directory has that directory’s mode, where Node leaves the source’s', async () => {
      const { dir, env } = fresh();
      const modeOf = (path: string): number => lstatSync(path).mode & 0o777;
      mkdirSync(`${dir}/plain`);
      const plain = modeOf(`${dir}/plain`);
      /**
       * A directory holding a file at `full` and an empty one at `empty`, each with a mode that is neither the
       * other's nor a new directory's, whatever the umask: the two.
       */
      const pair = (full: string, empty: string): [number, number] => {
        mkdirSync(full);
        writeFileSync(`${full}/x.txt`, 'X');
        mkdirSync(empty);
        chmodSync(full, plain ^ 0o010);
        chmodSync(empty, plain ^ 0o001);
        return [modeOf(full), modeOf(empty)];
      };
      const [, had] = pair(`${dir}/d`, `${dir}/onto`);
      expect(codeOf(await env.renameFile('d', 'onto', context))).toBe('ok');
      expect(readFileSync(`${dir}/onto/x.txt`, 'utf8')).toBe('X');
      expect(modeOf(`${dir}/onto`)).toBe(had);
      if (where.reference !== undefined) {
        // Node's rename puts the directory itself in the empty one's place, mode and all.
        // On Node a mode set is the mode read; `workerd` reads one mode for every directory.
        expect(had).not.toBe(plain);
        const [given, there] = pair(`${dir}/e`, `${dir}/there`);
        expect(given).not.toBe(there);
        expect(codeOf(await where.reference(dir).renameFile('e', 'there', context))).toBe('ok');
        expect(modeOf(`${dir}/there`)).toBe(given);
      }
    });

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
      const { env } = fresh();
      const name = 'n'.repeat(300);
      const wrote = codeOf(await env.writeFile(name, 'x', context));
      expect(wrote).toBe(where.runtime === 'workerd' ? 'ok' : 'unknown');
      // The refusing runtime refuses a look at the name too.
      expect(codeOf(await env.exists(name, context))).toBe(wrote);
      expect(valueOf(await env.listDir('.', context)).map((entry) => entry.name)).toEqual(
        where.runtime === 'workerd' ? [name] : [],
      );
    });

    it('a path of more than 48 names: workerd refuses it, Node does not', async () => {
      const { dir, env } = fresh();
      const names = (count: number): string =>
        Array.from({ length: count - dir.split('/').length + 1 }, () => 'd').join('/');
      expect(codeOf(await env.createDir(names(48), undefined, context))).toBe('ok');
      const made = codeOf(await env.createDir(names(49), undefined, context));
      expect(made).toBe(where.runtime === 'workerd' ? 'unknown' : 'ok');
      expect(codeOf(await env.exists(names(49), context))).toBe(made);
    });

    it('a directory moved to where its link would be the 49th name: workerd refuses it half moved, Node moves it', async () => {
      const { dir, env } = fresh();
      writeFileSync(`${dir}/target`, 'T');
      mkdirSync(`${dir}/x`);
      // The directory lists `a` first. The link is the 48th name where it is, and the 49th under `x/s2`.
      mkdirSync(`${dir}/s`);
      writeFileSync(`${dir}/s/a`, 'A');
      let holder = `${dir}/s/z`;
      while (holder.split('/').length < 48) holder += '/c';
      mkdirSync(holder, { recursive: true });
      symlinkSync(`${dir}/target`, `${holder}/link`);
      const moved = codeOf(await env.renameFile('s', 'x/s2', context));
      expect(moved).toBe(where.runtime === 'workerd' ? 'unknown' : 'ok');
      expect(readFileSync(`${dir}/x/s2/a`, 'utf8')).toBe('A');
      expect(valueOf(await env.exists('s/a', context))).toBe(false);
      // The directory that holds the link was made at the destination: the link is the entry that is refused.
      const there = holder.replace(`${dir}/s/`, `${dir}/x/s2/`);
      expect(valueOf(await env.exists(there, context))).toBe(true);
      const link = `${moved === 'ok' ? there : holder}/link`;
      expect(readlinkSync(link)).toBe(`${dir}/target`);
      expect(readFileSync(link, 'utf8')).toBe('T');
      expect(valueOf(await env.exists('s', context))).toBe(moved !== 'ok');
    });

    it('a directory moved to where its file would pass 4,096 characters: workerd refuses it half moved, Node moves it', async () => {
      const { dir, env } = fresh();
      mkdirSync(`${dir}/x`);
      // The file's path is 4,096 characters as `workerd` stores it, where a space is three, and three more under
      // `x/s2`. A third of that is more than macOS takes for a path, so there Node cannot hold the directory at all.
      const stored = (path: string): number => path.length + 2 * (path.split(' ').length - 1);
      const name = 'f'.repeat(60);
      let holder = `${dir}/s/z`;
      while (stored(holder) < 3400) holder += `/${' '.repeat(100)}`;
      while (4035 - stored(holder) > 250) holder += `/${'n'.repeat(100)}`;
      holder += `/${'n'.repeat(4035 - stored(holder) - 1)}`;
      mkdirSync(`${dir}/s`);
      writeFileSync(`${dir}/s/a`, 'A');
      try {
        mkdirSync(holder, { recursive: true });
      } catch (error) {
        expect(where.runtime).toBe('node');
        expect((error as { code?: unknown }).code).toBe('ENAMETOOLONG');
        return;
      }
      writeFileSync(`${holder}/${name}`, 'DEEP');
      const moved = codeOf(await env.renameFile('s', 'x/s2', context));
      expect(moved).toBe(where.runtime === 'workerd' ? 'unknown' : 'ok');
      expect(readFileSync(`${dir}/x/s2/a`, 'utf8')).toBe('A');
      expect(valueOf(await env.exists('s/a', context))).toBe(false);
      // The directory that holds the file was made at the destination: the file is the entry that is refused.
      const there = holder.replace(`${dir}/s/`, `${dir}/x/s2/`);
      expect(valueOf(await env.exists(there, context))).toBe(true);
      const file = `${moved === 'ok' ? there : holder}/${name}`;
      expect(readFileSync(file, 'utf8')).toBe('DEEP');
      expect(valueOf(await env.exists('s', context))).toBe(moved !== 'ok');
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
    const edge = (cwd: string): ExecutionEnv => new EdgeExecutionEnv({ cwd, tmp: `${cwd}.tmp` });
    const keys = ROWS.map((row) => row.key);

    it('has a recorded answer for every row, and none for a row that is gone', () => {
      expect(Object.keys(NODE_ANSWERS).sort()).toEqual([...keys].sort());
      for (const named of [ALSO_ON_NODE, IN_WORKERD, REFUSED_ON_NODE])
        expect(Object.keys(named).filter((key) => !keys.includes(key))).toEqual([]);
    });

    it.each(keys)('%s', async (key) => {
      const row = ROWS.find((each) => each.key === key)!;
      const recordedAnswer = NODE_ANSWERS[key]!;
      count += 1;
      const dir = `${root()}/matrix-${String(count)}`;
      let expected =
        where.runtime === 'workerd' ? (IN_WORKERD[key] ?? recordedAnswer) : recordedAnswer;
      if (where.reference !== undefined) {
        // The record is the Node environment's answer, measured here again.
        const measured = await measure(row, `${dir}-node`, where.reference);
        const accepted = [recordedAnswer.answer, ALSO_ON_NODE[key]];
        expect(accepted).toContain(measured.answer);
        if (key in BY_MACHINE) expected = measured;
        if (key in REFUSED_ON_NODE) {
          // Node's files are the platform's here; the edge environment's are held below.
          if (process.getuid?.() !== 0) expected = REFUSED_ON_NODE[key]!;
        } else if (key.includes('closed to writing') && measured.answer !== recordedAnswer.answer)
          expect(process.getuid?.()).toBe(0);
        else expect(measured.files).toEqual(recordedAnswer.files);
      }
      expect(await measure(row, dir, edge)).toEqual(expected);
    });
  });
}
